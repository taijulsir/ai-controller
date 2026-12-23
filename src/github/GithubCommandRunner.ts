import { GithubCommandError } from "./errors";
import { runProcess } from "../process/runProcess";

export class GithubCommandRunner {
  async run(executable: string, cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
    try {
      const { stdout } = await runProcess(executable, args, { cwd, signal, timeoutMs: 120_000, maxBuffer: 16 * 1024 * 1024 });
      return String(stdout).trim();
    } catch (error) {
      throw new GithubCommandError(executable, args, error);
    }
  }
}
