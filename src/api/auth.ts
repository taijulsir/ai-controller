import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Database } from "../store/Database";
import type { DeviceDto } from "./contracts";

interface DeviceRow { id: string; name: string; created_at: string; revoked_at: string | null; }
interface TokenRow { id: string; revoked_at: string | null; }

export class DeviceAuthenticator {
  constructor(private readonly database: Database) {}

  authenticate(request: FastifyRequest): DeviceDto | undefined {
    const header = request.headers.authorization;
    if (typeof header !== "string" || !/^Bearer [A-Za-z0-9_-]{40,64}$/.test(header)) return undefined;
    return this.authenticateToken(header.slice(7));
  }

  authenticateToken(token: string): DeviceDto | undefined {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return undefined;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const row = this.database.connection.prepare(
      "SELECT id, revoked_at FROM devices WHERE token_hash = ? LIMIT 1",
    ).get(tokenHash) as TokenRow | undefined;
    if (!row || row.revoked_at) return undefined;
    const device = this.database.connection.prepare(
      "SELECT id, name, created_at, revoked_at FROM devices WHERE id = ?",
    ).get(row.id) as DeviceRow | undefined;
    return device ? toDevice(device) : undefined;
  }

  list(): DeviceDto[] {
    const rows = this.database.connection.prepare(
      "SELECT id, name, created_at, revoked_at FROM devices ORDER BY created_at, id",
    ).all() as unknown as DeviceRow[];
    return rows.map(toDevice);
  }

  pair(code: string, name: string, pairing: PairingState): { deviceId: string; token: string } | undefined {
    if (!pairing.consumeAttempt(code)) return undefined;
    const deviceId = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    this.database.transaction(() => {
      this.database.connection.prepare(
        "INSERT INTO devices(id, name, token_hash, created_at) VALUES (?, ?, ?, ?)",
      ).run(deviceId, name.trim().slice(0, 80), tokenHash, new Date().toISOString());
    });
    pairing.invalidate();
    return { deviceId, token };
  }

  revoke(deviceId: string): boolean {
    return Number(this.database.connection.prepare(
      "UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    ).run(new Date().toISOString(), deviceId).changes) === 1;
  }
}

export class PairingState {
  readonly code: string;
  readonly expiresAt: number;
  private attempts = 0;
  private used = false;

  constructor(ttlMs = 10 * 60_000, code = String(randomInt(0, 100_000_000)).padStart(8, "0")) {
    this.code = code;
    this.expiresAt = Date.now() + ttlMs;
  }

  consumeAttempt(candidate: string): boolean {
    if (this.used || Date.now() >= this.expiresAt || this.attempts >= 5) return false;
    this.attempts++;
    return candidate === this.code;
  }

  invalidate(): void { this.used = true; }
  get remainingAttempts(): number { return Math.max(0, 5 - this.attempts); }
  get expired(): boolean { return this.used || Date.now() >= this.expiresAt || this.attempts >= 5; }
}

function toDevice(row: DeviceRow): DeviceDto {
  return {
    id: row.id, name: row.name, createdAt: row.created_at,
    ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
  };
}
