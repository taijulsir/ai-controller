import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyMigrations, CURRENT_SCHEMA_VERSION } from "./migrations";

export function resolveDatabasePath(): string {
  const dataDirectory = process.env.AIC_DATA_DIR
    ? path.resolve(process.env.AIC_DATA_DIR)
    : path.join(homedir(), ".ai-controller");
  return path.join(dataDirectory, "controller.sqlite");
}

/** Synchronous SQLite connection with WAL, foreign keys, busy timeout and versioned schema. */
export class Database {
  readonly connection: DatabaseSync;
  readonly filePath: string;
  private transactionDepth = 0;
  private savepointCounter = 0;

  constructor(filePath: string = resolveDatabasePath()) {
    this.filePath = filePath === ":memory:" ? filePath : path.resolve(filePath);
    if (this.filePath !== ":memory:") {
      const directory = path.dirname(this.filePath);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      // Windows uses inherited ACLs; chmod's POSIX mode bits do not provide
      // meaningful protection there. On Unix, restrict the data directory.
      if (process.platform !== "win32") chmodSync(directory, 0o700);
    }
    this.connection = new DatabaseSync(this.filePath);
    try {
      this.connection.exec("PRAGMA foreign_keys = ON");
      this.connection.exec("PRAGMA busy_timeout = 5000");
      this.connection.exec("PRAGMA journal_mode = WAL");
      this.connection.exec("PRAGMA synchronous = NORMAL");
      applyMigrations(this.connection);
      if (this.schemaVersion() !== CURRENT_SCHEMA_VERSION) {
        throw new Error(`Database schema initialization stopped at version ${this.schemaVersion()}.`);
      }
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  schemaVersion(): number {
    return Number((this.connection.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
  }

  transaction<T>(work: () => T): T {
    const outermost = this.transactionDepth === 0;
    const savepoint = `aic_tx_${++this.savepointCounter}`;
    this.connection.exec(outermost ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    this.transactionDepth++;
    try {
      const result = work();
      this.connection.exec(outermost ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      try {
        this.connection.exec(outermost ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        // Preserve the original failure if rollback itself also fails.
      }
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  close(): void {
    this.connection.close();
  }
}
