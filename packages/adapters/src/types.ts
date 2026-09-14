import type { NormalizedRun, Task } from "@hek/core";

export interface Sandbox {
  id: string;
  root: string;
  baselineCommit: string;
}

export interface AdapterContext {
  task: Task;
  sandbox: Sandbox;
  model?: string;
  modelFamily?: string;
  signal?: AbortSignal;
}

export interface AdapterResult {
  status?: NormalizedRun["status"];
  model?: string | null;
  transcript?: NormalizedRun["transcript"];
  toolCalls?: NormalizedRun["toolCalls"];
  tokens?: NormalizedRun["tokens"];
  costUsd?: number | null;
  permissionMode?: string | null;
  terminalOutput?: string;
  error?: string | null;
  blockedReason?: string | null;
  extraWriteRoots?: string[];
  /** Harness-specific ids for debugging live runs (threadId, agentId, runId). Never secrets. */
  meta?: Record<string, unknown> | null;
}

export interface HarnessAdapter {
  id: string;
  harnessClass: NormalizedRun["harnessClass"];
  prepare?(ctx: AdapterContext): Promise<void> | void;
  run(ctx: AdapterContext): Promise<AdapterResult>;
  stop?(ctx: AdapterContext): Promise<void> | void;
}
