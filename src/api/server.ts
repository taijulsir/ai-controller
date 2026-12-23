import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { Database } from "../store/Database";
import type { EventBus } from "../events/EventBus";
import { redactSecrets, redactValue } from "../security/redact";
import { ResourceMonitor, type ResourceSampler, type ResourceThresholds } from "../resources/ResourceMonitor";
import { DeviceAuthenticator, PairingState } from "./auth";
import { registerApiRoutes } from "./routes";
import type { ApiServices } from "./services";
import { registerWebSocket } from "./ws";

export interface ApiServerOptions {
  database: Database;
  events: EventBus;
  services: ApiServices;
  host?: string;
  port?: number;
  pairingCode?: string;
  pairingTtlMs?: number;
  resourceSampler?: ResourceSampler;
  resourcePath?: string;
  resourceThresholds?: Partial<ResourceThresholds>;
  replayLimit?: number;
  onPairingCode?: (code: string, expiresAt: Date) => void;
}

export interface ApiServer {
  readonly app: FastifyInstance;
  readonly pairingCode: string;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export async function createApiServer(options: ApiServerOptions): Promise<ApiServer> {
  const host = options.host ?? "127.0.0.1";
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) throw new Error("API server may bind only to a loopback address.");
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  const auth = new DeviceAuthenticator(options.database);
  const pairing = new PairingState(options.pairingTtlMs, options.pairingCode);
  const resources = new ResourceMonitor(options.resourceSampler, options.resourcePath, options.resourceThresholds);
  const rate = new RateLimiter();

  await app.register(websocket, { options: { maxPayload: 16_384, perMessageDeflate: false } });
  const closeDeviceSockets = registerWebSocket(app, {
    auth, events: options.events, resources, replayLimit: options.replayLimit,
    allowConnection: (ip) => rate.consume(`websocket:${ip}`, 20, 60_000),
  });

  app.setErrorHandler((cause, _request, reply) => {
    const candidate = cause as { validation?: unknown; statusCode?: number };
    if (candidate.validation) return reply.code(400).send({ error: { code: "invalid_request", message: "Request validation failed." } });
    const status = candidate.statusCode && candidate.statusCode >= 400 && candidate.statusCode < 500 ? candidate.statusCode : 500;
    const message = status === 500 ? "The request could not be completed." : redactSecrets(cause instanceof Error ? cause.message : String(cause));
    if (status === 500) app.log.error({ err: redactValue(cause) }, "api request failed");
    return reply.code(status).send({ error: { code: status === 500 ? "internal_error" : "request_failed", message } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "not_found", message: "Route not found." } }));

  await registerApiRoutes(app, {
    auth,
    database: options.database,
    services: options.services,
    resources,
    closeDeviceSockets,
    pairing,
    pair: (code, name) => auth.pair(code, name, pairing),
    rateLimit: (key, max, windowMs) => rate.consume(key, max, windowMs),
  });

  const expiresAt = new Date(pairing.expiresAt);
  (options.onPairingCode ?? ((code, expiry) => console.info(`ai-controller pairing code: ${code} (expires ${expiry.toISOString()})`)))(pairing.code, expiresAt);

  return {
    app,
    pairingCode: pairing.code,
    listen: () => app.listen({ host, port: options.port ?? 47831 }),
    close: () => app.close(),
  };
}

class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  consume(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (current.count >= max) return false;
    current.count++;
    if (this.buckets.size > 10_000) {
      for (const [bucketKey, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(bucketKey);
    }
    return true;
  }
}
