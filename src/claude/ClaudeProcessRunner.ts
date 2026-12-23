import { spawn } from "node:child_process";
import { buildChildEnvironment } from "../process/childEnv";
import { killProcessTree } from "../process/killTree";
import { resolveCli } from "../process/resolveCli";
import { redactSecrets } from "../security/redact";

export interface ClaudeProcessHandle {
  readonly stdout: AsyncIterable<string>;
  readonly exitCode: Promise<number | null>;
  getStderr(): string;
  kill(): void;
}

export class ClaudeProcessRunner {
  async spawn(executable: string, args: string[], cwd: string, prompt: string): Promise<ClaudeProcessHandle> {
    const cli = await resolveCli("claude", executable);
    const child = spawn(cli.command, [...cli.prefixArgs, ...args], {
      cwd, env: buildChildEnvironment(), stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true, detached: process.platform !== "win32",
    });
    child.stdin?.end(prompt);

    let stderrOutput = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrOutput = redactSecrets(stderrOutput + chunk.toString()).slice(-64 * 1024);
    });

    // Without a listener, Node treats an unhandled "error" event (e.g. the
    // configured executable doesn't exist / isn't on PATH) as an uncaught
    // exception and crashes the whole process. Capturing it here and
    // rejecting `exitCode` turns that into a normal rejected promise that
    // flows through ClaudeAdapter.stream()'s existing try/catch instead.
    let spawnError: Error | undefined;
    const exitCode = new Promise<number | null>((resolve, reject) => {
      child.on("error", (error) => {
        spawnError = error;
        reject(error);
      });
      child.on("close", (code) => resolve(code));
    });
    // A caller may drain `stdout` without ever awaiting `exitCode` (or await
    // it only after `stdout` already threw) — this keeps that path from
    // also triggering Node's unhandled-rejection warning for the same error.
    exitCode.catch(() => {});

    async function* stdoutChunks(): AsyncIterable<string> {
      for await (const chunk of child.stdout) {
        yield chunk.toString();
      }
      // On a spawn failure, `stdout` ends with zero data before `exitCode`
      // settles — surface the error here too, so a consumer that only
      // iterates `stdout` (as ClaudeAdapter.stream() does, before it ever
      // reaches `await handle.exitCode`) still observes the failure instead
      // of silently seeing an empty, successful-looking stream.
      if (spawnError) {
        throw spawnError;
      }
    }

    return {
      stdout: stdoutChunks(),
      exitCode,
      getStderr: () => stderrOutput,
      kill: () => killProcessTree(child),
    };
  }
}
