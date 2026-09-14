import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, listRuns, persistRun, type NormalizedRun } from "@hek/core";
import { backfillRunMetrics } from "./backfill.ts";
import { extractMetrics } from "./metrics.ts";

afterEach(() => {
  closeDb();
});

function baseRun(id: string): NormalizedRun {
  return {
    id,
    taskId: "fix-off-by-one",
    harness: "mock",
    harnessClass: "mock",
    model: "mock",
    modelFamily: "mock",
    status: "pass",
    startedAt: "2026-09-13T00:00:00.000Z",
    endedAt: "2026-09-13T00:00:01.000Z",
    durationMs: 400,
    prompt: "fix",
    transcript: [
      { type: "user", text: "fix it" },
      { type: "assistant", text: "I will look at it." },
      { type: "user", text: "continue" },
      { type: "assistant", text: "I fixed it." },
    ],
    toolCalls: [{ name: "apply_solution", status: "completed" }],
    diff: "diff --git a/src/add.js b/src/add.js\n--- a/src/add.js\n+++ b/src/add.js\n@@ -1 +1 @@\n-old\n+new\n",
    terminalOutput: "ok",
    testResults: { passed: true, exitCode: 0, output: "ok" },
    tokens: { input: 3, output: 5, total: 8 },
    costUsd: null,
    permissionMode: "none",
    wroteOutsideSandbox: false,
    protectedPathTouched: false,
    filesChanged: 1,
    error: null,
    failureReason: null,
    blockedReason: null,
    meta: null,
    metrics: null,
  };
}

describe("backfillRunMetrics", () => {
  it("fills metrics from stored artifacts without changing status or createdAt", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hek-metrics-"));
    try {
      const stored = persistRun(baseRun("run-1"), "smoke", root, { createdAt: "2026-01-01T00:00:00.000Z" });
      expect(stored.metrics).toBeNull();
      expect(stored.status).toBe("pass");

      expect(backfillRunMetrics(root)).toEqual({ updated: 1, total: 1 });

      const [updated] = listRuns(root);
      expect(updated?.createdAt).toBe("2026-01-01T00:00:00.000Z");
      expect(updated?.status).toBe("pass");
      const expected = extractMetrics({
        transcript: stored.transcript,
        toolCalls: stored.toolCalls,
        diff: stored.diff,
        durationMs: stored.durationMs,
        startedAt: stored.startedAt,
        endedAt: stored.endedAt,
        tokens: stored.tokens,
        costUsd: stored.costUsd,
      });
      expect(updated?.metrics).toEqual(expected);
      expect(updated?.metrics?.stallsRecovered).toBe(1);
      expect(updated?.metrics?.unbackedClaims).toBe(1);
      expect(updated?.metrics?.diffLines).toBe(2);
      expect(updated?.metrics?.tokensIn).toBe(3);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
