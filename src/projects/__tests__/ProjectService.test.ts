import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IApprovalGate } from "../../gitorchestration/interfaces";
import { Database } from "../../store/Database";
import { RepositoryRegistry } from "../../repositories/RepositoryRegistry";
import type { IConfigService } from "../../config/interfaces";
import type { Repository } from "../../domain/repository/Repository";
import { ProjectService } from "../ProjectService";
import { resolveContainedDirectory, resolveProjectPath } from "../pathGuard";
import type { GitCommandRunner } from "../../git/GitCommandRunner";

const run = promisify(execFile);

function fakeConfig(repositories: Repository[]): IConfigService {
  return {
    getRepositories: () => repositories,
    getControllerConfig: () => ({}) as never,
    getClaudeConfig: () => ({}) as never,
    getGithubConfig: () => ({}) as never,
    getTelegramConfig: () => ({}) as never,
    reload: () => {},
  };
}

describe("ProjectService and project path safety", () => {
  let directory: string;
  let root: string;
  let database: Database;
  let registry: RepositoryRegistry;
  let approvalDecisions: boolean[];
  let approvalRequests: Array<{ correlationId: string; projectId?: string; summary: string; detail: string }>;
  let service: ProjectService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-projects-test-"));
    root = path.join(directory, "managed");
    await mkdir(root);
    database = new Database(path.join(directory, "projects.sqlite"));
    registry = new RepositoryRegistry(fakeConfig([]), undefined, database);
    approvalDecisions = [];
    approvalRequests = [];
    const gate: IApprovalGate = {
      requestApproval: async (request) => {
        approvalRequests.push(request);
        return approvalDecisions.shift() ?? false;
      },
    };
    service = new ProjectService(database, registry, gate, { projectsRoot: root });
  });

  afterEach(async () => {
    registry.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function makeGitRepository(location: string): Promise<void> {
    await mkdir(location, { recursive: true });
    await run("git", ["init", "--", location], { timeout: 10_000 });
  }

  it("registers and archives projects in SQLite and refreshes the repository registry", async () => {
    const projectPath = path.join(directory, "existing");
    await makeGitRepository(projectPath);
    const project = await service.create({ kind: "register", name: "Existing", path: projectPath });
    expect(registry.getRepository(project.id).path).toBe(await realpath(projectPath));
    expect(service.list()).toHaveLength(1);
    expect((database.connection.prepare("SELECT id, archived_at FROM projects WHERE id = ?").get(project.id) as { id: string; archived_at: string | null }).archived_at).toBeNull();

    service.archive(project.id);
    expect(service.list()).toHaveLength(0);
    expect(() => registry.getRepository(project.id)).toThrow();
  });

  it("seeds repositories.yaml once and retains SQLite projects across registry restart", async () => {
    const seededPath = path.join(directory, "seeded-repo");
    await makeGitRepository(seededPath);
    const seedDatabase = new Database(path.join(directory, "seed.sqlite"));
    let seededRegistry = new RepositoryRegistry(fakeConfig([{ id: "seeded", name: "Seeded", path: seededPath, defaultBranch: "main", active: true }]), undefined, seedDatabase);
    expect(seededRegistry.getRepository("seeded").active).toBe(true);
    const addedPath = path.join(directory, "added-repo");
    await makeGitRepository(addedPath);
    const addedId = "added";
    seedDatabase.connection.prepare("INSERT INTO projects(id, name, path, default_branch) VALUES (?, ?, ?, 'main')").run(addedId, "Added", addedPath);

    seededRegistry.refresh();
    expect(seededRegistry.getAllRepositories().map((repo) => repo.id).sort()).toEqual(["added", "seeded"]);
    seededRegistry.close();
    seedDatabase.close();
    const restartedDatabase = new Database(path.join(directory, "seed.sqlite"));
    seededRegistry = new RepositoryRegistry(fakeConfig([]), undefined, restartedDatabase);
    expect(seededRegistry.getAllRepositories().map((repo) => repo.id).sort()).toEqual(["added", "seeded"]);
    seededRegistry.close();
    restartedDatabase.close();
  });

  it("requires approval to unregister and a second approval before deleting files", async () => {
    const projectPath = path.join(root, "managed-repo");
    await makeGitRepository(projectPath);
    const project = await service.create({ kind: "register", name: "Managed", path: projectPath });
    expect(await service.remove(project.id)).toBe(false);
    expect(registry.repositoryExists(project.id)).toBe(true);
    expect(approvalRequests[0].projectId).toBe(project.id);
    expect(approvalRequests[0].correlationId).not.toBe(project.id);

    approvalDecisions.push(true, false);
    expect(await service.remove(project.id, { deleteFiles: true })).toBe(false);
    expect(registry.repositoryExists(project.id)).toBe(true);
    expect(approvalRequests[1].summary).toContain("Unregister");
    expect(approvalRequests[2].summary).toContain("Permanently delete");

    approvalDecisions.push(true, true);
    expect(await service.remove(project.id, { deleteFiles: true })).toBe(true);
    await expect(import("node:fs/promises").then(({ stat }) => stat(projectPath))).rejects.toMatchObject({ code: "ENOENT" });
    expect(registry.repositoryExists(project.id)).toBe(false);
  });

  it("rejects clone URLs outside HTTPS or SSH without invoking Git", async () => {
    await expect(service.create({ kind: "clone", name: "unsafe", url: "file:///tmp/repo" })).rejects.toThrow(/HTTPS or SSH/);
    await expect(service.create({ kind: "clone", name: "unsafe", url: "https://example.test/repo.git --upload-pack=x" })).rejects.toThrow(/invalid characters/);
    await expect(service.create({ kind: "clone", name: "unsafe", url: "https://user:token@example.test/repo.git" })).rejects.toThrow(/credentials/);
  });

  it("clones a validated HTTPS target into the managed root using an option-safe argv", async () => {
    const calls: Array<{ cwd: string; args: string[] }> = [];
    const commandRunner = {
      run: async (cwd: string, args: string[]) => {
        calls.push({ cwd, args });
        await makeGitRepository(args.at(-1)!);
        return { stdout: "", stderr: "" };
      },
    } as unknown as GitCommandRunner;
    const cloningService = new ProjectService(database, registry, {
      requestApproval: async () => true,
    }, { projectsRoot: root, commandRunner });
    const project = await cloningService.create({ kind: "clone", name: "Clone Fixture", url: "https://example.test/team/repo.git", destinationName: "clone-fixture" });
    expect(project.name).toBe("Clone Fixture");
    expect(project.path).toBe(await realpath(path.join(root, "clone-fixture")));
    expect(calls).toEqual([{ cwd: await realpath(root), args: ["clone", "--", "https://example.test/team/repo.git", path.join(await realpath(root), "clone-fixture")] }]);
  });

  it("denies sensitive Git callbacks when approval is not granted", async () => {
    const projectPath = path.join(directory, "approval-repo");
    await makeGitRepository(projectPath);
    const project = await service.create({ kind: "register", name: "Approval", path: projectPath });
    const operation = vi.fn(async () => "mutated");
    await expect(service.runGitAction({ projectId: project.id, action: "push", arguments: { remote: "origin", branch: "main" } }, operation)).rejects.toThrow(/denied/);
    expect(operation).not.toHaveBeenCalled();
    expect(approvalRequests.at(-1)?.detail).toContain('"remote": "origin"');
  });

  it("runs a sensitive Git callback only after explicit approval", async () => {
    const projectPath = path.join(directory, "approved-repo");
    await makeGitRepository(projectPath);
    const project = await service.create({ kind: "register", name: "Approved", path: projectPath });
    approvalDecisions.push(true);
    const operation = vi.fn(async () => "approved");
    await expect(service.runGitAction({ projectId: project.id, action: "commit", arguments: { message: "safe message" } }, operation)).resolves.toBe("approved");
    expect(operation).toHaveBeenCalledOnce();
  });

  it("rejects traversal and symlink or junction escapes", async () => {
    const projectPath = path.join(root, "path-project");
    const outside = path.join(directory, "outside");
    await mkdir(projectPath);
    await mkdir(outside);
    await expect(resolveProjectPath(projectPath, "../outside/file")).rejects.toThrow();
    await expect(resolveContainedDirectory(root, outside)).rejects.toThrow(/escapes/);
    try {
      await symlink(outside, path.join(projectPath, "linked-out"), process.platform === "win32" ? "junction" : "dir");
      await expect(resolveProjectPath(projectPath, "linked-out/secret.txt")).rejects.toThrow(/escapes/);
    } catch (error) {
      if (!/EPERM|EACCES|operation not permitted/i.test(String(error))) throw error;
    }
  });
});
