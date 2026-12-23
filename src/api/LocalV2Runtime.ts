import type { ConfigService } from "../config/ConfigService";
import type { RepositoryRegistry } from "../repositories/RepositoryRegistry";
import { ApprovalBroker } from "../approval/ApprovalBroker";
import { EventBus } from "../events/EventBus";
import { ProfileService } from "../agents/ProfileService";
import { ConversationService } from "../agents/ConversationService";
import { TaskQueue } from "../agents/TaskQueue";
import { ClaudeRunner } from "../agents/ClaudeRunner";
import { CodexRunner } from "../agents/CodexRunner";
import { ProjectService } from "../projects/ProjectService";
import { sharedProjectLock } from "../projects/ProjectLock";
import { Database } from "../store/Database";
import { createApiServer, type ApiServer } from "./server";
import { createLocalApiServices, type LocalApiServices } from "./LocalApiServices";

export interface LocalV2Runtime {
  readonly database: Database;
  readonly events: EventBus;
  readonly approvals: ApprovalBroker;
  readonly services: LocalApiServices;
  readonly api: ApiServer;
  start(): Promise<string>;
  close(): Promise<void>;
}

export function configuredOperatorId(configService: ConfigService): string {
  const telegram = configService.getTelegramConfig();
  const configured = process.env.AIC_APPROVAL_OPERATOR_ID?.trim();
  const operator = configured || telegram.security.admin_user_id || telegram.security.allowed_users[0];
  if (!operator) throw new Error("Set AIC_APPROVAL_OPERATOR_ID or configure one Telegram security operator before startup.");
  return operator;
}

/** Builds the complete local B6-A service graph around one migrated SQLite database. */
export async function createLocalV2Runtime(
  configService: ConfigService,
  registry: RepositoryRegistry,
  options: { database?: Database; operatorId?: string; port?: number; projectsRoot?: string } = {},
): Promise<LocalV2Runtime> {
  const database = options.database ?? new Database();
  const events = new EventBus(database);
  const approvals = new ApprovalBroker(database, events, {
    authorizedOperatorId: options.operatorId ?? configuredOperatorId(configService),
  });
  const profiles = new ProfileService(database);
  const conversations = new ConversationService(database);
  const projects = new ProjectService(database, registry, {
    requestApproval: (request) => approvals.requestGateApproval(request),
  }, { projectLock: sharedProjectLock, ...(options.projectsRoot ? { projectsRoot: options.projectsRoot } : {}) });
  const tasks = new TaskQueue(database, events, {
    claude: new ClaudeRunner(configService.getClaudeConfig().cli.executable),
    codex: new CodexRunner(),
  }, profiles, conversations, {
    getProject(projectId) {
      const project = projects.list().find((item) => item.id === projectId);
      if (!project) throw new Error("Project was not found.");
      return project;
    },
  }, sharedProjectLock);
  const operatorId = options.operatorId ?? configuredOperatorId(configService);
  const services = createLocalApiServices({ database, events, profiles, conversations, tasks, projects, approvals, operatorId });
  await tasks.start();
  services.start();
  const port = parsePort(process.env.AIC_API_PORT, 47831);
  const api = await createApiServer({
    database, events, services,
    host: process.env.AIC_API_HOST?.trim() || "127.0.0.1",
    port: options.port ?? port,
    pairingTtlMs: parsePositiveInteger(process.env.AIC_PAIRING_TTL_MS, 10 * 60_000),
  });
  return {
    database, events, approvals, services, api,
    start: () => api.listen(),
    async close() {
      approvals.shutdown();
      await api.close().catch(() => {});
      database.close();
    },
  };
}

function parsePort(value: string | undefined, fallback: number): number {
  const port = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("AIC_API_PORT must be an integer from 1 to 65535.");
  return port;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("AIC_PAIRING_TTL_MS must be a positive integer.");
  return number;
}
