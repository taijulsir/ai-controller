type LogLevel = "info" | "warn" | "error";

export function logEvent(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify(redactValue({ timestamp: new Date().toISOString(), level, event, ...fields }));
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function describeError(error: unknown): string {
  return redactSecrets(error);
}
import { redactValue, redactSecrets } from "../security/redact";
