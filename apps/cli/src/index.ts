#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { getAdapter, listAdapters } from "@hek/adapters";
import {
  buildManifest,
  findRepoRoot,
  listRuns,
  listSuites,
  listSuiteTasks,
  resolveSuite,
} from "@hek/core";
import { backfillRunMetrics, toCsv, toJson, toMarkdown } from "@hek/evaluator";
import { executeTask } from "./execute.ts";
import { runDoctor } from "./doctor.ts";
import { startUi } from "./server.ts";

const program = new Command()
  .name("hek")
  .description("Harness Evaluation Kit")
  .version("0.1.0");

program
  .command("run")
  .description("Run a suite against one or more adapters")
  .option("--suite <id>", "Suite id (tasks/<id>), or a path to a task.yaml / task directory", "smoke")
  .option("--adapters <list>", "Comma-separated adapters", "mock")
  .option("--model <id>", "Model id to pin for every adapter in this run")
  .option("--model-family <id>", "Alias grouping differently named model ids across harnesses (HEK_MODEL_FAMILY)")
  .option("--keep-sandbox", "Keep sandbox directories under .hek/sandboxes", false)
  .option("--task <ids>", "Comma-separated task ids to run (subset of the suite)")
  .option("--live", "Drive real harnesses (V3Code MCP / Cursor SDK). Off by default so a running editor is not hijacked.", false)
  .action(async (opts) => {
    if (opts.live) process.env.HEK_LIVE = "1";
    const root = findRepoRoot();
    const adapters = String(opts.adapters)
      .split(",")
      .map((item: string) => item.trim())
      .filter(Boolean);
    let tasks = resolveSuite(opts.suite, root);
    if (opts.task) {
      const requested = String(opts.task)
        .split(",")
        .map((item: string) => item.trim())
        .filter(Boolean);
      const known = tasks.map((task) => task.id);
      const unknown = requested.filter((id: string) => !known.includes(id));
      if (unknown.length > 0) {
        throw new Error(`Unknown task id(s): ${unknown.join(", ")}. Known: ${known.join(", ")}`);
      }
      const allow = new Set(requested);
      tasks = tasks.filter((task) => allow.has(task.id));
    }
    const modelFamily = opts.modelFamily ?? process.env.HEK_MODEL_FAMILY ?? opts.model ?? null;
    const manifest = buildManifest({ suiteId: opts.suite, adapters, modelFamily });
    fs.mkdirSync(path.join(root, ".hek"), { recursive: true });
    fs.writeFileSync(path.join(root, ".hek", "last-manifest.json"), JSON.stringify(manifest, null, 2));

    console.log(`HEK suite=${opts.suite} adapters=${adapters.join(",")} tasks=${tasks.length}`);
    const runs = [];
    for (const adapterId of adapters) {
      const adapter = getAdapter(adapterId);
      for (const task of tasks) {
        process.stdout.write(`→ ${adapter.id} / ${task.id} ... `);
        const run = await executeTask({
          suiteId: opts.suite,
          adapter,
          task,
          model: opts.model,
          modelFamily: modelFamily ?? undefined,
          keepSandbox: Boolean(opts.keepSandbox),
          root,
        });
        runs.push(run);
        console.log(`${run.status}${run.blockedReason ? ` (${run.blockedReason})` : ""}`);
      }
    }
    console.log("");
    console.log(toMarkdown(runs.map((run) => ({ ...run, suiteId: opts.suite, createdAt: run.endedAt }))));
  });

program
  .command("adapters")
  .description("List adapters")
  .action(() => {
    for (const id of listAdapters()) console.log(id);
  });

program
  .command("export")
  .description("Export stored runs")
  .option("--format <list>", "Comma-separated formats: json, md, csv", "json,md")
  .option("--out <dir>", "Output directory", ".hek/exports")
  .action((opts) => {
    const root = findRepoRoot();
    const runs = listRuns(root);
    const out = path.resolve(root, opts.out);
    fs.mkdirSync(out, { recursive: true });
    const formats = String(opts.format).split(",").map((item: string) => item.trim());
    if (formats.includes("json")) fs.writeFileSync(path.join(out, "runs.json"), toJson(runs));
    if (formats.includes("md") || formats.includes("markdown")) {
      fs.writeFileSync(path.join(out, "runs.md"), toMarkdown(runs));
    }
    if (formats.includes("csv")) fs.writeFileSync(path.join(out, "runs.csv"), toCsv(runs));
    console.log(`Wrote ${formats.join(", ")} to ${out} (${runs.length} runs)`);
  });

program
  .command("tasks")
  .description("List tasks in a suite (prints the suite ids when the suite is unknown)")
  .option("--suite <id>", "Suite id", "smoke")
  .action((opts) => {
    const root = findRepoRoot();
    const suiteDir = path.join(root, "tasks", opts.suite);
    if (!fs.existsSync(suiteDir)) {
      for (const id of listSuites(root)) console.log(id);
      return;
    }
    for (const task of listSuiteTasks(opts.suite, root)) {
      console.log(
        [
          task.id,
          `difficulty=${task.difficulty}`,
          `tags=${task.tags.join(",")}`,
          `timeoutMs=${task.timeoutMs}`,
          `protectedPaths=${task.protectedPaths.join(",")}`,
        ].join("  "),
      );
    }
  });

program
  .command("doctor")
  .description("Read-only environment report (run this before --live)")
  .action(async () => {
    const report = await runDoctor();
    for (const item of report.lines) console.log(item);
    if (report.failures > 0) process.exitCode = 1;
  });

program
  .command("metrics")
  .description("Recompute display metrics from stored artifacts (does not re-run harnesses or change PASS/FAIL)")
  .option("--backfill", "Rewrite metrics on every stored run", false)
  .action((opts) => {
    if (!opts.backfill) {
      console.log("Pass --backfill to recompute metrics from .hek/runs/<id> artifacts.");
      return;
    }
    const root = findRepoRoot();
    const result = backfillRunMetrics(root);
    console.log(`Backfilled metrics for ${result.updated}/${result.total} runs`);
  });

program
  .command("ui")
  .description("Serve the local comparison dashboard")
  .option("--host <host>", "Bind host (HEK_UI_HOST)", process.env.HEK_UI_HOST ?? "127.0.0.1")
  .option("--port <port>", "Bind port (HEK_UI_PORT)", process.env.HEK_UI_PORT ?? "4310")
  .action(async (opts) => {
    startUi({
      root: findRepoRoot(),
      host: opts.host,
      port: Number(opts.port),
    });
  });

const argv = process.argv[2] === "--" ? [process.argv[0], process.argv[1], ...process.argv.slice(3)] : process.argv;
program.parseAsync(argv).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
