import type { DatabaseSync } from "node:sqlite";

export interface Migration {
  version: number;
  name: string;
  apply(database: DatabaseSync): void;
}

const initialSchema: Migration = {
  version: 1,
  name: "initial-v2-schema",
  apply(database) {
    database.exec(`
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE profiles (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        label TEXT NOT NULL,
        config_dir TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        default_branch TEXT NOT NULL,
        remote_url TEXT,
        archived_at TEXT
      );
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        cli_session_id TEXT,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        project_id TEXT,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        status TEXT NOT NULL,
        input TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT
      );
      CREATE TABLE events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        correlation_id TEXT NOT NULL,
        action TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        binding_hash TEXT NOT NULL,
        project_id TEXT,
        authorized_operator_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT,
        reason TEXT
      );
      CREATE TABLE audit (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        result TEXT NOT NULL
      );
      CREATE INDEX idx_conversations_project_created ON conversations(project_id, created_at DESC);
      CREATE INDEX idx_messages_conversation_created ON messages(conversation_id, created_at, id);
      CREATE INDEX idx_tasks_project_created ON tasks(project_id, created_at DESC);
      CREATE INDEX idx_tasks_status_created ON tasks(status, created_at);
      CREATE INDEX idx_events_task_seq ON events(task_id, seq);
      CREATE INDEX idx_events_type_seq ON events(type, seq);
      CREATE INDEX idx_events_at ON events(at);
      CREATE INDEX idx_approvals_status_expiry ON approvals(status, expires_at);
      CREATE INDEX idx_approvals_correlation_status ON approvals(correlation_id, status);
      CREATE INDEX idx_audit_at ON audit(at);
    `);
  },
};

const projectRegistrySeedMarker: Migration = {
  version: 2,
  name: "project-registry-yaml-seed-marker",
  apply(database) {
    database.exec(`
      CREATE TABLE project_registry_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  },
};

const runtimeAndEnvironment: Migration = {
  version: 3,
  name: "runtime-and-environment",
  apply(database) {
    database.exec(`
      CREATE TABLE runtime_definitions (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        compose_files_json TEXT NOT NULL,
        service TEXT,
        cpu_limit REAL,
        memory_limit_bytes INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE runtime_history (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        action TEXT NOT NULL,
        status TEXT NOT NULL,
        at TEXT NOT NULL,
        detail TEXT
      );
      CREATE INDEX idx_runtime_history_at ON runtime_history(at DESC);
      CREATE TABLE environment_values (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        nonce TEXT NOT NULL,
        tag TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(project_id, name)
      );
    `);
  },
};

export const MIGRATIONS: readonly Migration[] = [initialSchema, projectRegistrySeedMarker, runtimeAndEnvironment];
export const CURRENT_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function applyMigrations(database: DatabaseSync): void {
  let version = Number((database.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(`Database schema version ${version} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`);
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    database.exec("BEGIN EXCLUSIVE");
    try {
      const current = Number((database.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
      if (current < migration.version) {
        migration.apply(database);
        database.exec(`PRAGMA user_version = ${migration.version}`);
      }
      database.exec("COMMIT");
      version = migration.version;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}
