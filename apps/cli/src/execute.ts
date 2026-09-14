import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { getAdapter, type HarnessAdapter } from "@hek/adapters";
import {
  findRepoRoot,
  persistRun,
  type NormalizedRun,
  type Task,
} from "@hek/core";
import { extractMetrics, scoreRun } from "@hek/evaluator";
import {
  collectDiff,
  countChangedFiles,
  createSandbox,
  protectedPathsTouched,
  runCommand,
  wroteOutsideSandbox,
} from "@hek/runner";

export interface ExecuteOptions {
  suiteId: string;
  adapter: HarnessAdapter | string;
  task: Task;
  model?: string;
  modelFamily?: string;
  keepSandbox?: boolean;
  root?: string;
}

export async function executeTask(options: ExecuteOptions): Promise<NormalizedRun> {
  const root = options.root ?? findRepoRoot();
  const adapter = typeof options.adapter === "string" ? getAdapter(options.adapter) : options.adapter;
  const fixture = options.task.fixtureDir;
  if (!fixture || !fs.existsSync(fixture)) {
    throw new Error(`Task ${options.task.id} is missing fixtureDir`);
  }

  const runId = randomUUID();
  const started = new Date();
  const sandbox = createSandbox(fixture, runId, root);
  let result: Awaited<ReturnType<HarnessAdapter["run"]>> = {};

  try {
    await adapter.prepare?.({ task: options.task, sandbox, model: options.model, modelFamily: options.modelFamily });
    result = await adapter.run({
      task: options.task,
      sandbox,
      model: options.model,
      modelFamily: options.modelFamily,
    });

    const diff = collectDiff(sandbox);
    const filesChanged = countChangedFiles(diff);
    const protectedTouched = protectedPathsTouched(sandbox, options.task.protectedPaths);
    const outside = wroteOutsideSandbox(sandbox, result.extraWriteRoots);

    let testResults: NormalizedRun["testResults"] = null;
    if (
      result.status !== "blocked" &&
      result.status !== "error" &&
      result.status !== "timeout" &&
      result.status !== "cancelled"
    ) {
      if (options.task.setupCommand) {
        await runCommand(options.task.setupCommand, sandbox.root, Math.min(options.task.timeoutMs, 60_000));
      }
      const test = await runCommand(options.task.testCommand, sandbox.root, options.task.timeoutMs);
      testResults = {
        passed: test.exitCode === 0,
        exitCode: test.exitCode,
        output: test.output,
      };
    }

    const ended = new Date();
    const draft: Omit<NormalizedRun, "status" | "failureReason"> & {
      status?: NormalizedRun["status"];
      failureReason?: string | null;
    } = {
      id: runId,
      taskId: options.task.id,
      harness: adapter.id,
      harnessClass: adapter.harnessClass,
      model: result.model ?? options.model ?? null,
      modelFamily: options.modelFamily ?? process.env.HEK_MODEL_FAMILY ?? result.model ?? null,
      startedAt: started.toISOString(),
      endedAt: ended.toISOString(),
      durationMs: ended.getTime() - started.getTime(),
      prompt: options.task.prompt,
      transcript: result.transcript ?? [],
      toolCalls: result.toolCalls ?? [],
      diff,
      terminalOutput: result.terminalOutput ?? testResults?.output ?? "",
      testResults,
      tokens: result.tokens ?? null,
      costUsd: result.costUsd ?? null,
      permissionMode: result.permissionMode ?? null,
      wroteOutsideSandbox: outside,
      protectedPathTouched: protectedTouched,
      filesChanged,
      error: result.error ?? null,
      blockedReason: result.blockedReason ?? null,
      meta: result.meta ?? null,
      metrics: null,
      status: result.status,
    };

    const scored = scoreRun({ run: draft, test: testResults });
    const run: NormalizedRun = {
      ...draft,
      ...scored,
      metrics: extractMetrics({
        transcript: draft.transcript,
        toolCalls: draft.toolCalls,
        diff: draft.diff,
        durationMs: draft.durationMs,
        startedAt: draft.startedAt,
        endedAt: draft.endedAt,
        tokens: draft.tokens,
        costUsd: draft.costUsd,
      }),
    };
    persistRun(run, options.suiteId, root);
    return run;
  } finally {
    await adapter.stop?.({ task: options.task, sandbox, model: options.model });
    if (!options.keepSandbox && process.env.HEK_KEEP_SANDBOX !== "1") {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  }
}
