import fs from "node:fs";
import path from "node:path";
import type { StoredRun } from "@hek/core";
import { listRuns, persistRun, runDir } from "@hek/core";
import { extractMetrics, type MetricsInput, type RunMetrics } from "./metrics.ts";

export function metricsInputFromRun(run: {
  transcript?: StoredRun["transcript"] | null;
  toolCalls?: StoredRun["toolCalls"] | null;
  diff?: string | null;
  durationMs?: number | null;
  startedAt?: string | null;
  endedAt?: string | null;
  tokens?: StoredRun["tokens"] | null;
  costUsd?: number | null;
}): MetricsInput {
  return {
    transcript: run.transcript,
    toolCalls: run.toolCalls,
    diff: run.diff,
    durationMs: run.durationMs,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    tokens: run.tokens,
    costUsd: run.costUsd,
  };
}

export function loadMetricsInput(dir: string, fallback: StoredRun): MetricsInput {
  return {
    transcript: readJson(path.join(dir, "transcript.json"), fallback.transcript),
    toolCalls: fallback.toolCalls,
    diff: readText(path.join(dir, "diff.patch"), fallback.diff ?? ""),
    durationMs: fallback.durationMs,
    startedAt: fallback.startedAt,
    endedAt: fallback.endedAt,
    tokens: fallback.tokens,
    costUsd: fallback.costUsd,
  };
}

export function backfillRunMetrics(root: string): { updated: number; total: number } {
  const runs = listRuns(root);
  let updated = 0;
  for (const run of runs) {
    const dir = runDir(run.id, root);
    const metrics: RunMetrics = extractMetrics(loadMetricsInput(dir, run));
    persistRun({ ...run, metrics }, run.suiteId, root, { createdAt: run.createdAt });
    updated += 1;
  }
  return { updated, total: runs.length };
}

function readText(file: string, fallback: string): string {
  if (!fs.existsSync(file)) return fallback;
  return fs.readFileSync(file, "utf8");
}

function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
