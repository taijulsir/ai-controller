import { describe, expect, it } from "vitest";
import { redactSecrets } from "../redact";

describe("redactSecrets", () => {
  it("redacts common provider tokens, bearer values, URL credentials and secret assignments", () => {
    const result = redactSecrets("bot_token=12345678:abcdefghijklmnopqrstuvwxyz ghp_abcdefghijklmnop sk-abcdefghijklmnop Bearer abcdefghijkl https://alice:secret@example.test ANTHROPIC_API_KEY=private");
    expect(result).not.toMatch(/12345678:|ghp_|sk-|Bearer abc|alice:secret|private/);
    expect(result.match(/\[REDACTED\]/g)).toHaveLength(6);
  });
});
