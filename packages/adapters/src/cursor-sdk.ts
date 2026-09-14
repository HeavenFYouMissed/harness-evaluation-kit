/// <reference path="./cursor-sdk.d.ts" />
import type { AdapterResult, HarnessAdapter } from "./types.ts";
import { normalizeCursorEvents } from "./normalize.ts";

const PERMISSION_MODE = "sdk-local-auto";
/** Model is required for local agents; "auto" lets the server pick when nothing else is configured. */
const DEFAULT_MODEL = "auto";
/** Extra time the SDK gets to settle a run after the deadline cancelled it. */
const CANCEL_GRACE_MS = 30_000;
const HARD_STOP = Symbol("cursor-sdk-hard-stop");

export interface CursorRunInput {
  cwd: string;
  prompt: string;
  model: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface CursorRunOutput {
  /** SDKMessage stream as received from `run.stream()`. */
  events: unknown[];
  model?: string;
  usage?: AdapterResult["tokens"];
  /** RunResult.status from `run.wait()`: "finished" | "error" | "cancelled" | … */
  status?: string;
  error?: string;
  /** `agent.agentId` / `run.id`, captured right after send() for dashboard lookups. */
  agentId?: string;
  runId?: string;
  /** True when the adapter's own deadline fired and cancelled the run. */
  timedOut?: boolean;
  /** True when the run stopped because the caller's AbortSignal fired. */
  aborted?: boolean;
}

export interface CursorSdkDeps {
  hasKey?: () => boolean;
  runAgent?: (input: CursorRunInput) => Promise<CursorRunOutput>;
}

export function createCursorSdkAdapter(deps: CursorSdkDeps = {}): HarnessAdapter {
  return {
    id: "cursor-sdk",
    harnessClass: "agent-sdk",
    async run(ctx): Promise<AdapterResult> {
      if (process.env.HEK_LIVE !== "1" && !deps.hasKey && !deps.runAgent) {
        return {
          status: "blocked",
          blockedReason: "pass --live to call the Cursor SDK (refuses to spend API quota by default).",
          permissionMode: PERMISSION_MODE,
        };
      }
      const hasKey = deps.hasKey ?? (() => Boolean(process.env.CURSOR_API_KEY));
      if (!hasKey()) {
        return {
          status: "blocked",
          blockedReason: "CURSOR_API_KEY is not set. The cursor-sdk adapter is blocked, not failed.",
          permissionMode: PERMISSION_MODE,
        };
      }

      const model = ctx.model ?? process.env.HEK_CURSOR_MODEL ?? DEFAULT_MODEL;
      const runAgent = deps.runAgent ?? defaultRunAgent;
      try {
        const result = await runAgent({
          cwd: ctx.sandbox.root,
          prompt: ctx.task.prompt,
          model,
          timeoutMs: ctx.task.timeoutMs,
          signal: ctx.signal,
        });
        const normalized = normalizeCursorEvents(result.events ?? []);
        const base: AdapterResult = {
          model: normalized.model ?? result.model ?? model,
          transcript: normalized.transcript,
          toolCalls: normalized.toolCalls,
          tokens: result.usage ?? null,
          permissionMode: PERMISSION_MODE,
          meta: compact({ agentId: result.agentId, runId: result.runId, sdkStatus: result.status }),
        };
        if (result.timedOut) {
          return {
            ...base,
            status: "timeout",
            error: result.error ?? `Cursor SDK run exceeded ${ctx.task.timeoutMs}ms and was cancelled`,
          };
        }
        if (result.aborted || result.status === "cancelled") {
          return { ...base, status: "cancelled", error: result.error ?? "Cursor SDK run was cancelled" };
        }
        if (result.status === "error") {
          // The run started and failed mid-flight (as opposed to a thrown CursorAgentError below).
          return { ...base, status: "error", error: result.error ?? "Cursor SDK run failed (result.status=error)" };
        }
        return base;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Cannot find module '@cursor\/sdk'|ERR_MODULE_NOT_FOUND/i.test(message)) {
          return {
            status: "blocked",
            blockedReason: "@cursor/sdk is not installed. pnpm add @cursor/sdk --filter @hek/adapters",
            permissionMode: PERMISSION_MODE,
          };
        }
        if (isCursorAgentError(error)) {
          // Thrown CursorAgentError: the run never executed (auth / config / network).
          return {
            status: "error",
            error: `Cursor SDK startup failed: ${message}`,
            permissionMode: PERMISSION_MODE,
            model,
            meta: { startup: true, retryable: error.isRetryable === true },
          };
        }
        if (/timeout|timed out/i.test(message)) {
          return { status: "timeout", error: message, permissionMode: PERMISSION_MODE, model };
        }
        return { status: "error", error: message, permissionMode: PERMISSION_MODE, model };
      }
    },
  };
}

export const cursorSdkAdapter = createCursorSdkAdapter();

/** Duck-typed so it also matches errors from a differently-bundled copy of the SDK. */
function isCursorAgentError(error: unknown): error is Error & { isRetryable?: boolean } {
  if (!(error instanceof Error)) return false;
  return error.name === "CursorAgentError" || error.constructor?.name === "CursorAgentError";
}

function compact(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

async function defaultRunAgent(input: CursorRunInput): Promise<CursorRunOutput> {
  const { Agent } = await import("@cursor/sdk");
  const agent = await Agent.create({
    apiKey: process.env.CURSOR_API_KEY,
    model: { id: input.model },
    // settingSources: [] (the SDK default, spelled out): inline config only. Loading the caller's
    // project/user/team settings would give this harness context the others do not get.
    local: { cwd: input.cwd, settingSources: [] },
  });
  try {
    const run = await agent.send(input.prompt);
    const agentId = agent.agentId;
    const runId = run.id;
    const events: unknown[] = [];
    let timedOut = false;
    let aborted = false;
    const cancel = async () => {
      if (run.supports ? run.supports("cancel") : typeof run.cancel === "function") {
        await run.cancel?.();
      }
    };
    // The task deadline: the SDK has no per-run timeout, so the adapter enforces the eval budget.
    const timer = setTimeout(() => {
      timedOut = true;
      void cancel().catch(() => undefined);
    }, input.timeoutMs);
    // If the SDK does not wind the run down after cancel(), stop waiting rather than hang the suite.
    let hardStopTimer: ReturnType<typeof setTimeout> | undefined;
    const hardStop = new Promise<typeof HARD_STOP>((resolve) => {
      hardStopTimer = setTimeout(() => resolve(HARD_STOP), input.timeoutMs + CANCEL_GRACE_MS);
    });
    const hardStopped = (): CursorRunOutput => ({
      events,
      model: input.model,
      agentId,
      runId,
      timedOut: true,
      error: `Cursor SDK run exceeded ${input.timeoutMs}ms and did not stop within ${CANCEL_GRACE_MS}ms of cancel()`,
    });
    try {
      const iterator = run.stream()[Symbol.asyncIterator]();
      for (;;) {
        const next = await Promise.race([iterator.next(), hardStop]);
        if (next === HARD_STOP) return hardStopped();
        if (next.done) break;
        events.push(next.value);
        if (input.signal?.aborted) {
          aborted = true;
          await cancel();
          break;
        }
      }
      const final = await Promise.race([run.wait(), hardStop]);
      if (final === HARD_STOP) return hardStopped();
      return {
        events,
        model: input.model,
        usage: normalizeUsage(final),
        status: final?.status,
        error:
          final?.status === "error"
            ? `Cursor SDK run failed (result.status=error${final.id ?? runId ? `, run ${final.id ?? runId}` : ""})`
            : undefined,
        agentId,
        runId: runId ?? final?.id,
        timedOut,
        aborted,
      };
    } finally {
      clearTimeout(timer);
      clearTimeout(hardStopTimer);
    }
  } finally {
    await agent[Symbol.asyncDispose]?.();
  }
}

function normalizeUsage(final: unknown): AdapterResult["tokens"] {
  const record = final && typeof final === "object" ? (final as Record<string, unknown>) : {};
  const usage = record.usage && typeof record.usage === "object" ? (record.usage as Record<string, unknown>) : {};
  const input = num(usage.inputTokens ?? usage.input);
  const output = num(usage.outputTokens ?? usage.output);
  const total = num(usage.totalTokens ?? usage.total) ?? ((input ?? 0) + (output ?? 0) || undefined);
  if (input == null && output == null && total == null) return null;
  return { input, output, total };
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
