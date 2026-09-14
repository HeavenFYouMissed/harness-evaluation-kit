import type { StoredRun } from "@hek/core";

export interface HarnessSummary {
  harness: string;
  harnessClass: string;
  models: string[];
  tasks: number;
  pass: number;
  fail: number;
  blocked: number;
  other: number;
  scored: number;
  passRate: number | null;
  avgDurationMs: number | null;
  totalTokens: number | null;
}

export function latestPerCell(runs: StoredRun[]): StoredRun[] {
  const latest = new Map<string, StoredRun>();
  for (const run of runs) {
    const key = `${run.taskId}\0${run.harness}`;
    const existing = latest.get(key);
    if (!existing || existing.createdAt < run.createdAt) {
      latest.set(key, run);
    }
  }
  return [...latest.values()];
}

export function summarizeRuns(runs: StoredRun[]): HarnessSummary[] {
  const byHarness = new Map<string, StoredRun[]>();
  for (const run of latestPerCell(runs)) {
    const list = byHarness.get(run.harness) ?? [];
    list.push(run);
    byHarness.set(run.harness, list);
  }

  return [...byHarness.keys()].sort().map((harness) => {
    const items = byHarness.get(harness)!;
    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    let pass = 0;
    let fail = 0;
    let blocked = 0;
    let other = 0;
    let durationSum = 0;
    let tokenSum = 0;
    let tokenSeen = false;
    const models = new Set<string>();

    for (const run of items) {
      if (run.model) models.add(run.model);
      if (run.status === "pass") {
        pass += 1;
        durationSum += run.durationMs;
      } else if (run.status === "fail") {
        fail += 1;
        durationSum += run.durationMs;
      } else if (run.status === "blocked") {
        blocked += 1;
      } else {
        other += 1;
      }
      if (run.tokens?.total != null) {
        tokenSum += run.tokens.total;
        tokenSeen = true;
      }
    }

    const scored = pass + fail;
    return {
      harness,
      harnessClass: items[0]!.harnessClass,
      models: [...models].sort(),
      tasks: items.length,
      pass,
      fail,
      blocked,
      other,
      scored,
      passRate: scored === 0 ? null : pass / scored,
      avgDurationMs: scored === 0 ? null : durationSum / scored,
      totalTokens: tokenSeen ? tokenSum : null,
    };
  });
}

export function summaryLine(summary: HarnessSummary): string {
  let line = `${summary.harness} ${summary.pass}/${summary.scored} pass`;
  if (summary.passRate != null) {
    line += ` (${Math.round(summary.passRate * 100)}%)`;
  }
  if (summary.avgDurationMs != null) {
    line += ` · avg ${Math.round(summary.avgDurationMs)}ms`;
  }
  if (summary.blocked > 0) {
    line += ` · ${summary.blocked} blocked`;
  }
  return line;
}
