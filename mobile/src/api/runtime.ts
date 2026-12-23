import type { ApiClient } from "./client";

export interface RuntimeSnapshot { health: { available: boolean; version?: string; reason?: string }; containers: readonly { id: string; name: string; image: string; state: string; status: string; project?: string; storageBytes?: number }[]; composeProjects: readonly string[]; usage: readonly { id: string; cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; storageBytes?: number }[]; history: readonly { id: string; projectId: string; action: string; status: string; at: string; detail?: string }[]; }
export interface PreviewStatus { projectId: string; status: "stopped" | "running" | "unavailable"; port?: number; message: string; }
export interface EnvName { name: string; updatedAt?: string; }
export interface CleanupCandidate { id: string; kind: "container" | "image" | "network" | "volume"; }

async function request<T>(client: ApiClient, token: string, path: string, method = "GET", body?: unknown): Promise<T> {
  // Keep this small extension beside the typed B6 client until the coordinator adds B8/B9 contracts.
  const response = await fetch(`${client.baseUrl}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const payload = await response.json().catch(() => undefined) as { error?: { message?: string } } | T | undefined;
  if (!response.ok) throw new Error((payload as { error?: { message?: string } })?.error?.message ?? `Request failed (${response.status}).`);
  return payload as T;
}
export const extendedApi = {
  runtime: (client: ApiClient, token: string) => request<RuntimeSnapshot>(client, token, "/v1/runtime"),
  runtimeAction: (client: ApiClient, token: string, projectId: string, action: "start" | "stop" | "restart" | "logs") => request<{ output?: string; record?: unknown }>(client, token, `/v1/projects/${encodeURIComponent(projectId)}/runtime/${action}`, "POST", action === "logs" ? { tail: 200 } : {}),
  setRuntimeDefinition: (client: ApiClient, token: string, projectId: string, composeFiles: readonly string[], service?: string, cpuLimit?: number, memoryLimitBytes?: number) => request<{ saved: boolean }>(client, token, `/v1/projects/${encodeURIComponent(projectId)}/runtime/definition`, "PUT", { composeFiles, ...(service ? { service } : {}), ...(cpuLimit === undefined ? {} : { cpuLimit }), ...(memoryLimitBytes === undefined ? {} : { memoryLimitBytes }) }),
  cleanupCandidates: (client: ApiClient, token: string) => request<{ items: readonly CleanupCandidate[] }>(client, token, "/v1/runtime/cleanup/candidates", "POST", {}),
  cleanup: (client: ApiClient, token: string, candidates: readonly CleanupCandidate[]) => request<{ items: readonly unknown[] }>(client, token, "/v1/runtime/cleanup/execute", "POST", { candidates }),
  preview: (client: ApiClient, token: string, id: string) => request<PreviewStatus>(client, token, `/v1/projects/${encodeURIComponent(id)}/preview`),
  previewAction: (client: ApiClient, token: string, id: string, action: "start" | "stop") => request<PreviewStatus>(client, token, `/v1/projects/${encodeURIComponent(id)}/preview/${action}`, "POST", {}),
  environment: (client: ApiClient, token: string, id: string) => request<{ items: readonly EnvName[] }>(client, token, `/v1/projects/${encodeURIComponent(id)}/environment`),
  setEnvironment: (client: ApiClient, token: string, id: string, name: string, value: string) => request<{ saved: boolean }>(client, token, `/v1/projects/${encodeURIComponent(id)}/environment`, "PUT", { name, value }),
  deleteEnvironment: (client: ApiClient, token: string, id: string, name: string) => request<{ deleted: boolean }>(client, token, `/v1/projects/${encodeURIComponent(id)}/environment/${encodeURIComponent(name)}`, "DELETE"),
};
