import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "../Database";
import { CURRENT_SCHEMA_VERSION } from "../migrations";

describe("Database", () => {
  let directory: string;
  let filePath: string;
  let database: Database | undefined;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-store-test-"));
    filePath = path.join(directory, "controller.sqlite");
  });

  afterEach(async () => {
    database?.close();
    database = undefined;
    await rm(directory, { recursive: true, force: true });
  });

  it("applies idempotent migrations and configures WAL, foreign keys and indexes", () => {
    database = new Database(filePath);
    expect(database.schemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
    expect((database.connection.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    expect((database.connection.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect(Number((database.connection.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name='idx_approvals_status_expiry'").get() as { count: number }).count)).toBe(1);
    database.close();
    database = new Database(filePath);
    expect(database.schemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
    expect((database.connection.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='approvals'").get() as { count: number }).count).toBe(1);
  });

  it("enforces foreign keys and rolls back failed nested transactions", () => {
    database = new Database(filePath);
    expect(() => database!.connection.prepare(
      "INSERT INTO conversations(id, project_id, profile_id, title, created_at) VALUES ('c1','missing-project','missing-profile','x','now')",
    ).run()).toThrow();
    expect(() => database!.transaction(() => {
      database!.connection.prepare("INSERT INTO devices(id,name,token_hash,created_at) VALUES ('d1','device','hash','now')").run();
      database!.transaction(() => { throw new Error("rollback nested"); });
    })).toThrow("rollback nested");
    expect(Number((database!.connection.prepare("SELECT COUNT(*) AS count FROM devices").get() as { count: number }).count)).toBe(0);
  });
});
