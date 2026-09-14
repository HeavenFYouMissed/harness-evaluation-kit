import { describe, expect, it } from "vitest";
import type { StoredRun } from "@hek/core";
import { latestPerCell, summarizeRuns, summaryLine } from "./summary.ts";

function run(partial: Partial<StoredRun> & Pick<StoredRun, "id" | "taskId" | "harness" | "status" | "createdAt">): StoredRun {
  return {
    suiteId: "smoke",
    harnessClass: partial.harness === "mock" ? "mock" : "ide-lsp",
    model: partial.harness === "mock" ? "mock-model" : "live-model",
    modelFamily: "test",
    startedAt: partial.createdAt,
    endedAt: partial.createdAt,
    durationMs: 100,
    prompt: "fix",
    transcript: [],
    toolCalls: [],
    diff: "",
    terminalOutput: "",
    testResults: null,
    tokens: { total: 10 },
    costUsd: 0,
    permissionMode: "default",
    wroteOutsideSandbox: false,
    protectedPathTouched: false,
    filesChanged: 1,
    error: null,
    failureReason: partial.status === "fail" ? "tests failed" : null,
    blockedReason: partial.status === "blocked" ? "harness offline" : null,
    meta: null,
    metrics: null,
    ...partial,
  };
}

describe("latestPerCell", () => {
  it("picks max createdAt even when older runs are listed first", () => {
    const older = run({
      id: "mock-t1-old",
      taskId: "t1",
      harness: "mock",
      status: "fail",
      createdAt: "2026-01-01T00:00:00.000Z",
      durationMs: 999,
    });
    const newer = run({
      id: "mock-t1-new",
      taskId: "t1",
      harness: "mock",
      status: "pass",
      createdAt: "2026-06-01T00:00:00.000Z",
      durationMs: 200,
    });
    const selected = latestPerCell([older, newer]);
    expect(selected).toHaveLength(1);
    expect(selected[0]!.id).toBe("mock-t1-new");
    expect(latestPerCell([newer, older])[0]!.id).toBe("mock-t1-new");
  });
});

describe("summarizeRuns", () => {
  const fixtures: StoredRun[] = [
    run({
      id: "mock-t1-old",
      taskId: "t1",
      harness: "mock",
      status: "fail",
      createdAt: "2026-01-01T00:00:00.000Z",
      durationMs: 100,
      tokens: { total: 10 },
    }),
    run({
      id: "mock-t1-new",
      taskId: "t1",
      harness: "mock",
      status: "pass",
      createdAt: "2026-06-01T00:00:00.000Z",
      durationMs: 200,
      tokens: { total: 20 },
    }),
    run({
      id: "mock-t2-new",
      taskId: "t2",
      harness: "mock",
      status: "pass",
      createdAt: "2026-03-01T00:00:00.000Z",
      durationMs: 400,
      tokens: { total: 30 },
    }),
    run({
      id: "mock-t2-old",
      taskId: "t2",
      harness: "mock",
      status: "fail",
      createdAt: "2026-02-01T00:00:00.000Z",
      durationMs: 999,
      tokens: { total: 999 },
    }),
    run({
      id: "v3-t1-old",
      taskId: "t1",
      harness: "v3code-mcp",
      status: "blocked",
      createdAt: "2026-01-01T00:00:00.000Z",
      tokens: null,
    }),
    run({
      id: "v3-t1-new",
      taskId: "t1",
      harness: "v3code-mcp",
      status: "blocked",
      createdAt: "2026-07-01T00:00:00.000Z",
      tokens: null,
    }),
    run({
      id: "v3-t2",
      taskId: "t2",
      harness: "v3code-mcp",
      status: "blocked",
      createdAt: "2026-08-01T00:00:00.000Z",
      tokens: null,
    }),
  ];

  it("uses the latest run per task/harness for passRate and blocked counts", () => {
    const shuffled = [...fixtures].reverse();
    const [mock, v3] = summarizeRuns(shuffled);

    expect(mock).toMatchObject({
      harness: "mock",
      harnessClass: "mock",
      models: ["mock-model"],
      tasks: 2,
      pass: 2,
      fail: 0,
      blocked: 0,
      other: 0,
      scored: 2,
      passRate: 1,
      avgDurationMs: 300,
      totalTokens: 50,
    });
    expect(v3).toMatchObject({
      harness: "v3code-mcp",
      harnessClass: "ide-lsp",
      models: ["live-model"],
      tasks: 2,
      pass: 0,
      fail: 0,
      blocked: 2,
      other: 0,
      scored: 0,
      passRate: null,
      avgDurationMs: null,
      totalTokens: null,
    });
  });

  it("formats summaryLine with pass rate, average, and blocked count", () => {
    const [mock, v3] = summarizeRuns(fixtures);
    expect(summaryLine(mock!)).toBe("mock 2/2 pass (100%) · avg 300ms");
    expect(summaryLine(v3!)).toBe("v3code-mcp 0/0 pass · 2 blocked");
  });
});
