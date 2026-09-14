import { useEffect, useRef, useState } from "react";

interface Run {
  id: string;
  taskId: string;
  harness: string;
  model: string | null;
  status: string;
  durationMs: number;
  tokens: { total?: number } | null;
  costUsd: number | null;
  permissionMode: string | null;
  failureReason: string | null;
  blockedReason: string | null;
  transcript: Array<{ type?: string; text?: string }>;
  diff: string;
  meta: Record<string, unknown> | null;
  metrics: {
    turnCount: number | null;
    toolCalls: number | null;
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
    wallClockMs: number | null;
    diffLines: number | null;
    stallsRecovered: number | null;
    unbackedClaims: number | null;
  } | null;
}

interface HarnessSummary {
  harness: string;
  pass: number;
  scored: number;
  passRate: number | null;
}

const LABELS: Record<string, string> = {
  pass: "PASS",
  fail: "FAIL",
  blocked: "BLOCKED",
  timeout: "TIMEOUT",
  error: "ERROR",
  partial: "PARTIAL",
  cancelled: "CANCELLED",
};

function dash(value: number | null | undefined): string {
  return value == null ? "—" : String(value);
}

function cellMetrics(run: Run): string {
  const metrics = run.metrics;
  if (!metrics) return "";
  return `turns ${dash(metrics.turnCount)} · tools ${dash(metrics.toolCalls)} · Δ ${dash(metrics.diffLines)} · stalls ${dash(metrics.stallsRecovered)} · unbacked ${dash(metrics.unbackedClaims)}`;
}

function formatMeta(run: Run): string {
  const parts = [
    `model ${run.model ?? "N/A"}`,
    `tokens ${run.tokens?.total ?? "N/A"}`,
    `cost ${run.costUsd ?? "N/A"}`,
    `permission ${run.permissionMode ?? "N/A"}`,
  ];
  if (run.meta && Object.keys(run.meta).length > 0) {
    const encoded = Object.entries(run.meta)
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(" ");
    parts.push(`meta ${encoded}`);
  }
  parts.push(run.failureReason ?? run.blockedReason ?? "ok");
  return parts.join(" · ");
}

function passAt1(summary: HarnessSummary | undefined): string {
  if (!summary) return "N/A";
  const pct = summary.passRate == null ? "n/a" : `${Math.round(summary.passRate * 100)}%`;
  return `${summary.pass}/${summary.scored} (${pct})`;
}

export function App() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [summaries, setSummaries] = useState<HarnessSummary[]>([]);
  const [selected, setSelected] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/runs")
      .then((response) => {
        if (!response.ok) throw new Error("API unavailable. Start `pnpm hek -- ui`.");
        return response.json() as Promise<Run[]>;
      })
      .then(setRuns)
      .catch((err: Error) => setError(err.message));
    fetch("/api/summary")
      .then((response) => (response.ok ? (response.json() as Promise<HarnessSummary[]>) : []))
      .then(setSummaries)
      .catch(() => setSummaries([]));
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selected) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [selected]);

  const tasks = [...new Set(runs.map((run) => run.taskId))].sort();
  const harnesses = [...new Set(runs.map((run) => run.harness))].sort();

  return (
    <>
      <header>
        <h1>Harness Evaluation Kit</h1>
        <p>Same tasks. Different harnesses. Pass/fail is the score.</p>
      </header>
      <main>
        {error ? <p role="alert">{error}</p> : null}
        <table aria-label="Harness comparison">
          <thead>
            <tr>
              <th scope="col">Task</th>
              {harnesses.map((harness) => (
                <th key={harness} scope="col">
                  {harness}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tasks.length === 0 ? (
              <tr>
                <td colSpan={Math.max(1, harnesses.length + 1)}>
                  No runs yet. Execute <code>pnpm hek -- run --suite smoke --adapters mock</code>
                </td>
              </tr>
            ) : (
              tasks.map((task) => (
                <tr key={task}>
                  <th scope="row">{task}</th>
                  {harnesses.map((harness) => {
                    const run = runs.find((item) => item.taskId === task && item.harness === harness);
                    if (!run) return <td key={harness}>N/A</td>;
                    return (
                      <td key={harness}>
                        <button
                          className={run.status}
                          aria-label={`${task} ${harness} ${LABELS[run.status] ?? run.status} ${cellMetrics(run)}`}
                          onClick={() => setSelected(run)}
                        >
                          <span aria-hidden="true">{run.status === "pass" ? "OK" : run.status === "fail" ? "X" : "!"}</span>{" "}
                          {LABELS[run.status] ?? run.status} · {run.durationMs}ms
                          {cellMetrics(run) ? <span className="metrics">{cellMetrics(run)}</span> : null}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
          {harnesses.length > 0 ? (
            <tfoot>
              <tr>
                <th scope="row">pass@1</th>
                {harnesses.map((harness) => (
                  <td key={harness}>{passAt1(summaries.find((item) => item.harness === harness))}</td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
        <dialog ref={dialogRef} aria-labelledby="detail-title" onClose={() => setSelected(null)}>
          <form method="dialog">
            <button type="submit" autoFocus>
              Close
            </button>
          </form>
          {selected ? (
            <>
              <h2 id="detail-title">
                {selected.taskId} / {selected.harness}
              </h2>
              <p>{formatMeta(selected)}</p>
              <h3>Metrics</h3>
              <p>
                {selected.metrics
                  ? [
                      `turns ${dash(selected.metrics.turnCount)}`,
                      `tools ${dash(selected.metrics.toolCalls)}`,
                      `tokens in ${dash(selected.metrics.tokensIn)}`,
                      `tokens out ${dash(selected.metrics.tokensOut)}`,
                      `cost ${dash(selected.metrics.costUsd)}`,
                      `wall clock ${dash(selected.metrics.wallClockMs)}ms`,
                      `diff lines ${dash(selected.metrics.diffLines)}`,
                      `stalls recovered ${dash(selected.metrics.stallsRecovered)}`,
                      `unbacked claims ${dash(selected.metrics.unbackedClaims)}`,
                    ].join(" · ")
                  : "— (run pnpm hek -- metrics --backfill)"}
              </p>
              <h3>Transcript</h3>
              <pre>
                {selected.transcript.map((event) => `${event.type ?? ""}: ${event.text ?? ""}`).join("\n") || "(empty)"}
              </pre>
              <h3>Diff</h3>
              <pre>{selected.diff || "(no diff)"}</pre>
            </>
          ) : null}
        </dialog>
      </main>
    </>
  );
}
