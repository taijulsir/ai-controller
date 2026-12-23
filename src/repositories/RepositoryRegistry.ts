import { realpathSync } from "node:fs";
import type { IConfigService } from "../config/interfaces";
import type { Repository } from "../domain/repository/Repository";
import { Database } from "../store/Database";
import { RepositoryNotFoundError } from "./errors";
import type { IRepositoryRegistry } from "./interfaces";
import { RepositoryValidator } from "./RepositoryValidator";

export class RepositoryRegistry implements IRepositoryRegistry {
  private repositories?: Map<string, Repository>;
  private activeId?: string;
  private readonly database: Database;
  private readonly ownsDatabase: boolean;

  constructor(
    private readonly configService: IConfigService,
    private readonly validator: RepositoryValidator = new RepositoryValidator(),
    database?: Database,
  ) {
    this.database = database ?? new Database();
    this.ownsDatabase = !database;
    this.seedFromConfigurationOnce();
  }

  getAllRepositories(): Repository[] {
    return Array.from(this.ensureLoaded().values());
  }

  getRepository(id: string): Repository {
    const repository = this.ensureLoaded().get(id);
    if (!repository) {
      throw new RepositoryNotFoundError(id);
    }
    return repository;
  }

  getActiveRepository(): Repository | undefined {
    const repositories = this.ensureLoaded();
    return this.activeId ? repositories.get(this.activeId) : undefined;
  }

  setActiveRepository(id: string): void {
    if (!this.ensureLoaded().has(id)) {
      throw new RepositoryNotFoundError(id);
    }
    this.activeId = id;
  }

  repositoryExists(id: string): boolean {
    return this.ensureLoaded().has(id);
  }

  refresh(): void {
    this.load();
  }

  close(): void {
    if (this.ownsDatabase) this.database.close();
  }

  private seedFromConfigurationOnce(): void {
    this.database.transaction(() => {
      const seeded = this.database.connection.prepare("SELECT value FROM project_registry_meta WHERE key = 'yaml_seed_v1'").get();
      if (seeded) return;
      const insert = this.database.connection.prepare(`
        INSERT OR IGNORE INTO projects(id, name, path, default_branch, remote_url, archived_at)
        VALUES (?, ?, ?, ?, NULL, NULL)
      `);
      for (const repository of this.configService.getRepositories()) {
        try {
          const canonical = { ...repository, path: realpathSync(repository.path) };
          this.validator.validate(canonical);
          insert.run(canonical.id, canonical.name, canonical.path, canonical.defaultBranch || "main");
        } catch (error) {
          console.warn(`repository-registry: skipped seed "${repository.id}": ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      this.database.connection.prepare("INSERT INTO project_registry_meta(key, value) VALUES ('yaml_seed_v1', ?)").run(new Date().toISOString());
    });
  }

  private ensureLoaded(): Map<string, Repository> {
    if (!this.repositories) {
      this.load();
    }
    return this.repositories!;
  }

  private load(): void {
    const configured = new Map(this.configService.getRepositories().map((repository) => [repository.id, repository]));
    const rows = this.database.connection.prepare(
      "SELECT id, name, path, default_branch FROM projects WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE, id",
    ).all() as Array<{ id: string; name: string; path: string; default_branch: string }>;
    const valid: Repository[] = [];
    for (const row of rows) {
      const repository: Repository = {
        id: row.id,
        name: row.name,
        path: row.path,
        defaultBranch: row.default_branch,
        active: configured.get(row.id)?.active ?? false,
      };
      try {
        this.validator.validate(repository);
        valid.push(repository);
      } catch (error) {
        console.warn(`repository-registry: skipped "${repository.id}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    this.repositories = new Map(valid.map((repository) => [repository.id, repository]));
    this.activeId = valid.find((repository) => repository.active)?.id;
  }
}
