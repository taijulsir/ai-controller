import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateComposeSafety } from "../validateComposeSafety";

describe("validateComposeSafety", () => {
  let root = "";
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = ""; });
  async function fixture(text: string): Promise<string> {
    root = await mkdtemp(path.join(tmpdir(), "aic-compose-safe-"));
    await mkdir(path.join(root, "deploy")); await writeFile(path.join(root, "deploy", "compose.yaml"), text);
    return path.join(root, "deploy", "compose.yaml");
  }
  it("allows project-scoped Compose files and relative binds", async () => {
    const file = await fixture("services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ../data:/data\n");
    await mkdir(path.join(root, "data"));
    await expect(validateComposeSafety(root, file)).resolves.toBeUndefined();
  });
  it("rejects host privileges, host binds, and variable-interpolated mounts", async () => {
    const file = await fixture("services:\n  app:\n    image: example\n    privileged: true\n");
    await expect(validateComposeSafety(root, file)).rejects.toThrow(/host-level/);
    await writeFile(file, "services:\n  app:\n    image: example\n    volumes:\n      - /etc:/host\n");
    await expect(validateComposeSafety(root, file)).rejects.toThrow(/escapes/);
    await writeFile(file, "services:\n  app:\n    image: example\n    volumes:\n      - ${HOST_PATH}:/host\n");
    await expect(validateComposeSafety(root, file)).rejects.toThrow(/interpolated/);
  });
});
