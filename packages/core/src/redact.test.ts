import { describe, expect, it } from "vitest";
import { redact, redactDeep } from "./redact.ts";

describe("redact", () => {
  it("strips known API key shapes", () => {
    expect(redact("Authorization: Bearer sk-abc1234567890xyz")).toContain("[REDACTED]");
    expect(redact("cursor_abcdefghijklmnop")).toBe("[REDACTED]");
  });

  it("redacts extra values and walks known secret shapes", () => {
    expect(redact("hello super-secret-token", ["super-secret-token"])).toBe("hello [REDACTED]");
    const out = redactDeep({
      token: "sk-abc1234567890xyz",
      nested: ["keep", "Bearer sk-abc1234567890xyz"],
    });
    expect(JSON.stringify(out)).not.toContain("sk-abc1234567890xyz");
    expect(JSON.stringify(out)).toContain("[REDACTED]");
  });
});
