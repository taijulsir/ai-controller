import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { isPathWithin } from "../projects/pathGuard";

/** Reject Compose features that can grant a container host filesystem or namespace access. */
export async function validateComposeSafety(projectRoot: string, composeFile: string): Promise<void> {
  const root = await realpath(projectRoot);
  const file = await realpath(composeFile);
  if (!isPathWithin(root, file)) throw new Error("Compose file must remain inside its registered project.");
  const source = await readFile(file, "utf8");
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length) throw new Error("Compose file is invalid YAML.");
  const config = document.toJS() as Record<string, unknown>;
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Compose document must be a mapping.");
  if (config.include !== undefined || config.extends !== undefined) throw new Error("Compose include and extends are disabled because they can escape project validation.");
  const services = record(config.services);
  if (!Object.keys(services).length) throw new Error("Compose file must define at least one service.");
  for (const groupName of ["secrets", "configs"] as const) {
    const group = record(config[groupName]);
    for (const [resourceName, raw] of Object.entries(group)) {
      const filePath = record(raw).file;
      if (filePath === undefined) continue;
      if (typeof filePath !== "string" || filePath.includes("${")) throw new Error(`Compose ${groupName} ${resourceName} has an unsafe file path.`);
      try { if (!isPathWithin(root, await realpath(path.resolve(path.dirname(file), filePath)))) throw new Error(); }
      catch { throw new Error(`Compose ${groupName} ${resourceName} file must resolve inside the project.`); }
    }
  }
  for (const [name, raw] of Object.entries(services)) {
    const service = record(raw);
    if (service.privileged === true || service.pid === "host" || service.network_mode === "host" || service.networkMode === "host" || service.ipc === "host" || service.userns_mode === "host" || service.extends !== undefined || service.cap_add !== undefined || service.capAdd !== undefined || service.security_opt !== undefined || service.securityOpt !== undefined) {
      throw new Error(`Compose service ${name} requests host-level privilege or namespace access.`);
    }
    if (service.devices !== undefined || service.volumes_from !== undefined || service.volumesFrom !== undefined) throw new Error(`Compose service ${name} requests host device or inherited-volume access.`);
    const volumes = service.volumes;
    if (volumes !== undefined && !Array.isArray(volumes)) throw new Error(`Compose service ${name} has an invalid volumes list.`);
    for (const volume of (volumes ?? []) as unknown[]) await validateVolume(root, path.dirname(file), volume, name);
    const envFiles = service.env_file ?? service.envFile;
    if (envFiles !== undefined) {
      const values = Array.isArray(envFiles) ? envFiles : [envFiles];
      for (const value of values) {
        const envFile = typeof value === "string" ? value : record(value).path;
        if (typeof envFile !== "string" || envFile.includes("${")) throw new Error(`Compose service ${name} has an unsafe env_file path.`);
        const absolute = path.resolve(path.dirname(file), envFile);
        try { if (!isPathWithin(root, await realpath(absolute))) throw new Error(); }
        catch { throw new Error(`Compose service ${name} env_file must resolve inside the project.`); }
      }
    }
  }
}

async function validateVolume(root: string, composeDir: string, volume: unknown, service: string): Promise<void> {
  let source: string | undefined;
  if (typeof volume === "string") {
    if (volume.includes("${")) throw new Error(`Compose service ${service} uses an interpolated volume path.`);
    const parts = volume.split(":");
    // A single segment is a named Docker volume. Two or more segments use a
    // source:target form; drive-letter paths on Windows need their own split.
    if (parts.length >= 2) source = /^[A-Za-z]:[\\/]/.test(volume) ? volume.slice(0, 3) : parts[0];
  } else {
    const item = record(volume);
    if (item.type === "bind") {
      if (typeof item.source !== "string" || item.source.includes("${")) throw new Error(`Compose service ${service} has an unsafe bind source.`);
      source = item.source;
    }
  }
  if (!source) return;
  if (path.isAbsolute(source) || path.win32.isAbsolute(source)) {
    const candidate = path.resolve(source);
    if (!isPathWithin(root, candidate)) throw new Error(`Compose service ${service} bind mount escapes the project.`);
    let resolved: string;
    try { resolved = await realpath(source); } catch { throw new Error(`Compose service ${service} bind source does not exist.`); }
    if (!isPathWithin(root, resolved)) throw new Error(`Compose service ${service} bind mount escapes the project.`);
  } else {
    const resolved = path.resolve(composeDir, source);
    let existing = resolved;
    while (true) {
      try { existing = await realpath(existing); break; }
      catch (error) { const parent = path.dirname(existing); if (parent === existing) throw error; existing = parent; }
    }
    if (!isPathWithin(root, existing) || !isPathWithin(root, resolved)) throw new Error(`Compose service ${service} bind mount escapes the project.`);
  }
}

function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
