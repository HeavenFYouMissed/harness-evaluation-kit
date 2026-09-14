import { describe, expect, it } from "vitest";
import { toCsv, toMarkdown } from "@hek/evaluator";
import type { StoredRun } from "@hek/core";

const run = (taskId: string, harness: string, status: StoredRun["status"]): StoredRun => ({
  id: `${taskId}-${harness}`,
  suiteId: "smoke",
  createdAt: "2026-09-13T00:00:00.000Z",
  taskId,
  harness,
  harnessClass: "mock",
  model: "mock",
  modelFamily: "mock",
  status,
  startedAt: "2026-09-13T00:00:00.000Z",
  endedAt: "2026-09-13T00:00:01.000Z",
  durationMs: 12,
  prompt: "fix",
  transcript: [],
  toolCalls: [],
  diff: "",
  terminalOutput: "",
  testResults: { passed: status === "pass", exitCode: status === "pass" ? 0 : 1, output: "" },
  tokens: { total: 0 },
  costUsd: 0,
  permissionMode: "none",
  wroteOutsideSandbox: false,
  protectedPathTouched: false,
  filesChanged: 1,
  error: null,
  failureReason: status === "pass" ? null : "tests failed",
  blockedReason: null,
  meta: null,
  metrics: null,
});

describe("exports", () => {
  it("builds a comparison table and csv", () => {
    const runs = [run("fix-off-by-one", "mock", "pass"), run("fix-off-by-one", "cursor-sdk", "blocked")];
    const md = toMarkdown(runs);
    expect(md).toContain("fix-off-by-one");
    expect(md).toContain("PASS");
    expect(md).toContain("BLOCKED");
    expect(md).toContain("no metrics");
    expect(toCsv(runs).split("\n")[0]).toContain("stallsRecovered");
    expect(toCsv(runs).split("\n")[0]).toContain("unbackedClaims");
    expect(toCsv(runs).split("\n")).toHaveLength(3);
  });
});
