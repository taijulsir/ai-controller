export const WORKER_PROTOCOL_VERSION = 1 as const;

export interface WorkerCommandRequest {
  readonly version: typeof WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly operation: "command";
  readonly projectId: string;
  readonly projectPath: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
}

export interface WorkerCapabilitiesRequest {
  readonly version: typeof WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly operation: "capabilities";
}

export interface WorkerCapabilities {
  readonly version: typeof WORKER_PROTOCOL_VERSION;
  readonly worker: "linux-bwrap";
  readonly isolationProbe: "passed";
  readonly bubblewrap: true;
  readonly networkIsolation: true;
  readonly processRestrictions: true;
  readonly projectWritable: true;
  readonly gitReadOnly: true;
  readonly credentialsHidden: true;
  readonly providerExecution: "disabled";
}

export type WorkerFrame =
  | { readonly requestId: string; readonly type: "capabilities"; readonly capabilities: WorkerCapabilities }
  | { readonly requestId: string; readonly type: "stdout" | "stderr"; readonly text: string }
  | { readonly requestId: string; readonly type: "exit"; readonly code: number | null }
  | { readonly requestId: string; readonly type: "error"; readonly message: string };

export function parseWorkerFrame(line: string, expectedRequestId: string): WorkerFrame {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw new Error("Worker returned malformed protocol data."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Worker returned an invalid protocol frame.");
  const frame = value as Record<string, unknown>;
  if (frame.requestId !== expectedRequestId || typeof frame.type !== "string") throw new Error("Worker protocol request id or frame type is invalid.");
  if (frame.type === "stdout" || frame.type === "stderr") {
    if (typeof frame.text !== "string" || frame.text.length > 64 * 1024) throw new Error("Worker output frame exceeds its limit.");
    return frame as unknown as WorkerFrame;
  }
  if (frame.type === "exit") {
    if (frame.code !== null && (!Number.isInteger(frame.code) || (frame.code as number) < 0 || (frame.code as number) > 255)) throw new Error("Worker exit code is invalid.");
    return frame as unknown as WorkerFrame;
  }
  if (frame.type === "error") {
    if (typeof frame.message !== "string" || frame.message.length > 2048) throw new Error("Worker error frame is invalid.");
    return frame as unknown as WorkerFrame;
  }
  if (frame.type === "capabilities") return frame as unknown as WorkerFrame;
  throw new Error("Worker frame type is unsupported.");
}

export function isVerifiedWorkerCapabilities(value: unknown): value is WorkerCapabilities {
  if (!value || typeof value !== "object") return false;
  const caps = value as Partial<WorkerCapabilities>;
  return caps.version === WORKER_PROTOCOL_VERSION && caps.worker === "linux-bwrap" && caps.isolationProbe === "passed" &&
    caps.bubblewrap === true && caps.networkIsolation === true && caps.processRestrictions === true && caps.projectWritable === true && caps.gitReadOnly === true &&
    caps.credentialsHidden === true && caps.providerExecution === "disabled";
}
