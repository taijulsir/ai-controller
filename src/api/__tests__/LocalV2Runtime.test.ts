import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigService } from "../../config/ConfigService";
import { Database } from "../../store/Database";
import { RepositoryRegistry } from "../../repositories/RepositoryRegistry";
import { createLocalV2Runtime } from "../LocalV2Runtime";

const execFileAsync = promisify(execFile);
const runtimes: Array<Awaited<ReturnType<typeof createLocalV2Runtime>>> = [];
const directories: string[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("B6-A local runtime integration", () => {
  it("starts loopback API, pairs a device, registers a disposable project, and gates a commit through the persistent broker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "aic-b6-runtime-"));
    directories.push(root);
    const projectPath = path.join(root, "project");
    await mkdir(projectPath);
    await execFileAsync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: projectPath });
    await execFileAsync("git", ["config", "user.name", "B6 fixture"], { cwd: projectPath });
    await execFileAsync("git", ["config", "user.email", "b6-fixture@example.invalid"], { cwd: projectPath });
    await writeFile(path.join(projectPath, "README.md"), "initial\n");
    await execFileAsync("git", ["add", "README.md"], { cwd: projectPath });
    await execFileAsync("git", ["commit", "-m", "initial", "--quiet"], { cwd: projectPath });

    const database = new Database(path.join(root, "state.sqlite"));
    const config = new ConfigService();
    const registry = new RepositoryRegistry(config, undefined, database);
    const runtime = await createLocalV2Runtime(config, registry, {
      database, operatorId: "test-operator", port: 0, projectsRoot: path.join(root, "projects"),
    });
    runtimes.push(runtime);
    const health = await runtime.api.app.inject({ method: "GET", url: "/v1/health" });
    expect(health.statusCode).toBe(200);
    expect((health.json() as { status: string }).status).toBe("ok");

    const pairedResponse = await runtime.api.app.inject({
      method: "POST", url: "/v1/pair", payload: { code: runtime.api.pairingCode, name: "disposable test phone" },
    });
    expect(pairedResponse.statusCode).toBe(201);
    const paired = pairedResponse.json() as { deviceId: string; token: string };
    const auth = { authorization: `Bearer ${paired.token}` };

    const registration = await runtime.api.app.inject({
      method: "POST", url: "/v1/projects", headers: auth,
      payload: { kind: "register", name: "fixture-project", path: projectPath },
    });
    expect(registration.statusCode).toBe(201);
    const project = registration.json() as { id: string };
    const statusResponse = await runtime.api.app.inject({ method: "GET", url: `/v1/projects/${project.id}/status`, headers: auth });
    expect(statusResponse.statusCode).toBe(200);
    expect((statusResponse.json() as { branch?: string }).branch).toBe("main");
    const diffResponse = await runtime.api.app.inject({ method: "GET", url: `/v1/projects/${project.id}/diff`, headers: auth });
    expect(diffResponse.statusCode).toBe(200);
    expect((diffResponse.json() as { items: unknown[] }).items).toEqual([]);
    const resourceResponse = await runtime.api.app.inject({ method: "GET", url: "/v1/resources", headers: auth });
    expect(resourceResponse.statusCode).toBe(200);

    const profileResponse = await runtime.api.app.inject({
      method: "POST", url: "/v1/profiles", headers: auth, payload: { provider: "claude", label: "fixture Claude" },
    });
    expect(profileResponse.statusCode).toBe(201);
    const profile = profileResponse.json() as { id: string };
    const loginInstructions = await runtime.api.app.inject({ method: "GET", url: `/v1/profiles/${profile.id}/login-instructions`, headers: auth });
    expect(loginInstructions.statusCode).toBe(200);
    expect((loginInstructions.json() as { windows: string }).windows).toContain("CLAUDE_CONFIG_DIR");

    const conversationResponse = await runtime.api.app.inject({
      method: "POST", url: "/v1/conversations", headers: auth, payload: { projectId: project.id, profileId: profile.id },
    });
    expect(conversationResponse.statusCode).toBe(201);
    const conversation = conversationResponse.json() as { id: string };
    const conversations = await runtime.api.app.inject({ method: "GET", url: `/v1/conversations?projectId=${project.id}`, headers: auth });
    expect((conversations.json() as { items: Array<{ id: string }> }).items.map(({ id }) => id)).toContain(conversation.id);

    await writeFile(path.join(projectPath, "README.md"), "committed by approved API action\n");
    const commitResponse = await runtime.api.app.inject({
      method: "POST", url: `/v1/projects/${project.id}/git/commit`, headers: auth,
      payload: { arguments: { message: "approved fixture commit" } },
    });
    expect(commitResponse.statusCode).toBe(202);
    const { taskId } = commitResponse.json() as { taskId: string };
    const approval = await waitUntil(async () => {
      const response = await runtime.api.app.inject({ method: "GET", url: "/v1/approvals", headers: auth });
      const page = response.json() as { items: Array<{ id: string; bindingHash: string; arguments: { detail?: string } }> };
      return page.items[0];
    });
    expect(approval.arguments.detail).toContain("README.md");
    const decision = await runtime.api.app.inject({
      method: "POST", url: `/v1/approvals/${approval.id}`, headers: auth,
      payload: { decision: "approve", bindingHash: approval.bindingHash },
    });
    expect(decision.statusCode).toBe(200);
    const task = await waitUntil(async () => {
      const response = await runtime.api.app.inject({ method: "GET", url: `/v1/tasks/${taskId}`, headers: auth });
      const value = response.json() as { status: string };
      return value.status === "succeeded" || value.status === "failed" ? value : undefined;
    });
    expect(task.status).toBe("succeeded");
    const log = await execFileAsync("git", ["log", "-1", "--format=%s"], { cwd: projectPath });
    expect(log.stdout.trim()).toBe("approved fixture commit");

    const revoked = await runtime.api.app.inject({ method: "DELETE", url: `/v1/devices/${paired.deviceId}`, headers: auth });
    expect(revoked.statusCode).toBe(204);
    const denied = await runtime.api.app.inject({ method: "GET", url: "/v1/projects", headers: auth });
    expect(denied.statusCode).toBe(401);
  });
});

async function waitUntil<T>(read: () => Promise<T | undefined>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for local integration state.");
}
