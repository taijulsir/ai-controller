import { spawn } from "node:child_process";
import { buildChildEnvironment } from "./childEnv";

/** Idempotently terminate a child and every descendant it started. */
export function killProcessTree(child: { pid?: number; kill(signal?: NodeJS.Signals | number): boolean }): void {
  if (!child.pid) {
    child.kill();
    return;
  }
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", env: buildChildEnvironment() });
    killer.on("error", () => child.kill());
    killer.on("close", (code) => { if (code !== 0) child.kill(); });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}
