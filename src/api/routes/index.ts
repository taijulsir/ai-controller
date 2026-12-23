import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DeviceAuthenticator } from "../auth";
import type { ApiServices } from "../services";
import type { DeviceDto, GitAction, Identifier } from "../contracts";
import type { ResourceMonitor } from "../../resources/ResourceMonitor";
import type { Database } from "../../store/Database";
import { redactSecrets } from "../../security/redact";
import type { GitProviderId, MergeStrategy } from "../../gitproviders/types";

const idParamsSchema = { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string", minLength: 1, maxLength: 128 } } } as const;
const pagedQuerySchema = { type: "object", additionalProperties: false, properties: {
  limit: { type: "integer", minimum: 1, maximum: 200 }, before: { type: "string", maxLength: 256 },
} } as const;

export interface RouteContext {
  auth: DeviceAuthenticator;
  database: Database;
  services: ApiServices;
  resources: ResourceMonitor;
  closeDeviceSockets: (deviceId: string) => void;
  pairing: { code: string; expired: boolean; remainingAttempts: number };
  pair: (code: string, name: string) => { deviceId: string; token: string } | undefined;
  rateLimit: (key: string, max: number, windowMs: number) => boolean;
}

export async function registerApiRoutes(app: FastifyInstance, context: RouteContext): Promise<void> {
  const devices = new WeakMap<FastifyRequest, DeviceDto>();
  const authorized = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const ip = request.ip;
    if (!context.rateLimit(`auth:${ip}`, 120, 60_000)) return reply.code(429).send(error("rate_limited", "Too many requests."));
    const device = context.auth.authenticate(request);
    if (!device) {
      if (!context.rateLimit(`auth-failure:${ip}`, 10, 60_000)) return reply.code(429).send(error("rate_limited", "Too many authentication failures."));
      return reply.code(401).send(error("unauthorized", "A valid device token is required."));
    }
    devices.set(request, device);
  };
  const actor = (request: FastifyRequest): DeviceDto => devices.get(request)!;

  app.get("/v1/health", async () => ({ status: "ok", version: "2", uptimeSeconds: Math.floor(process.uptime()) }));
  app.get("/v1/resources", { preHandler: authorized }, async () => context.resources.sample());
  app.get("/v1/execution-capabilities", { preHandler: authorized }, async () => context.services.executionCapabilities());
  app.get("/v1/runtime", { preHandler: authorized }, async () => context.services.runtime.snapshot());
  app.post("/v1/runtime/cleanup/candidates", { preHandler: authorized }, async () => ({ items: await context.services.runtime.cleanupCandidates() }));
  app.post<{ Body: { candidates: Array<{ id: string; kind: "container" | "image" | "network" | "volume" }> } }>("/v1/runtime/cleanup/execute", {
    preHandler: authorized,
    schema: { body: { type: "object", additionalProperties: false, required: ["candidates"], properties: { candidates: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["id", "kind"], properties: { id: { type: "string", minLength: 1, maxLength: 256 }, kind: { type: "string", enum: ["container", "image", "network", "volume"] } } } } } } },
  }, async (request) => {
    const records = await context.services.runtime.cleanup(request.body.candidates);
    audit(context.database, actor(request).id, "runtime.cleanup", String(records.length), "completed");
    return { items: records };
  });
  app.get<{ Params: { id: string } }>("/v1/projects/:id/runtime/definition", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => ({ definition: context.services.runtime.definition(request.params.id) ?? null }));
  app.put<{ Params: { id: string }; Body: { composeFiles: string[]; service?: string; cpuLimit?: number; memoryLimitBytes?: number } }>("/v1/projects/:id/runtime/definition", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["composeFiles"], properties: { composeFiles: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 4096 } }, service: { type: "string", maxLength: 128 }, cpuLimit: { type: "number", minimum: 0.1, maximum: 64 }, memoryLimitBytes: { type: "integer", minimum: 67108864, maximum: 68719476736 } } } },
  }, async (request) => {
    await context.services.runtime.setDefinition(request.params.id, request.body);
    audit(context.database, actor(request).id, "runtime.definition.set", request.params.id, "success");
    return { saved: true };
  });
  app.post<{ Params: { id: string; action: "start" | "stop" | "restart" | "logs" }; Body?: { tail?: number } }>("/v1/projects/:id/runtime/:action", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["id", "action"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, action: { type: "string", enum: ["start", "stop", "restart", "logs"] } } }, body: { type: "object", additionalProperties: false, properties: { tail: { type: "integer", minimum: 1, maximum: 2000 } } } },
  }, async (request) => {
    const result = await context.services.runtime.operate(request.params.id, request.params.action, request.body?.tail);
    audit(context.database, actor(request).id, `runtime.${request.params.action}`, request.params.id, result.record.status);
    return { output: redactSecrets(result.output), record: result.record };
  });
  app.get<{ Params: { id: string } }>("/v1/projects/:id/preview", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => context.services.preview.status(request.params.id));
  app.post<{ Params: { id: string; action: "start" | "stop" } }>("/v1/projects/:id/preview/:action", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["id", "action"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, action: { type: "string", enum: ["start", "stop"] } } } },
  }, async (request) => request.params.action === "start" ? context.services.preview.start(request.params.id) : context.services.preview.stop(request.params.id));
  app.get<{ Params: { id: string } }>("/v1/projects/:id/environment", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => ({ items: context.services.environment.names(request.params.id) }));
  app.put<{ Params: { id: string }; Body: { name: string; value: string } }>("/v1/projects/:id/environment", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["name", "value"], properties: { name: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" }, value: { type: "string", maxLength: 65536 } } } },
  }, async (request) => { context.services.environment.set(request.params.id, request.body.name, request.body.value); audit(context.database, actor(request).id, "environment.set", `${request.params.id}:${request.body.name}`, "success"); return { saved: true }; });
  app.delete<{ Params: { id: string; name: string } }>("/v1/projects/:id/environment/:name", { preHandler: authorized, schema: { params: { type: "object", additionalProperties: false, required: ["id", "name"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, name: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" } } } } }, async (request) => { context.services.environment.delete(request.params.id, request.params.name); audit(context.database, actor(request).id, "environment.delete", `${request.params.id}:${request.params.name}`, "success"); return { deleted: true }; });
  app.get("/v1/providers/status", { preHandler: authorized }, async () => ({ items: await context.services.providers.status() }));
  app.get<{ Params: { provider: GitProviderId }; Querystring: { limit?: number } }>("/v1/providers/:provider/repositories", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["provider"], properties: { provider: { type: "string", enum: ["github", "gitlab"] } } }, querystring: { type: "object", additionalProperties: false, properties: { limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  }, async (request) => ({ items: await context.services.providers.listRepositories(request.params.provider, request.query.limit) }));
  app.post<{ Params: { provider: GitProviderId }; Body: { name: string; visibility: "private" | "public"; description?: string } }>("/v1/providers/:provider/repositories", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["provider"], properties: { provider: { type: "string", enum: ["github", "gitlab"] } } }, body: { type: "object", additionalProperties: false, required: ["name", "visibility"], properties: { name: { type: "string", minLength: 1, maxLength: 100 }, visibility: { type: "string", enum: ["private", "public"] }, description: { type: "string", maxLength: 1000 } } } },
  }, async (request, reply) => {
    const repository = await context.services.providers.createRepository(request.params.provider, request.body);
    audit(context.database, actor(request).id, `${request.params.provider}.repository.create`, repository.fullName, "success");
    return reply.code(201).send(repository);
  });
  app.get<{ Params: { id: string }; Querystring: { provider: GitProviderId; repository: string } }>("/v1/projects/:id/requests", {
    preHandler: authorized,
    schema: { params: idParamsSchema, querystring: { type: "object", additionalProperties: false, required: ["provider", "repository"], properties: { provider: { type: "string", enum: ["github", "gitlab"] }, repository: { type: "string", pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", maxLength: 256 } } } },
  }, async (request) => ({ items: await context.services.providers.listRequests(request.query.provider, request.query.repository) }));
  app.get<{ Params: { id: string; requestId: string }; Querystring: { provider: GitProviderId; repository: string } }>("/v1/projects/:id/requests/:requestId", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["id", "requestId"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, requestId: { type: "string", pattern: "^[1-9][0-9]{0,11}$" } } }, querystring: { type: "object", additionalProperties: false, required: ["provider", "repository"], properties: { provider: { type: "string", enum: ["github", "gitlab"] }, repository: { type: "string", pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", maxLength: 256 } } } },
  }, async (request) => context.services.providers.getRequest(request.query.provider, request.query.repository, request.params.requestId));
  app.post<{ Params: { id: string }; Body: { provider: GitProviderId; repository: string; title: string; description?: string; sourceBranch: string; targetBranch: string } }>("/v1/projects/:id/requests", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["provider", "repository", "title", "sourceBranch", "targetBranch"], properties: { provider: { type: "string", enum: ["github", "gitlab"] }, repository: { type: "string", pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", maxLength: 256 }, title: { type: "string", minLength: 1, maxLength: 300 }, description: { type: "string", maxLength: 100_000 }, sourceBranch: { type: "string", minLength: 1, maxLength: 256 }, targetBranch: { type: "string", minLength: 1, maxLength: 256 } } } },
  }, async (request, reply) => {
    const { provider, repository, ...input } = request.body;
    const result = await context.services.providers.createRequest(provider, repository, input);
    audit(context.database, actor(request).id, `${provider}.request.create`, `${repository}#${result.id}`, "success");
    return reply.code(201).send(result);
  });
  app.post<{ Params: { id: string; requestId: string }; Body: { provider: GitProviderId; repository: string; strategy: MergeStrategy } }>("/v1/projects/:id/requests/:requestId/merge", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["id", "requestId"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, requestId: { type: "string", pattern: "^[1-9][0-9]{0,11}$" } } }, body: { type: "object", additionalProperties: false, required: ["provider", "repository", "strategy"], properties: { provider: { type: "string", enum: ["github", "gitlab"] }, repository: { type: "string", pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", maxLength: 256 }, strategy: { type: "string", enum: ["merge", "squash", "rebase"] } } } },
  }, async (request, reply) => {
    await context.services.providers.mergeRequest(request.body.provider, request.body.repository, request.params.requestId, request.body.strategy);
    audit(context.database, actor(request).id, `${request.body.provider}.request.merge`, `${request.body.repository}#${request.params.requestId}`, "success");
    return reply.send({ merged: true });
  });

  app.post<{ Body: { code: string; name: string } }>("/v1/pair", {
    schema: { body: { type: "object", additionalProperties: false, required: ["code", "name"], properties: {
      code: { type: "string", pattern: "^[0-9]{8}$" }, name: { type: "string", minLength: 1, maxLength: 80 },
    } } },
    preHandler: async (request, reply) => {
      if (!context.rateLimit(`pair:${request.ip}`, 10, 60_000)) return reply.code(429).send(error("rate_limited", "Too many pairing attempts."));
    },
  }, async (request, reply) => {
    const result = context.pair(request.body.code, request.body.name);
    if (!result) return reply.code(401).send(error("invalid_pairing_code", "Pairing code is invalid, expired, or no attempts remain."));
    audit(context.database, "pairing", "device.pair", result.deviceId, "success");
    return reply.code(201).send(result);
  });

  app.get("/v1/devices", { preHandler: authorized }, async () => ({ items: context.auth.list() }));
  app.delete<{ Params: { id: string } }>("/v1/devices/:id", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    if (!context.auth.revoke(request.params.id)) return reply.code(404).send(error("not_found", "Device not found or already revoked."));
    context.closeDeviceSockets(request.params.id);
    audit(context.database, actor(request).id, "device.revoke", request.params.id, "success");
    return reply.code(204).send();
  });

  app.get("/v1/profiles", { preHandler: authorized }, async () => ({ items: await context.services.profiles.list() }));
  app.post("/v1/profiles", {
    preHandler: authorized,
    schema: { body: { type: "object", additionalProperties: false, required: ["provider", "label"], properties: {
      provider: { type: "string", enum: ["claude", "codex"] }, label: { type: "string", minLength: 1, maxLength: 80 },
    } } },
  }, async (request, reply) => {
    const profile = await context.services.profiles.create(request.body as never);
    audit(context.database, actor(request).id, "profile.create", profile.id, "success");
    return reply.code(201).send(profile);
  });
  app.delete<{ Params: { id: string } }>("/v1/profiles/:id", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    const removed = await context.services.profiles.remove(request.params.id);
    if (!removed) return reply.code(404).send(error("not_found", "Profile not found."));
    audit(context.database, actor(request).id, "profile.delete", request.params.id, "success");
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/v1/profiles/:id/status", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    const status = await context.services.profiles.status(request.params.id);
    return status ? status : reply.code(404).send(error("not_found", "Profile not found."));
  });
  app.get<{ Params: { id: string } }>("/v1/profiles/:id/login-instructions", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => context.services.profiles.loginInstructions(request.params.id));

  app.get("/v1/projects", { preHandler: authorized }, async () => ({ items: await context.services.projects.list() }));
  app.post("/v1/projects", {
    preHandler: authorized,
    schema: { body: { oneOf: [
      { type: "object", additionalProperties: false, required: ["kind", "name", "path"], properties: {
        kind: { const: "register" }, name: { type: "string", minLength: 1 }, path: { type: "string", minLength: 1 }, defaultBranch: { type: "string" },
      } },
      { type: "object", additionalProperties: false, required: ["kind", "name", "url"], properties: {
        kind: { const: "clone" }, name: { type: "string", minLength: 1 }, url: { type: "string", minLength: 1 }, destinationName: { type: "string" }, defaultBranch: { type: "string" },
      } },
    ] } },
  }, async (request, reply) => {
    const kind = (request.body as { kind: string }).kind;
    if (kind === "clone") {
      const admission = await context.resources.admission("clone");
      if (!admission.allowed) return reply.code(503).send(error("resource_limit", admission.reason!));
    }
    const project = await context.services.projects.create(request.body as never);
    audit(context.database, actor(request).id, kind === "clone" ? "project.clone" : "project.register", project.id, "success");
    return reply.code(201).send(project);
  });
  app.post<{ Params: { id: string } }>("/v1/projects/:id/archive", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    const project = await context.services.projects.archive(request.params.id);
    audit(context.database, actor(request).id, "project.archive", request.params.id, project ? "success" : "not_found");
    return project ? project : reply.code(404).send(error("not_found", "Project not found."));
  });
  app.delete<{ Params: { id: string }; Body?: { deleteFiles?: boolean } }>("/v1/projects/:id", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, properties: {
      deleteFiles: { type: "boolean" },
    } } },
  }, async (request, reply) => {
    if (request.body?.deleteFiles) {
      const removed = await context.services.projects.remove(request.params.id, { deleteFiles: true });
      if (!removed) return reply.code(409).send(error("approval_denied", "Physical deletion was not approved."));
    } else {
      const removed = await context.services.projects.remove(request.params.id, { deleteFiles: false });
      if (!removed) return reply.code(409).send(error("approval_denied", "Project unregister was not approved."));
    }
    audit(context.database, actor(request).id, request.body?.deleteFiles ? "project.delete-files" : "project.unregister", request.params.id, "success");
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/v1/projects/:id/status", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => context.services.projects.status(request.params.id));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/v1/projects/:id/diff", { preHandler: authorized, schema: { params: idParamsSchema, querystring: { type: "object", additionalProperties: false, properties: { path: { type: "string", maxLength: 4096 } } } } }, async (request) => context.services.projects.diff(request.params.id, request.query.path));
  app.get<{ Params: { id: string }; Querystring: { limit?: number; before?: string } }>("/v1/projects/:id/log", { preHandler: authorized, schema: { params: idParamsSchema, querystring: pagedQuerySchema } }, async (request) => context.services.projects.log(request.params.id, request.query));
  app.get<{ Params: { id: string } }>("/v1/projects/:id/branches", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request) => ({ items: await context.services.projects.branches(request.params.id) }));

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/v1/projects/:id/files", {
    preHandler: authorized,
    schema: { params: idParamsSchema, querystring: { type: "object", additionalProperties: false, properties: { path: { type: "string", maxLength: 4096 } } } },
  }, async (request) => context.services.files.tree(request.params.id, request.query.path));
  app.get<{ Params: { id: string }; Querystring: { path: string } }>("/v1/projects/:id/file", {
    preHandler: authorized,
    schema: { params: idParamsSchema, querystring: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 4096 } } } },
  }, async (request) => context.services.files.read(request.params.id, request.query.path));
  app.put<{ Params: { id: string }; Body: { path: string; content: string; expectedSize?: number } }>("/v1/projects/:id/file", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["path", "content"], properties: { path: { type: "string", minLength: 1, maxLength: 16_384 }, content: { type: "string", maxLength: 16 * 1024 * 1024 }, expectedSize: { type: "integer", minimum: 0 } } } },
  }, async (request) => {
    const result = await context.services.files.write(request.params.id, request.body);
    audit(context.database, actor(request).id, "file.write", `${request.params.id}:${request.body.path}`, "success");
    return result;
  });
  app.post<{ Params: { id: string }; Body: { path: string; destination: string } }>("/v1/projects/:id/files/move", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["path", "destination"], properties: { path: { type: "string", minLength: 1, maxLength: 4096 }, destination: { type: "string", minLength: 1, maxLength: 4096 } } } },
  }, async (request) => {
    await context.services.files.move(request.params.id, request.body);
    audit(context.database, actor(request).id, "file.move", `${request.params.id}:${request.body.path}`, "success");
    return { moved: true };
  });
  app.delete<{ Params: { id: string }; Querystring: { path: string } }>("/v1/projects/:id/file", {
    preHandler: authorized,
    schema: { params: idParamsSchema, querystring: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 4096 } } } },
  }, async (request, reply) => {
    const removed = await context.services.files.delete(request.params.id, request.query.path, crypto.randomUUID());
    audit(context.database, actor(request).id, "file.delete", `${request.params.id}:${request.query.path}`, removed ? "success" : "denied");
    return removed ? reply.send({ deleted: true }) : reply.code(409).send(error("approval_denied", "File deletion was not approved."));
  });

  const actions: readonly GitAction[] = ["commit", "push", "force-push", "branch", "branch-delete", "switch", "merge", "rebase", "sync", "discard", "pr"];
  app.post<{ Params: { id: string; action: GitAction }; Body: { arguments: Record<string, string | number | boolean | null> } }>("/v1/projects/:id/git/:action", {
    preHandler: authorized,
    schema: { params: { type: "object", additionalProperties: false, required: ["id", "action"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, action: { type: "string", enum: actions } } }, body: { type: "object", additionalProperties: false, required: ["arguments"], properties: { arguments: { type: "object", maxProperties: 100 } } } },
  }, async (request, reply) => {
    const requestId = crypto.randomUUID();
    const task = await context.services.projects.git(request.params.id, { action: request.params.action, arguments: request.body.arguments }, requestId);
    audit(context.database, actor(request).id, `git.${request.params.action}`, request.params.id, "queued");
    return reply.code(202).send(task);
  });

  app.get<{ Querystring: { limit?: number; before?: string; projectId?: string } }>("/v1/conversations", { preHandler: authorized, schema: { querystring: { ...pagedQuerySchema, properties: { ...pagedQuerySchema.properties, projectId: { type: "string", maxLength: 128 } } } } }, async (request) => context.services.conversations.list(request.query));
  app.post("/v1/conversations", {
    preHandler: authorized,
    schema: { body: { type: "object", additionalProperties: false, required: ["projectId", "profileId"], properties: { projectId: { type: "string" }, profileId: { type: "string" }, title: { type: "string", maxLength: 200 } } } },
  }, async (request, reply) => reply.code(201).send(await context.services.conversations.create(request.body as never)));
  app.get<{ Params: { id: string }; Querystring: { limit?: number; before?: string } }>("/v1/conversations/:id/messages", { preHandler: authorized, schema: { params: idParamsSchema, querystring: pagedQuerySchema } }, async (request) => context.services.conversations.listMessages(request.params.id, request.query));
  app.post<{ Params: { id: string }; Body: { content: string } }>("/v1/conversations/:id/messages", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["content"], properties: { content: { type: "string", minLength: 1, maxLength: 100_000 } } } },
  }, async (request, reply) => {
    const admission = await context.resources.admission("task");
    if (!admission.allowed) return reply.code(503).send(error("resource_limit", admission.reason!));
    const result = await context.services.conversations.addMessage(request.params.id, request.body);
    return reply.code(202).send(result.task);
  });

  app.get<{ Querystring: { limit?: number; before?: string; projectId?: string } }>("/v1/tasks", { preHandler: authorized, schema: { querystring: { ...pagedQuerySchema, properties: { ...pagedQuerySchema.properties, projectId: { type: "string", maxLength: 128 } } } } }, async (request) => context.services.tasks.list(request.query));
  app.get<{ Params: { id: string } }>("/v1/tasks/:id", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    const task = await context.services.tasks.get(request.params.id);
    return task ? task : reply.code(404).send(error("not_found", "Task not found."));
  });
  app.post<{ Params: { id: string } }>("/v1/tasks/:id/cancel", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => {
    const cancelled = await context.services.tasks.cancel(request.params.id);
    return cancelled ? reply.code(202).send({ cancelled: true }) : reply.code(409).send(error("not_cancellable", "Task is not running."));
  });
  app.post<{ Params: { id: string } }>("/v1/tasks/:id/retry", { preHandler: authorized, schema: { params: idParamsSchema } }, async (request, reply) => reply.code(202).send(await context.services.tasks.retry(request.params.id)));

  app.get("/v1/approvals", { preHandler: authorized }, async () => ({ items: context.services.approvals.listPending() }));
  app.post<{ Params: { id: string }; Body: { decision: "approve" | "deny"; bindingHash: string } }>("/v1/approvals/:id", {
    preHandler: authorized,
    schema: { params: idParamsSchema, body: { type: "object", additionalProperties: false, required: ["decision", "bindingHash"], properties: { decision: { type: "string", enum: ["approve", "deny"] }, bindingHash: { type: "string", pattern: "^[a-f0-9]{64}$" } } } },
  }, async (request, reply) => {
    const operatorId = context.services.approvalOperatorForDevice(actor(request).id);
    if (!operatorId) return reply.code(403).send(error("unauthorized_operator", "This device is not authorized to decide approvals."));
    const result = await context.services.approvals.decide({
      approvalId: request.params.id, operatorId, bindingHash: request.body.bindingHash,
      approved: request.body.decision === "approve", ...(request.body.decision === "deny" ? { reason: "Denied from paired device." } : {}),
    });
    audit(context.database, actor(request).id, `approval.${request.body.decision}`, request.params.id, result.accepted ? "success" : result.reason);
    return result.accepted ? reply.send({ approval: result.approval }) : reply.code(409).send(error("approval_not_settled", result.reason));
  });
}

function error(code: string, message: string): { error: { code: string; message: string } } { return { error: { code, message } }; }

function audit(database: Database, actorId: string, action: string, target: string, result: string): void {
  database.connection.prepare("INSERT INTO audit(id, at, actor, action, target, result) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUID(), new Date().toISOString(), redactSecrets(actorId), redactSecrets(action), redactSecrets(target), redactSecrets(result));
}
