import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorSdkAdapter, type CursorRunInput, type CursorRunOutput } from "./cursor-sdk.ts";

const ctx = {
  task: {
    id: "fix-off-by-one",
    source: "hek-smoke",
    license: "MIT",
    prompt: "fix it",
    testCommand: "npm test",
    timeoutMs: 1000,
    expectedArtifacts: [],
    protectedPaths: [],
    tags: [],
    difficulty: "easy",
  },
  sandbox: { id: "s", root: "/tmp/hek-sandbox", baselineCommit: "abc" },
};

/** Shape of the `run.stream()` SDKMessage stream, per the Cursor SDK docs. */
const assistant = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });

function success(overrides: Partial<CursorRunOutput> = {}): CursorRunOutput {
  return {
    events: [
      { type: "system", subtype: "init", model: "composer-2.5" },
      assistant("Looking at add.ts"),
      { type: "tool_call", subtype: "started", call_id: "c1", tool_call: { editToolCall: { args: { path: "src/add.js" } } } },
      { type: "tool_call", subtype: "completed", call_id: "c1", tool_call: { editToolCall: { args: { path: "src/add.js" }, result: { ok: true } } } },
      assistant("done"),
      { type: "result", subtype: "success", result: "done", duration_ms: 1200 },
    ],
    status: "finished",
    agentId: "agent-123",
    runId: "run-456",
    usage: { input: 10, output: 5, total: 15 },
    ...overrides,
  };
}

/** Injected deps only: a fake key check so the adapter never consults CURSOR_API_KEY or the network. */
function adapterWith(runAgent: (input: CursorRunInput) => Promise<CursorRunOutput>) {
  return createCursorSdkAdapter({ hasKey: () => true, runAgent });
}

/** Stand-in for the SDK's CursorAgentError (thrown when a run never starts). */
class CursorAgentError extends Error {
  readonly isRetryable: boolean;
  constructor(message: string, isRetryable: boolean) {
    super(message);
    this.name = "CursorAgentError";
    this.isRetryable = isRetryable;
  }
}

describe("cursor-sdk adapter", () => {
  let savedModel: string | undefined;
  beforeEach(() => {
    savedModel = process.env.HEK_CURSOR_MODEL;
    delete process.env.HEK_CURSOR_MODEL;
  });
  afterEach(() => {
    if (savedModel === undefined) delete process.env.HEK_CURSOR_MODEL;
    else process.env.HEK_CURSOR_MODEL = savedModel;
  });

  it("success: normalizes assistant text and tool calls, records agentId/runId/sdkStatus in meta", async () => {
    const runAgent = vi.fn(async (_input: CursorRunInput) => success());
    const adapter = adapterWith(runAgent);
    const result = await adapter.run(ctx);

    expect(result.status).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(result.permissionMode).toBe("sdk-local-auto");
    expect(result.meta).toEqual({ agentId: "agent-123", runId: "run-456", sdkStatus: "finished" });
    expect(result.tokens).toEqual({ input: 10, output: 5, total: 15 });
    // The model comes from the stream's system event when the SDK reports one.
    expect(result.model).toBe("composer-2.5");

    const texts = result.transcript?.filter((event) => event.type === "assistant").map((event) => event.text);
    expect(texts).toEqual(["Looking at add.ts", "done"]);
    // system/result envelopes are not transcript content.
    expect(result.transcript?.some((event) => event.type === "system" || event.type === "result")).toBe(false);
    // started + completed for the same call id collapse into one tool call.
    expect(result.toolCalls).toEqual([
      { name: "editToolCall", status: "completed", args: { path: "src/add.js" }, result: { ok: true } },
    ]);
  });

  it("passes the sandbox, prompt, deadline and the default model to runAgent", async () => {
    const runAgent = vi.fn(async (_input: CursorRunInput) => success({ events: [] }));
    const adapter = adapterWith(runAgent);
    const result = await adapter.run(ctx);
    expect(runAgent).toHaveBeenCalledWith({
      cwd: "/tmp/hek-sandbox",
      prompt: "fix it",
      model: "auto",
      timeoutMs: 1000,
      signal: undefined,
    });
    expect(result.model).toBe("auto");
  });

  it("prefers ctx.model, then HEK_CURSOR_MODEL, over the auto default", async () => {
    const runAgent = vi.fn(async (_input: CursorRunInput) => success({ events: [] }));
    const adapter = adapterWith(runAgent);
    process.env.HEK_CURSOR_MODEL = "env-model";
    await adapter.run(ctx);
    expect(runAgent).toHaveBeenLastCalledWith(expect.objectContaining({ model: "env-model" }));
    await adapter.run({ ...ctx, model: "ctx-model" });
    expect(runAgent).toHaveBeenLastCalledWith(expect.objectContaining({ model: "ctx-model" }));
  });

  it("result.status === 'error' → status error (the run executed and failed), ids kept in meta", async () => {
    const adapter = adapterWith(async () =>
      success({ status: "error", error: "Cursor SDK run failed (result.status=error, run run-456)" }),
    );
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toMatch(/result\.status=error/);
    expect(result.meta).toEqual({ agentId: "agent-123", runId: "run-456", sdkStatus: "error" });
    expect(result.transcript?.length).toBeGreaterThan(0);
  });

  it("thrown CursorAgentError → status error flagged as a startup failure with retryable", async () => {
    const adapter = adapterWith(async () => {
      throw new CursorAgentError("401 invalid api key", false);
    });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toBe("Cursor SDK startup failed: 401 invalid api key");
    expect(result.meta).toEqual({ startup: true, retryable: false });

    const retryable = adapterWith(async () => {
      throw new CursorAgentError("503 upstream unavailable", true);
    });
    expect((await retryable.run(ctx)).meta).toEqual({ startup: true, retryable: true });
  });

  it("adapter deadline → status timeout; SDK cancellation → status cancelled", async () => {
    const timedOut = adapterWith(async () => success({ status: "cancelled", timedOut: true }));
    const timeoutResult = await timedOut.run(ctx);
    expect(timeoutResult.status).toBe("timeout");
    expect(timeoutResult.error).toMatch(/exceeded 1000ms/);
    expect(timeoutResult.meta).toMatchObject({ agentId: "agent-123", runId: "run-456", sdkStatus: "cancelled" });

    const cancelled = adapterWith(async () => success({ status: "cancelled" }));
    expect((await cancelled.run(ctx)).status).toBe("cancelled");
  });

  it("missing @cursor/sdk module → blocked, other thrown errors → error", async () => {
    const missing = adapterWith(async () => {
      throw new Error("Cannot find module '@cursor/sdk' imported from cursor-sdk.ts");
    });
    const blocked = await missing.run(ctx);
    expect(blocked.status).toBe("blocked");
    expect(blocked.blockedReason).toMatch(/@cursor\/sdk is not installed/);

    const generic = adapterWith(async () => {
      throw new Error("socket hang up");
    });
    const errored = await generic.run(ctx);
    expect(errored.status).toBe("error");
    expect(errored.error).toBe("socket hang up");
    expect(errored.meta).toBeUndefined();
  });

  it("stays blocked without a key even when runAgent is injected", async () => {
    const runAgent = vi.fn(async (_input: CursorRunInput) => success());
    const adapter = createCursorSdkAdapter({ hasKey: () => false, runAgent });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("blocked");
    expect(runAgent).not.toHaveBeenCalled();
  });
});
