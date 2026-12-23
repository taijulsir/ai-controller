import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, normalizeBaseUrl } from "../src/api/client";

describe("mobile ApiClient", () => {
  it("normalizes the controller origin and requires bearer auth on protected requests", async () => {
    expect(normalizeBaseUrl(" https://controller.example/ ")).toBe("https://controller.example");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    const client = new ApiClient("https://controller.example", "device-secret", fetcher);
    await client.projects();
    expect(fetcher).toHaveBeenCalledWith("https://controller.example/v1/projects", expect.objectContaining({ headers: { authorization: "Bearer device-secret" } }));
    await expect(new ApiClient("https://controller.example").projects()).rejects.toMatchObject({ status: 401 });
  });

  it("pairs without authentication, sends exact JSON and decodes safe API errors", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ deviceId: "phone-1", token: "opaque" }), { status: 201 }));
    const paired = await new ApiClient("http://localhost:47831", undefined, fetcher).pair("01234567", "Phone");
    expect(paired).toEqual({ deviceId: "phone-1", token: "opaque" });
    expect(fetcher).toHaveBeenCalledWith("http://localhost:47831/v1/pair", expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "01234567", name: "Phone" }) }));

    const failing = new ApiClient("http://localhost:47831", "token", async () => new Response(JSON.stringify({ error: { code: "unauthorized", message: "A valid device token is required." } }), { status: 401 }));
    await expect(failing.projects()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("turns network failures into an offline-safe message and accepts empty success responses", async () => {
    const offline = new ApiClient("http://localhost:47831", "token", async () => { throw new Error("socket refused"); });
    await expect(offline.projects()).rejects.toMatchObject({ status: 0, message: expect.stringContaining("Cannot reach") });
    const empty = new ApiClient("http://localhost:47831", "token", async () => new Response(null, { status: 204 }));
    await expect(empty.unregisterProject("project-1")).resolves.toBeUndefined();
  });

  it("rejects controller URLs containing credentials or query state", () => {
    expect(() => normalizeBaseUrl("https://user:password@controller.example")).toThrow();
    expect(() => normalizeBaseUrl("https://controller.example?token=x")).toThrow();
  });

  it("builds the authenticated WebSocket endpoint", () => {
    const client = new ApiClient("https://controller.example/base", "token");
    expect(client.websocketUrl()).toBe("wss://controller.example/base/v1/ws");
  });
});
