import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Database } from "../store/Database";
import { resolveCli } from "../process/resolveCli";
import { runProcess } from "../process/runProcess";
import { redactSecrets } from "../security/redact";
import type { CreateProfileRequest, ProfileDto, ProfileStatusDto } from "../api/contracts";

interface ProfileRow { id: string; provider: "claude" | "codex"; label: string; config_dir: string; created_at: string }

/** Profile metadata and isolated official CLI home directories. Credentials are never read by this service. */
export class ProfileService {
  private readonly profileRoot: string;
  constructor(private readonly database: Database) {
    this.profileRoot = path.join(path.dirname(database.filePath), "profiles");
  }

  create(request: CreateProfileRequest): ProfileDto {
    const label = request.label.trim();
    if (!label || label.length > 80) throw new Error("Profile label must contain 1 to 80 characters.");
    const id = randomUUID();
    const directory = path.join(this.profileRoot, id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const createdAt = new Date().toISOString();
    try {
      this.database.transaction(() => this.database.connection.prepare(
        "INSERT INTO profiles(id, provider, label, config_dir, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, request.provider, redactSecrets(label), directory, createdAt));
    } catch (error) {
      throw new Error(`Could not create profile: ${redactSecrets(error)}`);
    }
    return { id, provider: request.provider, label: redactSecrets(label), createdAt };
  }

  list(): ProfileDto[] {
    const rows = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles ORDER BY created_at, id").all() as unknown as ProfileRow[];
    return rows.map(({ id, provider, label, created_at }) => ({ id, provider, label, createdAt: created_at }));
  }

  get(profileId: string): ProfileDto | undefined {
    const row = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles WHERE id = ?").get(profileId) as ProfileRow | undefined;
    return row ? { id: row.id, provider: row.provider, label: row.label, createdAt: row.created_at } : undefined;
  }

  getConfigDirectory(profileId: string, provider?: "claude" | "codex"): string {
    const row = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles WHERE id = ?").get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("AI profile was not found.");
    if (provider && row.provider !== provider) throw new Error("AI profile provider does not match the selected runner.");
    return row.config_dir;
  }

  getEnvironment(profileId: string): NodeJS.ProcessEnv {
    const row = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles WHERE id = ?").get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("AI profile was not found.");
    return row.provider === "claude" ? { CLAUDE_CONFIG_DIR: row.config_dir } : { CODEX_HOME: row.config_dir };
  }

  /** Reports only a boolean; provider stdout, account names, and auth payloads are discarded. */
  async status(profileId: string): Promise<ProfileStatusDto> {
    const row = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles WHERE id = ?").get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("AI profile was not found.");
    const env = row.provider === "claude" ? { CLAUDE_CONFIG_DIR: row.config_dir } : { CODEX_HOME: row.config_dir };
    try {
      const cli = await resolveCli(row.provider);
      const args = row.provider === "claude" ? ["auth", "status", "--json"] : ["login", "status"];
      const result = await runProcess(cli.command, [...cli.prefixArgs, ...args], { cwd: row.config_dir, env, timeoutMs: 15_000, maxBuffer: 64 * 1024 });
      let loggedIn = true;
      if (row.provider === "claude") {
        const status = JSON.parse(String(result.stdout)) as { loggedIn?: unknown; logged_in?: unknown };
        loggedIn = status.loggedIn === true || status.logged_in === true;
      }
      return { profileId: row.id, provider: row.provider, loggedIn };
    } catch {
      return { profileId: row.id, provider: row.provider, loggedIn: false };
    }
  }

  loginInstructions(profileId: string): { provider: "claude" | "codex"; windows: string; unix: string } {
    const row = this.database.connection.prepare("SELECT id, provider, label, config_dir, created_at FROM profiles WHERE id = ?").get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("AI profile was not found.");
    const variable = row.provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const command = row.provider === "claude" ? "claude auth login" : "codex login";
    const quoted = row.config_dir.replaceAll("'", "''");
    const unixQuoted = `'${row.config_dir.replaceAll("'", "'\\''")}'`;
    return {
      provider: row.provider,
      windows: `$env:${variable} = '${quoted}'; ${command}`,
      unix: `${variable}=${unixQuoted} ${command}`,
    };
  }

  /** Deletes metadata only; host CLI auth files are retained for explicit operator cleanup. */
  delete(profileId: string): boolean {
    return this.database.transaction(() => Number(this.database.connection.prepare("DELETE FROM profiles WHERE id = ?").run(profileId).changes) === 1);
  }
}
