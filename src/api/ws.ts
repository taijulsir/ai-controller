import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import type { EventBus } from "../events/EventBus";
import type { ResourceMonitor } from "../resources/ResourceMonitor";
import type { DeviceAuthenticator } from "./auth";
import { redactValue } from "../security/redact";

interface SocketContext { sockets: Set<WebSocket>; }

export function registerWebSocket(
  fastify: FastifyInstance,
  options: { auth: DeviceAuthenticator; events: EventBus; resources: ResourceMonitor; replayLimit?: number; allowConnection: (ip: string) => boolean },
): (deviceId: string) => void {
  const deviceSockets = new Map<string, SocketContext>();
  let resourceTimer: NodeJS.Timeout | undefined;

  const socketCount = (): number => [...deviceSockets.values()].reduce((count, context) => count + context.sockets.size, 0);
  const closeDevice = (deviceId: string): void => {
    const context = deviceSockets.get(deviceId);
    if (!context) return;
    for (const socket of context.sockets) socket.close(4001, "Device revoked");
    deviceSockets.delete(deviceId);
    stopSamplingIfIdle();
  };
  const stopSamplingIfIdle = (): void => {
    if (socketCount() === 0 && resourceTimer) {
      clearInterval(resourceTimer);
      resourceTimer = undefined;
    }
  };
  const startSampling = (): void => {
    if (resourceTimer) return;
    resourceTimer = setInterval(() => {
      if (socketCount() === 0) return stopSamplingIfIdle();
      void options.resources.sample().then((sample) => options.events.publish("resource.sample", sample)).catch((error) => {
        options.events.publish("error", { code: "resource_sample_failed", message: "Resource sampling failed." });
        fastify.log.warn({ err: redactValue(error) }, "resource sample failed");
      });
    }, 30_000);
    resourceTimer.unref();
  };

  fastify.get("/v1/ws", { websocket: true }, (socket, request) => {
    if (!options.allowConnection(request.ip)) {
      socket.close(4008, "Rate limited");
      return;
    }
    let authenticatedDeviceId: string | undefined;
    let lastSeq = 0;
    let replaying = false;
    const buffered: Array<{ seq: number; json: string }> = [];
    const authTimeout = setTimeout(() => socket.close(4003, "Authentication required"), 10_000);
    authTimeout.unref();

    const sendEvent = (event: { seq: number } & object): void => {
      if (socket.readyState !== 1) return;
      if (event.seq <= lastSeq) return;
      if (replaying) {
        buffered.push({ seq: event.seq, json: JSON.stringify(event) });
        return;
      }
      socket.send(JSON.stringify(event));
      lastSeq = event.seq;
    };

    socket.on("message", (raw) => {
      if (authenticatedDeviceId) {
        socket.close(4003, "Unexpected client message");
        return;
      }
      let message: unknown;
      try { message = JSON.parse(raw.toString()); } catch { socket.close(4003, "Invalid auth message"); return; }
      if (!isAuthMessage(message)) { socket.close(4003, "Invalid auth message"); return; }
      const device = options.auth.authenticateToken(message.token);
      if (!device) { socket.close(4001, "Unauthorized"); return; }
      authenticatedDeviceId = device.id;
      lastSeq = message.since ?? 0;
      replaying = true;
      clearTimeout(authTimeout);
      const context = deviceSockets.get(device.id) ?? { sockets: new Set<WebSocket>() };
      context.sockets.add(socket);
      deviceSockets.set(device.id, context);
      startSampling();

      const unsubscribe = options.events.subscribe(sendEvent);
      const replayLimit = options.replayLimit ?? 1000;
      let page: ReturnType<EventBus["replay"]>;
      do {
        page = options.events.replay(lastSeq, replayLimit);
        for (const event of page) {
          socket.send(JSON.stringify(event));
          lastSeq = event.seq;
        }
      } while (page.length === replayLimit);
      replaying = false;
      buffered.sort((a, b) => a.seq - b.seq);
      for (const item of buffered) {
        if (item.seq > lastSeq && socket.readyState === 1) {
          socket.send(item.json);
          lastSeq = item.seq;
        }
      }
      buffered.length = 0;
      socket.once("close", () => {
        clearTimeout(authTimeout);
        unsubscribe();
        if (!authenticatedDeviceId) return;
        const current = deviceSockets.get(authenticatedDeviceId);
        current?.sockets.delete(socket);
        if (current?.sockets.size === 0) deviceSockets.delete(authenticatedDeviceId);
        stopSamplingIfIdle();
      });
    });
    socket.on("error", () => {});
    request.log.debug("websocket awaiting auth message");
  });
  return closeDevice;
}

function isAuthMessage(value: unknown): value is { type: "auth"; token: string; since?: number } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === "auth" && typeof candidate.token === "string" &&
    (candidate.since === undefined || (Number.isSafeInteger(candidate.since) && Number(candidate.since) >= 0));
}
