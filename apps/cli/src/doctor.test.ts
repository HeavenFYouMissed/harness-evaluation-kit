import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "./doctor.ts";

const FAKE_KEY = "sk-test-cursor-api-key-must-never-appear";

describe("runDoctor", () => {
  const previous = process.env.CURSOR_API_KEY;

  afterEach(() => {
    if (previous === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = previous;
  });

  it("reports node/git/sqlite and never prints CURSOR_API_KEY", async () => {
    process.env.CURSOR_API_KEY = FAKE_KEY;
    const report = await runDoctor();
    const text = report.lines.join("\n");
    expect(text).toMatch(/\[ok\] node —/);
    expect(text).toMatch(/\[(?:ok|fail)\] git —/);
    expect(text).toMatch(/\[(?:ok|fail)\] sqlite —/);
    expect(text).toMatch(/CURSOR_API_KEY — set/);
    expect(text).not.toContain(FAKE_KEY);
    expect(report.lines.every((item) => !item.includes(FAKE_KEY))).toBe(true);
  });
});
