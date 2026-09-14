import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { getRun, listRuns } from "@hek/core";
import { comparisonMatrix, summarizeRuns } from "@hek/evaluator";

const ASSET_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function webDistDir(root: string): string {
  return path.resolve(root, "apps/web/dist");
}

function isHashedAsset(filename: string): boolean {
  return /^.+-[A-Za-z0-9]{3,}\.[^.]+$/.test(filename);
}

function resolveAssetFile(webDist: string, urlPath: string): string | null {
  const prefix = "/assets/";
  if (!urlPath.startsWith(prefix)) return null;
  let relative: string;
  try {
    relative = decodeURIComponent(urlPath.slice(prefix.length));
  } catch {
    return null;
  }
  if (!relative) return null;
  const parts = relative.split(/[/\\]/);
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  if (parts.some((part) => part.includes("\0"))) return null;

  const distDir = path.resolve(webDist);
  const assetsDir = path.resolve(distDir, "assets");
  const file = path.resolve(assetsDir, ...parts);
  const within = (dir: string, target: string) => {
    const rel = path.relative(dir, target);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  if (!within(distDir, file) || !within(assetsDir, file)) return null;
  return file;
}

export function createApp(root: string): Hono {
  const app = new Hono();
  const webDist = webDistDir(root);

  app.use("*", async (c, next) => {
    await next();
    c.header("Access-Control-Allow-Origin", "*");
  });

  app.get("/api/runs", (c) => c.json(listRuns(root)));
  app.get("/api/runs/:id", (c) => {
    const run = getRun(c.req.param("id"), root);
    if (!run) return c.json({ error: "not found" }, 404);
    return c.json(run);
  });
  app.get("/api/compare", (c) => c.json(comparisonMatrix(listRuns(root))));
  app.get("/api/summary", (c) => c.json(summarizeRuns(listRuns(root))));
  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/", (c) => {
    const index = path.join(webDist, "index.html");
    if (fs.existsSync(index)) {
      return c.html(fs.readFileSync(index, "utf8"));
    }
    return c.html(htmlDashboard());
  });

  app.get("/assets/*", (c) => {
    const file = resolveAssetFile(webDist, c.req.path);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return c.notFound();
    }
    const ext = path.extname(file).toLowerCase();
    c.header("Content-Type", ASSET_TYPES[ext] ?? "application/octet-stream");
    if (isHashedAsset(path.basename(file))) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    }
    return c.body(new Uint8Array(fs.readFileSync(file)));
  });

  return app;
}

export function startUi(opts: { root: string; host: string; port: number }): void {
  const app = createApp(opts.root);
  console.log(`HEK UI http://${opts.host}:${opts.port}`);
  serve({ fetch: app.fetch, hostname: opts.host, port: opts.port });
}

export function htmlDashboard(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HEK comparison</title>
  <style>
    :root { color-scheme: dark; --bg:#111; --fg:#f4f4f5; --muted:#a1a1aa; --line:#27272a; --pass:#86efac; --fail:#fda4af; --block:#fde68a; --focus:#93c5fd; }
    * { box-sizing: border-box; }
    body { margin:0; font:14px/1.45 ui-sans-serif, system-ui; background:var(--bg); color:var(--fg); }
    header { padding:16px 20px; border-bottom:1px solid var(--line); }
    h1 { font-size:16px; margin:0 0 4px; }
    p { margin:0; color:var(--muted); }
    main { padding:20px; }
    table { width:100%; border-collapse:collapse; }
    th, td { border:1px solid var(--line); padding:8px 10px; text-align:left; vertical-align:top; }
    th { font-weight:600; }
    a, button { color:inherit; }
    button, a.cell { display:inline-flex; gap:6px; align-items:center; background:none; border:0; padding:0; font:inherit; cursor:pointer; }
    td button.cell { display:flex; flex-direction:column; align-items:flex-start; gap:2px; }
    .metrics { color:var(--muted); font-size:12px; }
    button:focus, a:focus { outline:2px solid var(--focus); outline-offset:2px; }
    .pass { color:var(--pass); }
    .fail { color:var(--fail); }
    .blocked, .timeout, .error, .partial { color:var(--block); }
    pre { font:12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; white-space:pre-wrap; background:#09090b; padding:12px; border:1px solid var(--line); }
    dialog { width:min(960px, 96vw); background:#18181b; color:var(--fg); border:1px solid var(--line); }
  </style>
</head>
<body>
  <header>
    <h1>Harness Evaluation Kit</h1>
    <p>Same tasks. Different harnesses. Pass/fail is the score.</p>
  </header>
  <main>
    <table aria-label="Harness comparison">
      <thead id="head"></thead>
      <tbody id="body"></tbody>
      <tfoot id="foot"></tfoot>
    </table>
  </main>
  <dialog id="detail" aria-labelledby="detail-title">
    <form method="dialog"><button autofocus>Close</button></form>
    <h2 id="detail-title"></h2>
    <p id="detail-meta"></p>
    <h3>Metrics</h3>
    <p id="detail-metrics"></p>
    <h3>Transcript</h3>
    <pre id="detail-transcript"></pre>
    <h3>Diff</h3>
    <pre id="detail-diff"></pre>
  </dialog>
  <script>
    const statusText = { pass:"PASS", fail:"FAIL", blocked:"BLOCKED", timeout:"TIMEOUT", error:"ERROR", partial:"PARTIAL", cancelled:"CANCELLED" };
    function dash(value) {
      return value == null ? "—" : String(value);
    }
    function cellMetrics(run) {
      const m = run.metrics;
      if (!m) return "";
      return "turns "+dash(m.turnCount)+" · tools "+dash(m.toolCalls)+" · Δ "+dash(m.diffLines)+" · stalls "+dash(m.stallsRecovered)+" · unbacked "+dash(m.unbackedClaims);
    }
    function icon(status) {
      return status === "pass" ? "OK" : status === "fail" ? "X" : "!";
    }
    function rate(summary) {
      if (!summary || summary.passRate == null) return "n/a";
      return Math.round(summary.passRate * 100) + "%";
    }
    async function load() {
      const [runs, summaries] = await Promise.all([
        fetch("/api/runs").then(r => r.json()),
        fetch("/api/summary").then(r => r.ok ? r.json() : []),
      ]);
      const tasks = [...new Set(runs.map(r => r.taskId))].sort();
      const harnesses = [...new Set(runs.map(r => r.harness))].sort();
      document.getElementById("head").innerHTML = "<tr>" + ["Task", ...harnesses].map(h => "<th scope=col>"+h+"</th>").join("") + "</tr>";
      document.getElementById("body").innerHTML = tasks.map(task => {
        const cells = harnesses.map(h => {
          const run = runs.find(r => r.taskId === task && r.harness === h);
          if (!run) return "<td>N/A</td>";
          const extra = cellMetrics(run);
          const extraHtml = extra ? "<span class=metrics>"+extra+"</span>" : "";
          return "<td><button class='cell "+run.status+"' data-id='"+run.id+"' aria-label='"+task+" "+h+" "+statusText[run.status]+" "+extra+"'><span aria-hidden=true>"+icon(run.status)+"</span> "+statusText[run.status]+" · "+run.durationMs+"ms"+extraHtml+"</button></td>";
        }).join("");
        return "<tr><th scope=row>"+task+"</th>"+cells+"</tr>";
      }).join("") || "<tr><td>No runs yet. Execute pnpm hek -- run --suite smoke --adapters mock</td></tr>";
      document.getElementById("foot").innerHTML = harnesses.length
        ? "<tr><th scope=row>pass@1</th>" + harnesses.map(h => {
            const summary = summaries.find(s => s.harness === h);
            if (!summary) return "<td>N/A</td>";
            return "<td>"+summary.pass+"/"+summary.scored+" ("+rate(summary)+")</td>";
          }).join("") + "</tr>"
        : "";
      document.querySelectorAll("button.cell").forEach(btn => btn.addEventListener("click", () => open(btn.dataset.id)));
    }
    async function open(id) {
      const run = await fetch("/api/runs/"+id).then(r => r.json());
      const parts = [
        "model " + (run.model || "N/A"),
        "tokens " + (run.tokens?.total ?? "N/A"),
        "cost " + (run.costUsd ?? "N/A"),
        "permission " + (run.permissionMode || "N/A"),
      ];
      if (run.meta && typeof run.meta === "object") {
        const entries = Object.entries(run.meta).map(([k, v]) => k + "=" + (typeof v === "string" ? v : JSON.stringify(v)));
        if (entries.length) parts.push("meta " + entries.join(" "));
      }
      parts.push(run.failureReason || run.blockedReason || "ok");
      document.getElementById("detail-title").textContent = run.taskId + " / " + run.harness;
      document.getElementById("detail-meta").textContent = parts.join(" · ");
      const m = run.metrics;
      document.getElementById("detail-metrics").textContent = m
        ? ["turns "+dash(m.turnCount), "tools "+dash(m.toolCalls), "tokens in "+dash(m.tokensIn), "tokens out "+dash(m.tokensOut), "cost "+dash(m.costUsd), "wall clock "+dash(m.wallClockMs)+"ms", "diff lines "+dash(m.diffLines), "stalls recovered "+dash(m.stallsRecovered), "unbacked claims "+dash(m.unbackedClaims)].join(" · ")
        : "— (run pnpm hek -- metrics --backfill)";
      document.getElementById("detail-transcript").textContent = (run.transcript || []).map(e => (e.type || "") + ": " + (e.text || "")).join("\\n") || "(empty)";
      document.getElementById("detail-diff").textContent = run.diff || "(no diff)";
      document.getElementById("detail").showModal();
    }
    load();
  </script>
</body>
</html>`;
}
