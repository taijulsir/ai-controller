import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { buildChildEnvironment } from "./childEnv";

const execFileAsync = promisify(execFile);
export interface ResolvedCli { command: string; prefixArgs: string[] }

function pathMatches(name: string): string | undefined {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const extension of extensions) {
      const candidate = path.join(dir, name.endsWith(extension) ? name : name + extension);
      if (existsSync(candidate) && !candidate.toLowerCase().endsWith(".cmd") && !candidate.toLowerCase().endsWith(".bat")) return candidate;
    }
  }
  return undefined;
}

export function resolveExecutableOnPath(name: string): string | undefined {
  return pathMatches(name);
}

async function npmPackageBin(packageName: string, binName: string): Promise<ResolvedCli | undefined> {
  try {
    const npmCommand = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "npm";
    const npmArgs = process.platform === "win32" ? ["/d", "/s", "/c", "npm root -g"] : ["root", "-g"];
    const { stdout } = await execFileAsync(npmCommand, npmArgs, { env: buildChildEnvironment(), windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
    const packageDir = path.join(stdout.trim(), ...packageName.split("/"));
    const metadata = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const relative = typeof metadata.bin === "string" ? metadata.bin : metadata.bin?.[binName];
    if (relative) {
      const entry = path.resolve(packageDir, relative);
      if (existsSync(entry)) {
        return /\.exe$/i.test(entry)
          ? { command: entry, prefixArgs: [] }
          : { command: process.execPath, prefixArgs: [entry] };
      }
    }
  } catch { /* PATH resolution below remains available. */ }
  return undefined;
}

/** Resolve installed CLIs from PATH and their package metadata, never guessed package paths. */
export async function resolveCli(name: "claude" | "codex", configured?: string): Promise<ResolvedCli> {
  if (configured && path.isAbsolute(configured) && existsSync(configured)) {
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(configured)) {
      const pkg = await npmPackageBin(name === "claude" ? "@anthropic-ai/claude-code" : "@openai/codex", name);
      if (pkg) return pkg;
      throw new Error(`Configured ${name} launcher is a Windows command shim; its JavaScript package entry could not be resolved.`);
    }
    return { command: configured, prefixArgs: [] };
  }
  const fromPath = pathMatches(configured || name);
  if (fromPath) return { command: fromPath, prefixArgs: [] };
  const pkg = await npmPackageBin(name === "claude" ? "@anthropic-ai/claude-code" : "@openai/codex", name);
  if (pkg) return pkg;
  throw new Error(`Could not locate ${name} on PATH or through the global npm package registry.`);
}
