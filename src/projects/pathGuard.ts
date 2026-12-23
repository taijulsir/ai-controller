import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";

function normalizedForCompare(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}

export function isPathWithin(rootPath: string, candidatePath: string): boolean {
  const root = normalizedForCompare(rootPath);
  const candidate = normalizedForCompare(candidatePath);
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/** Resolve an existing directory and reject a path which escapes through a link or junction. */
export async function resolveContainedDirectory(rootPath: string, candidatePath: string): Promise<string> {
  const root = await realpath(path.resolve(rootPath));
  if (candidatePath.split(/[\\/]/).includes("..")) throw new Error("Project path must not contain parent traversal.");
  const candidate = await realpath(path.resolve(candidatePath));
  if (!isPathWithin(root, candidate)) throw new Error("Project path escapes the configured projects root.");
  const info = await stat(candidate);
  if (!info.isDirectory()) throw new Error("Project path must be a directory.");
  return candidate;
}

/** Resolve a child path through existing filesystem components, checking every symlink/junction target. */
export async function resolveProjectPath(projectPath: string, relativePath: string): Promise<string> {
  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes("..")) {
    throw new Error("Project-relative path is invalid.");
  }
  const root = await realpath(path.resolve(projectPath));
  const candidate = path.resolve(root, relativePath);
  if (!isPathWithin(root, candidate)) throw new Error("Project-relative path escapes the project.");

  let current = root;
  const parts = path.relative(root, candidate).split(path.sep).filter(Boolean);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) current = await realpath(current);
      if (!isPathWithin(root, current)) throw new Error("Project-relative path escapes through a symbolic link or junction.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Missing suffixes cannot contain a link. Existing parents have already
        // been resolved and checked above.
        current = path.join(current, ...parts.slice(index + 1));
        break;
      }
      throw error;
    }
  }
  if (!isPathWithin(root, current)) throw new Error("Project-relative path escapes the project.");
  return current;
}
