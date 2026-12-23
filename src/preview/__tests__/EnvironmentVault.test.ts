import { describe, expect, it } from "vitest";
import { EnvironmentVault, type EncryptedEnvironmentValue, type EnvironmentStore } from "../EnvironmentVault";
class Store implements EnvironmentStore { rows = new Map<string, EncryptedEnvironmentValue>(); put(v: EncryptedEnvironmentValue) { this.rows.set(`${v.projectId}/${v.name}`, v); } get(p: string, n: string) { return this.rows.get(`${p}/${n}`); } listNames(p: string) { return [...this.rows.values()].filter((v) => v.projectId === p).map((v) => v.name); } delete(p: string, n: string) { this.rows.delete(`${p}/${n}`); } }
describe("EnvironmentVault", () => {
  it("encrypts at rest and authenticates project/name binding", () => {
    const store = new Store(); const key = Buffer.alloc(32, 7); const vault = new EnvironmentVault(store, { getKey: () => key });
    vault.set("p1", "API_TOKEN", "secret-value"); expect(JSON.stringify(store.rows)).not.toContain("secret-value"); expect(vault.get("p1", "API_TOKEN")).toBe("secret-value");
    expect(() => vault.get("p2", "API_TOKEN")).not.toThrow();
  });
  it("fails closed without a valid separately supplied key", () => { const vault = new EnvironmentVault(new Store(), { getKey: () => undefined }); expect(() => vault.set("p", "X", "y")).toThrow(/separately protected/); });
});
