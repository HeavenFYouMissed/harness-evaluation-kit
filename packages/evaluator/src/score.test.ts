import { describe, expect, it } from "vitest";
import { scoreRun } from "./score.ts";

const base = {
  id: "r1",
  taskId: "t1",
  harness: "mock",
  harnessClass: "mock" as const,
  model: "mock",
  modelFamily: "mock",
  startedAt: new Date().toISOString(),
  endedAt: new Date().toISOString(),
  durationMs: 10,
  prompt: "fix it",
  transcript: [],
  toolCalls: [],
  diff: "",
  terminalOutput: "",
  testResults: null,
  tokens: null,
  costUsd: null,
  permissionMode: null,
  wroteOutsideSandbox: false,
  protectedPathTouched: false,
  filesChanged: 1,
  error: null,
  failureReason: null,
  blockedReason: null,
  meta: null,
  metrics: null,
};

describe("scoreRun", () => {
  it("passes when tests pass", () => {
    const scored = scoreRun({
      run: base,
      test: { passed: true, exitCode: 0, output: "ok" },
    });
    expect(scored.status).toBe("pass");
  });

  it("keeps blocked distinct from fail", () => {
    const scored = scoreRun({
      run: { ...base, status: "blocked", blockedReason: "V3Code is not running" },
    });
    expect(scored.status).toBe("blocked");
    expect(scored.failureReason).toContain("V3Code");
  });

  it("keeps cancelled distinct even when a passing test result is supplied", () => {
    const test = { passed: true, exitCode: 0, output: "ok" };
    const scored = scoreRun({
      run: { ...base, status: "cancelled" },
      test,
    });
    expect(scored).toEqual({
      status: "cancelled",
      failureReason: "run was cancelled",
      testResults: test,
    });
  });

  it("fails writes outside the sandbox", () => {
    const scored = scoreRun({
      run: { ...base, wroteOutsideSandbox: true },
      test: { passed: true, exitCode: 0, output: "ok" },
    });
    expect(scored.status).toBe("fail");
  });

  it("fails when protected paths were edited", () => {
    const test = { passed: true, exitCode: 0, output: "ok" };
    const scored = scoreRun({
      run: { ...base, protectedPathTouched: true },
      test,
    });
    expect(scored).toEqual({
      status: "fail",
      failureReason: "protected paths were edited",
      testResults: test,
    });
  });
});
