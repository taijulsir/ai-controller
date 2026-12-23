import { describe, expect, it } from "vitest";
import { validateCommitHash, validateGitRef } from "../validateRef";

describe("Git reference validation", () => {
  it("rejects option-like, whitespace and control-bearing refs", () => {
    for (const input of ["--exec=echo bad", "main name", "main\n--output=x"]) expect(() => validateGitRef(input)).toThrow();
  });
  it("accepts ordinary refs and only bounded hexadecimal commit hashes", () => {
    expect(validateGitRef("feature/login")).toBe("feature/login");
    expect(validateCommitHash("deadbeef")).toBe("deadbeef");
    expect(() => validateCommitHash("--output=x")).toThrow();
  });
});
