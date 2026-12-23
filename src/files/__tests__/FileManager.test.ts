import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileManager } from "../FileManager";
import { ProjectLock } from "../../projects/ProjectLock";

describe("B7 project file manager", () => {
  const dirs: string[] = [];
  afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

  async function setup(approve = true, maxBytes = 100) {
    const base = await mkdtemp(path.join(tmpdir(), "aic-file-test-")); dirs.push(base);
    const projectPath = path.join(base, "project"); await mkdir(projectPath);
    const lock = new ProjectLock();
    const projects = { list: () => [{ id: "p1", name: "test", path: projectPath }], lock } as never;
    const requests: unknown[] = [];
    const manager = new FileManager(projects, { requestGateApproval: async (request) => { requests.push(request); return approve; } }, maxBytes);
    return { base, projectPath, manager, requests };
  }

  it("lists and reads project files, writes safely, and enforces the configured size limit", async () => {
    const { projectPath, manager } = await setup();
    await mkdir(path.join(projectPath, "src")); await writeFile(path.join(projectPath, "src", "hello.ts"), "hello");
    await writeFile(path.join(projectPath, ".env"), "SECRET=hidden"); await mkdir(path.join(projectPath, ".git"));
    expect((await manager.tree("p1")).entries.map((entry) => entry.name)).toEqual(["src"]);
    expect((await manager.read("p1", "src/hello.ts")).content).toBe("hello");
    await manager.write("p1", { path: "src/new.ts", content: "new" });
    expect(await readFile(path.join(projectPath, "src", "new.ts"), "utf8")).toBe("new");
    await expect(manager.write("p1", { path: "src/large.ts", content: "x".repeat(101) })).rejects.toThrow(/limit/);
  });

  it("rejects traversal, sensitive paths, and links which escape the project", async () => {
    const { base, projectPath, manager } = await setup();
    const outside = path.join(base, "outside"); await mkdir(outside); await writeFile(path.join(outside, "secret.txt"), "outside");
    await symlink(outside, path.join(projectPath, "linked"), process.platform === "win32" ? "junction" : "dir");
    await expect(manager.read("p1", "../outside.txt")).rejects.toThrow();
    await expect(manager.read("p1", ".env")).rejects.toThrow(/protected/);
    await expect(manager.read("p1", ".git/config")).rejects.toThrow(/protected/);
    await expect(manager.read("p1", "linked/secret.txt")).rejects.toThrow();
  });

  it("requires approval for move and delete and does not mutate after denial", async () => {
    const { projectPath, manager, requests } = await setup(false);
    await writeFile(path.join(projectPath, "a.txt"), "a");
    await expect(manager.move("p1", { path: "a.txt", destination: "b.txt" })).rejects.toThrow(/not approved/);
    expect(await manager.delete("p1", "a.txt", "delete-request")).toBe(false);
    expect(requests).toHaveLength(2);
    expect(await readFile(path.join(projectPath, "a.txt"), "utf8")).toBe("a");
  });
});
