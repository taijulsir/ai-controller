import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface EncryptedEnvironmentValue { projectId: string; name: string; nonce: string; tag: string; ciphertext: string; updatedAt: string; }
export interface EnvironmentStore { put(value: EncryptedEnvironmentValue): void; get(projectId: string, name: string): EncryptedEnvironmentValue | undefined; listNames(projectId: string): readonly string[]; delete(projectId: string, name: string): void; }
export interface EncryptionKeyProvider { getKey(): Buffer | undefined; }

/** AES-256-GCM vault. Key custody stays outside the project database. */
export class EnvironmentVault {
  constructor(private readonly store: EnvironmentStore, private readonly keys: EncryptionKeyProvider) {}
  set(projectId: string, name: string, value: string): void {
    validateName(name);
    const key = this.requireKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(`${projectId}\0${name}`, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    this.store.put({ projectId, name, nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64"), updatedAt: new Date().toISOString() });
  }
  get(projectId: string, name: string): string | undefined {
    validateName(name);
    const encrypted = this.store.get(projectId, name);
    if (!encrypted) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", this.requireKey(), Buffer.from(encrypted.nonce, "base64"));
    decipher.setAAD(Buffer.from(`${projectId}\0${name}`, "utf8"));
    decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext, "base64")), decipher.final()]).toString("utf8");
  }
  names(projectId: string): readonly string[] { return this.store.listNames(projectId); }
  delete(projectId: string, name: string): void { validateName(name); this.store.delete(projectId, name); }
  private requireKey(): Buffer { const key = this.keys.getKey(); if (!key || key.length !== 32) throw new Error("Environment secret storage is disabled: configure a separately protected 32-byte encryption key."); return key; }
}

function validateName(name: string): void { if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new Error("Environment variable name is invalid."); }
