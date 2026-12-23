import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killProcessTree } from "../killTree";

const liveAcceptance = process.env.AIC_LIVE_B0_ACCEPTANCE === "1";

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe("B0 disposable Windows process tree acceptance", () => {
  it.skipIf(!liveAcceptance)("terminates parent, child, and grandchild", async () => {
    const grandchildSource = "setInterval(() => {}, 1000)";
    const childSource = `const {spawn}=require('node:child_process'); const g=spawn(process.execPath,['-e',${JSON.stringify(grandchildSource)}],{stdio:'ignore'}); console.log('grandchild:'+g.pid); setInterval(()=>{},1000);`;
    const parentSource = `const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e',${JSON.stringify(childSource)}],{stdio:['ignore','pipe','ignore']}); console.log('child:'+c.pid); c.stdout.pipe(process.stdout); setInterval(()=>{},1000);`;
    const parent = spawn(process.execPath, ["-e", parentSource], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const lines: string[] = [];
    const pidsReady = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("process fixture did not report its descendant pids")), 5000);
      parent.stdout.on("data", (chunk: Buffer) => {
        lines.push(...chunk.toString().trim().split(/\r?\n/));
        if (lines.length >= 2) { clearTimeout(timeout); resolve(); }
      });
      parent.once("error", reject);
    });
    await pidsReady;
    const childPid = Number(lines.find((line) => line.startsWith("child:"))?.slice(6));
    const grandchildPid = Number(lines.find((line) => line.startsWith("grandchild:"))?.slice(11));
    expect(Number.isInteger(childPid) && childPid > 0).toBe(true);
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    try {
      killProcessTree(parent);
      await new Promise<void>((resolve) => parent.once("close", () => resolve()));
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(alive(childPid)).toBe(false);
      expect(alive(grandchildPid)).toBe(false);
    } finally {
      if (alive(parent.pid!)) killProcessTree(parent);
      for (const pid of [childPid, grandchildPid]) {
        if (alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* best-effort cleanup of disposable fixture only */ } }
      }
    }
  }, 15_000);
});
