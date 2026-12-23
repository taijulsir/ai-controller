import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GitCommandError } from "./errors";
import { GIT_BINARY } from "./GitConstants";
import { runProcess } from "../process/runProcess";

// Telegram bot uploads cap at 50MB -- matched here so a large-but-legitimate
// tracked file (an image, a bundled binary) never hits Node's default 1MB
// child_process stdout limit before it can even become an artifact.
const MAX_FILE_CONTENT_BYTES = 50 * 1024 * 1024;

export interface GitCommandRunnerOptions {
  dryRun?: boolean;
}

export class GitCommandRunner {
  private hookDirectory?: Promise<string>;
  // dryRun is unused today; it exists so a future dry-run mode only needs to
  // change the body of run(), not the constructor or body.
  constructor(private readonly options: GitCommandRunnerOptions = {}) {}

  // env is an additive override merged over process.env -- used only by the
  // undo snapshot mechanism to point add/write-tree at a throwaway
  // GIT_INDEX_FILE instead of the repository's real index. Every other
  // caller omits it and gets today's exact behavior.
  async run(cwd: string, args: string[], env?: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> {
    try {
      this.assertSafeArguments(args);
      const hooks = await this.getDisabledHooksDirectory();
      const { stdout } = await runProcess(GIT_BINARY, ["-c", `core.hooksPath=${hooks}`, ...args], { cwd, env, signal, timeoutMs: 120_000, maxBuffer: 16 * 1024 * 1024 });
      return String(stdout).trim();
    } catch (error) {
      throw new GitCommandError(args, error);
    }
  }

  private getDisabledHooksDirectory(): Promise<string> {
    this.hookDirectory ??= (async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "ai-controller-empty-hooks-"));
      await chmod(directory, 0o555).catch(() => {});
      return directory;
    })();
    return this.hookDirectory;
  }

  private assertSafeArguments(args: string[]): void {
    if (args.some((arg) => /^(?:--exec(?:=|$)|--output(?:=|$)|--config-env(?:=|$)|-c$|--exec-path(?:=|$))/i.test(arg))) {
      throw new Error("Git command contains a prohibited option.");
    }
    if (args[0] === "rebase" && args.some((arg) => arg.startsWith("--") && !["--abort", "--continue"].includes(arg))) {
      throw new Error("Git rebase options are restricted.");
    }
  }

  // Binary-safe: stdout is captured as raw bytes, never decoded as UTF-8.
  // GitAdapter.readFile is the one caller -- forcing a blob's content (which
  // may be an image, a compiled binary, anything) through UTF-8 decoding
  // would silently corrupt any byte sequence that isn't valid UTF-8 (verified
  // empirically: invalid sequences are replaced with U+FFFD, changing both
  // the byte length and content, non-reversibly).
  async runBinary(cwd: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
    try {
      this.assertSafeArguments(args);
      const hooks = await this.getDisabledHooksDirectory();
      const { stdout } = await runProcess(GIT_BINARY, ["-c", `core.hooksPath=${hooks}`, ...args], { cwd, signal, timeoutMs: 120_000, maxBuffer: MAX_FILE_CONTENT_BYTES, encoding: "buffer" });
      return stdout as Buffer;
    } catch (error) {
      throw new GitCommandError(args, error);
    }
  }
}
