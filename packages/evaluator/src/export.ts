import type { StoredRun } from "@hek/core";
import { cellMetricsLine, metricsDetailLines } from "./metrics.ts";
import { latestPerCell, summarizeRuns, summaryLine } from "./summary.ts";

export function toJson(runs: StoredRun[]): string {
  return JSON.stringify(runs, null, 2);
}

export function toCsv(runs: StoredRun[]): string {
  const header = [
    "id",
    "suite",
    "task",
    "harness",
    "model",
    "modelFamily",
    "status",
    "durationMs",
    "filesChanged",
    "tokens",
    "costUsd",
    "turnCount",
    "toolCalls",
    "tokensIn",
    "tokensOut",
    "wallClockMs",
    "diffLines",
    "stallsRecovered",
    "unbackedClaims",
    "failureReason",
  ];
  const rows = runs.map((run) =>
    [
      run.id,
      run.suiteId,
      run.taskId,
      run.harness,
      run.model ?? "",
      run.modelFamily ?? "",
      run.status,
      String(run.durationMs),
      String(run.filesChanged),
      run.tokens?.total ?? "",
      csvMetric(run.metrics?.costUsd ?? run.costUsd),
      csvMetric(run.metrics?.turnCount),
      csvMetric(run.metrics?.toolCalls),
      csvMetric(run.metrics?.tokensIn),
      csvMetric(run.metrics?.tokensOut),
      csvMetric(run.metrics?.wallClockMs),
      csvMetric(run.metrics?.diffLines),
      csvMetric(run.metrics?.stallsRecovered),
      csvMetric(run.metrics?.unbackedClaims),
      csvEscape(run.failureReason ?? run.blockedReason ?? ""),
    ].join(","),
  );
  return [header.join(","), ...rows].join("\n");
}

export function toMarkdown(runs: StoredRun[]): string {
  const latest = latestPerCell(runs);
  const tasks = [...new Set(latest.map((run) => run.taskId))].sort();
  const harnesses = [...new Set(latest.map((run) => run.harness))].sort();
  const header = ["task", ...harnesses].join(" | ");
  const sep = ["---", ...harnesses.map(() => "---")].join(" | ");
  const body = tasks.map((task) => {
    const cells = harnesses.map((harness) => {
      const run = latest.find((item) => item.taskId === task && item.harness === harness);
      if (!run) return "N/A";
      const extras = cellMetricsLine(run.metrics);
      return extras
        ? `${statusLabel(run.status)} (${run.durationMs}ms; ${extras})`
        : `${statusLabel(run.status)} (${run.durationMs}ms)`;
    });
    return [task, ...cells].join(" | ");
  });
  const summary = ["## Summary", "", ...summarizeRuns(runs).map(summaryLine), ""];
  const details = runs
    .map((run) => {
      const reason = run.failureReason ?? run.blockedReason ?? "none";
      return [
        `## ${run.taskId} / ${run.harness}`,
        "",
        `- status: ${statusLabel(run.status)}`,
        `- model: ${run.model ?? "N/A"}`,
        `- latency: ${run.durationMs}ms`,
        `- tokens: ${run.tokens?.total ?? "N/A"}`,
        `- cost: ${run.costUsd ?? "N/A"}`,
        `- files changed: ${run.filesChanged}`,
        `- metrics: ${metricsDetailLines(run.metrics).join(" · ")}`,
        `- failure: ${reason}`,
        "",
        "```diff",
        run.diff || "(no diff)",
        "```",
        "",
      ].join("\n");
    })
    .join("\n");
  return [`# HEK comparison`, "", header, sep, ...body, "", ...summary, details].join("\n");
}

export function comparisonMatrix(runs: StoredRun[]): Array<Record<string, string>> {
  const latest = latestPerCell(runs);
  const tasks = [...new Set(latest.map((run) => run.taskId))].sort();
  const harnesses = [...new Set(latest.map((run) => run.harness))].sort();
  return tasks.map((task) => {
    const row: Record<string, string> = { task };
    for (const harness of harnesses) {
      const run = latest.find((item) => item.taskId === task && item.harness === harness);
      row[harness] = run ? `${run.status}:${run.durationMs}` : "N/A";
    }
    return row;
  });
}

function statusLabel(status: string): string {
  switch (status) {
    case "pass":
      return "PASS";
    case "fail":
      return "FAIL";
    case "blocked":
      return "BLOCKED";
    case "timeout":
      return "TIMEOUT";
    default:
      return status.toUpperCase();
  }
}

function csvEscape(value: string): string {
  if (!/[,"\n]/.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

function csvMetric(value: number | null | undefined): string {
  return value == null || Number.isNaN(value) ? "" : String(value);
}
