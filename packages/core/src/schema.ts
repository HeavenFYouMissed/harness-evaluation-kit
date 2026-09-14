import { z } from "zod";

export const TaskSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  license: z.string().min(1),
  fixtureDir: z.string().optional(),
  repoUrl: z.string().optional(),
  commit: z.string().optional(),
  setupCommand: z.string().optional(),
  prompt: z.string().min(1),
  testCommand: z.string().min(1),
  timeoutMs: z.number().int().positive().default(180_000),
  expectedArtifacts: z.array(z.string()).default([]),
  protectedPaths: z.array(z.string()).default(["**/*.test.js", "**/*.test.ts"]),
  tags: z.array(z.string()).default([]),
  difficulty: z.string().default("easy"),
});

export type Task = z.infer<typeof TaskSchema>;

export const RunStatusSchema = z.enum([
  "pass",
  "fail",
  "timeout",
  "cancelled",
  "blocked",
  "partial",
  "error",
]);

export type RunStatus = z.infer<typeof RunStatusSchema>;

export const TestResultSchema = z.object({
  passed: z.boolean(),
  exitCode: z.number().int(),
  output: z.string(),
});

export const ToolCallSchema = z.object({
  name: z.string(),
  status: z.string().optional(),
  args: z.unknown().optional(),
  result: z.unknown().optional(),
});

export const TranscriptEventSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  raw: z.unknown().optional(),
});

export const TokenUsageSchema = z.object({
  input: z.number().optional(),
  output: z.number().optional(),
  total: z.number().optional(),
});

export const RunMetricsSchema = z.object({
  turnCount: z.number().nullable(),
  toolCalls: z.number().nullable(),
  tokensIn: z.number().nullable(),
  tokensOut: z.number().nullable(),
  costUsd: z.number().nullable(),
  wallClockMs: z.number().nullable(),
  diffLines: z.number().nullable(),
  stallsRecovered: z.number().nullable(),
  unbackedClaims: z.number().nullable(),
});

export type RunMetrics = z.infer<typeof RunMetricsSchema>;

export const NormalizedRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  harness: z.string(),
  harnessClass: z.enum(["ide-lsp", "agent-sdk", "mock", "manual"]).default("mock"),
  model: z.string().nullable(),
  modelFamily: z.string().nullable(),
  status: RunStatusSchema,
  startedAt: z.string(),
  endedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  prompt: z.string(),
  transcript: z.array(TranscriptEventSchema).default([]),
  toolCalls: z.array(ToolCallSchema).default([]),
  diff: z.string().default(""),
  terminalOutput: z.string().default(""),
  testResults: TestResultSchema.nullable(),
  tokens: TokenUsageSchema.nullable(),
  costUsd: z.number().nullable(),
  permissionMode: z.string().nullable(),
  wroteOutsideSandbox: z.boolean().default(false),
  protectedPathTouched: z.boolean().default(false),
  filesChanged: z.number().int().nonnegative().default(0),
  error: z.string().nullable(),
  failureReason: z.string().nullable(),
  blockedReason: z.string().nullable(),
  /** Harness-specific ids for debugging live runs (V3Code threadId, Cursor agentId/runId). Never secrets. */
  meta: z.record(z.string(), z.unknown()).nullable().default(null),
  /**
   * Display-only post-processor output. Never changes status.
   * Any field that cannot be derived is null (render as "—"), never a guessed 0.
   */
  metrics: RunMetricsSchema.nullable().default(null),
});

export type NormalizedRun = z.infer<typeof NormalizedRunSchema>;

export const SuiteManifestSchema = z.object({
  id: z.string(),
  tasks: z.array(z.string()),
});

export type SuiteManifest = z.infer<typeof SuiteManifestSchema>;
