import { spawn } from "node:child_process";
import { buildChildEnvironment } from "./childEnv";
import { killProcessTree } from "./killTree";

export interface RunProcessOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBuffer: number;
  encoding?: "utf8" | "buffer";
  signal?: AbortSignal;
}

export interface RunProcessResult { stdout: string | Buffer; stderr: string }

/** Capture a noninteractive CLI with bounded output, timeout, clean env and tree cancellation. */
export function runProcess(command: string, args: string[], options: RunProcessOptions): Promise<RunProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd, env: buildChildEnvironment(options.env),
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      detached: process.platform !== "win32",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure: Error & { code?: number; stdout?: Buffer; stderr?: string } | undefined;
    let settled = false;
    const failAndKill = (error: Error) => {
      if (failure) return;
      failure = error as Error & { code?: number; stdout?: Buffer; stderr?: string };
      killProcessTree(child);
    };
    const timeout = setTimeout(() => {
      const error = new Error(`Process timed out after ${options.timeoutMs}ms`) as Error & { code?: number };
      error.code = -1;
      failAndKill(error);
    }, options.timeoutMs);
    const abort = (): void => {
      const error = new Error("Process was cancelled.") as Error & { code?: string };
      error.code = "ABORT_ERR";
      failAndKill(error);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxBuffer) return failAndKill(new Error("Process stdout exceeded its configured limit."));
      stdout.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > options.maxBuffer) return failAndKill(new Error("Process stderr exceeded its configured limit."));
      stderr.push(Buffer.from(chunk));
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      const out = Buffer.concat(stdout);
      const err = Buffer.concat(stderr).toString("utf8");
      if (failure) {
        failure.stdout = out;
        failure.stderr = err;
        reject(failure);
      } else if (code !== 0) {
        const error = new Error(err.trim() || `Process exited with code ${String(code)}.`) as Error & { code?: number; stdout?: Buffer; stderr?: string };
        error.code = code ?? undefined;
        error.stdout = out;
        error.stderr = err;
        reject(error);
      } else {
        resolve({ stdout: options.encoding === "buffer" ? out : out.toString("utf8"), stderr: err });
      }
    });
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener("abort", abort, { once: true });
  });
}
