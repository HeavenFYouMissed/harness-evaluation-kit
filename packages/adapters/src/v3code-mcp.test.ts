import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampV3CodeTurnTimeout,
  createV3CodeMcpAdapter,
  v3codeMcpAdapter,
  waitForV3CodeWorkspace,
  type V3CodeMcpDeps,
  type V3CodeToolCallResult,
} from "./v3code-mcp.ts";
import { createCursorSdkAdapter, cursorSdkAdapter } from "./cursor-sdk.ts";
import { parseV3ChatHeader } from "./normalize.ts";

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

describe("blocked adapters", () => {
  it("refuses to drive live harnesses without --live", async () => {
    const prev = process.env.HEK_LIVE;
    delete process.env.HEK_LIVE;
    const v3 = await v3codeMcpAdapter.run(ctx);
    const cursor = await cursorSdkAdapter.run(ctx);
    if (prev === undefined) delete process.env.HEK_LIVE;
    else process.env.HEK_LIVE = prev;
    expect(v3.status).toBe("blocked");
    expect(cursor.status).toBe("blocked");
    expect(v3.blockedReason).toMatch(/--live/);
    expect(cursor.blockedReason).toMatch(/--live/);
  });

  it("marks v3code-mcp blocked when the editor is down", async () => {
    const adapter = createV3CodeMcpAdapter({
      probe: async () => ({ ok: false, reason: "V3Code is not running" }),
    });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toMatch(/not running/);
  });

  it("marks cursor-sdk blocked without a key", async () => {
    const adapter = createCursorSdkAdapter({ hasKey: () => false });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toMatch(/CURSOR_API_KEY/);
  });
});

// --- V3Code send_chat / get_chat contract fixtures -------------------------------------------

const THREAD = "vscode-chat-session://local/3f1c9a2e-7b1d-4c5e-9f0a-1234567890ab";
const MODEL = "openai/gpt-5";

function sendHeader(status: string, model = MODEL, thread = THREAD): string {
  return `# V3Code chat (thread ${thread} · model ${model} · status ${status})`;
}

function sendMarkdown(status: string, body = "\n[assistant] Fixed the off-by-one in add.ts"): string {
  return `${sendHeader(status)}${body}`;
}

/** The exact ChatSnapshot shape `_structuredSnapshot` emits for get_chat(format:"json"). */
function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    threadId: THREAD,
    model: MODEL,
    running: null,
    messages: [
      { role: "user", content: "fix it", tools: [] },
      { role: "assistant", content: "Let me look at add.ts", thinking: "The loop bound is off by one.", tools: [] },
      {
        role: "tool",
        content: "",
        tools: [{ name: "read_file", type: "success", params: { path: "src/add.ts" }, result: "export const add = ..." }],
      },
      {
        role: "tool",
        content: "",
        tools: [{ name: "edit_file", type: "success", params: { path: "src/add.ts" }, result: "" }],
      },
      { role: "assistant", content: "Fixed the off-by-one in add.ts", tools: [] },
    ],
    partial: {},
    ...overrides,
  };
}

/** Mirrors what callV3CodeTools returns after parsing the send_chat header. */
function toolResult(status: string, chat: unknown = snapshot()): V3CodeToolCallResult {
  const send = sendMarkdown(status);
  const header = parseV3ChatHeader(send);
  return {
    send,
    chat,
    threadId: header.threadId,
    sendStatus: header.status,
    sendModel: header.model,
    sendIsError: status === "error",
  };
}

function liveAdapter(overrides: Partial<V3CodeMcpDeps> = {}) {
  const cancelTool = vi.fn(async () => ({ status: "ok" }));
  const callTools = vi.fn(async () => toolResult("completed"));
  const adapter = createV3CodeMcpAdapter({
    probe: async () => ({ ok: true }),
    openWorkspace: async () => undefined,
    callTools,
    cancelTool,
    ...overrides,
  });
  return { adapter, cancelTool, callTools };
}

describe("parseV3ChatHeader", () => {
  it.each(["completed", "timeout", "awaiting_user", "error"])("parses thread id, model and status %s", (status) => {
    const parsed = parseV3ChatHeader(sendMarkdown(status));
    expect(parsed.threadId).toBe(THREAD);
    expect(parsed.model).toBe(MODEL);
    expect(parsed.status).toBe(status);
    expect(parsed.body).toBe("[assistant] Fixed the off-by-one in add.ts");
  });

  it("parses the get_chat markdown header (live:idle) and headerless errors", () => {
    expect(parseV3ChatHeader(sendHeader("live:idle")).status).toBe("live:idle");
    const bare = parseV3ChatHeader("send_chat failed: no chat widget");
    expect(bare.threadId).toBeUndefined();
    expect(bare.status).toBeUndefined();
    expect(bare.body).toBe("send_chat failed: no chat widget");
    expect(parseV3ChatHeader({ not: "text" })).toEqual({ body: "" });
  });

  it("falls back to the status-only regex when the header shape drifts", () => {
    const parsed = parseV3ChatHeader("# V3Code chat (thread-less header · status timeout)");
    expect(parsed.status).toBe("timeout");
    expect(parsed.threadId).toBeUndefined();
  });
});

describe("v3code-mcp run() status mapping", () => {
  it("completed → normal result with meta.threadId, model and the snapshot transcript", async () => {
    const { adapter, callTools } = liveAdapter();
    const result = await adapter.run(ctx);
    expect(result.status).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(result.permissionMode).toBe("auto_approve");
    expect(result.model).toBe(MODEL);
    expect(result.meta).toEqual({ threadId: THREAD, sendStatus: "completed", model: MODEL });
    expect(result.transcript?.map((event) => event.type)).toEqual([
      "user",
      "thinking",
      "assistant",
      "tool",
      "tool",
      "assistant",
    ]);
    expect(result.toolCalls?.map((call) => call.name)).toEqual(["read_file", "edit_file"]);
    expect(callTools).toHaveBeenCalledWith({ sandbox: ctx.sandbox.root, prompt: "fix it", timeoutMs: 1000 });
  });

  it("timeout → status timeout naming the deadline; partial output from get_chat is kept", async () => {
    const chat = snapshot({
      running: "LLM",
      messages: [{ role: "user", content: "fix it", tools: [] }],
      partial: { thinking: "still reasoning", content: "Working on" },
    });
    const { adapter } = liveAdapter({ callTools: async () => toolResult("timeout", chat) });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("timeout");
    expect(result.error).toBe("V3Code turn timed out after 1000ms");
    expect(result.meta).toMatchObject({ threadId: THREAD, sendStatus: "timeout", running: "LLM" });
    expect(result.transcript?.some((event) => event.type === "thinking" && event.text === "still reasoning")).toBe(true);
    expect(result.transcript?.some((event) => event.type === "assistant" && event.text === "Working on")).toBe(true);
  });

  it("awaiting_user → status error (turn never finished despite auto_approve)", async () => {
    const { adapter } = liveAdapter({ callTools: async () => toolResult("awaiting_user") });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toMatch(/paused for user input despite auto_approve/);
    expect(result.meta).toMatchObject({ threadId: THREAD, sendStatus: "awaiting_user" });
  });

  it("error → status error carrying the first non-header line", async () => {
    const send = `${sendHeader("error")}\n\n[assistant] Provider returned 429 Too Many Requests`;
    const { adapter } = liveAdapter({
      callTools: async () => ({ send, chat: { status: "error", message: "no chat session to read." }, sendIsError: true }),
    });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toBe("V3Code turn failed: [assistant] Provider returned 429 Too Many Requests");
    expect(result.meta).toMatchObject({ threadId: THREAD, sendStatus: "error" });
    // No snapshot → the markdown transcript is the fallback.
    expect(result.transcript?.[0]).toMatchObject({ type: "assistant", text: "Provider returned 429 Too Many Requests" });
  });

  it("isError without a header → status error with the raw message", async () => {
    const { adapter } = liveAdapter({
      callTools: async () => ({ send: 'Tool "send_chat" is not exposed by V3Code.', chat: undefined, sendIsError: true }),
    });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toBe('V3Code send_chat failed: Tool "send_chat" is not exposed by V3Code.');
    expect(result.meta).toMatchObject({ sendStatus: "error" });
  });

  it("legacy { send, chat } results are still interpreted via the header", async () => {
    const { adapter } = liveAdapter({ callTools: async () => ({ send: sendMarkdown("completed"), chat: snapshot() }) });
    const result = await adapter.run(ctx);
    expect(result.status).toBeUndefined();
    expect(result.meta).toMatchObject({ threadId: THREAD, sendStatus: "completed" });
  });

  it("no header and no isError → proceeds, flagged as sendStatus unknown", async () => {
    const { adapter } = liveAdapter({ callTools: async () => ({ send: "something new", chat: snapshot() }) });
    const result = await adapter.run(ctx);
    expect(result.status).toBeUndefined();
    expect(result.meta).toMatchObject({ threadId: THREAD, sendStatus: "unknown" });
  });

  it("falls back to parsing the send_chat markdown when get_chat is unavailable", async () => {
    const send = [
      sendHeader("completed"),
      "",
      "[thinking] Need to read the file first.",
      "",
      "[tool:read_file] Completed — Read src/add.ts",
      "",
      "[assistant] Fixed the loop bound.",
      "Second paragraph.",
    ].join("\n");
    const { adapter } = liveAdapter({ callTools: async () => ({ send, chat: undefined }) });
    const result = await adapter.run(ctx);
    expect(result.status).toBeUndefined();
    expect(result.transcript).toEqual([
      { type: "thinking", text: "Need to read the file first." },
      { type: "tool", text: "read_file", raw: { line: "Completed — Read src/add.ts" } },
      { type: "assistant", text: "Fixed the loop bound.\nSecond paragraph." },
    ]);
    expect(result.toolCalls).toEqual([{ name: "read_file", status: "completed", result: "Read src/add.ts" }]);
  });

  it("maps thrown transport errors: timeouts → timeout, anything else → error", async () => {
    const timedOut = liveAdapter({
      callTools: async () => {
        throw new Error("MCP error -32001: Request timed out");
      },
    });
    const timeoutResult = await timedOut.adapter.run(ctx);
    expect(timeoutResult.status).toBe("timeout");

    const failed = liveAdapter({
      callTools: async () => {
        throw new Error("No running V3Code editor is exposing MCP.");
      },
    });
    const errorResult = await failed.adapter.run(ctx);
    expect(errorResult.status).toBe("error");
    expect(errorResult.error).toMatch(/No running V3Code editor/);
  });

  it("returns error instead of throwing when the workspace cannot be opened", async () => {
    const { adapter } = liveAdapter({
      openWorkspace: async () => {
        throw new Error("spawn ENOENT");
      },
    });
    const result = await adapter.run(ctx);
    expect(result.status).toBe("error");
    expect(result.error).toMatch(/failed to open V3Code.*ENOENT/);
  });

  it("uses the configured model when V3Code reports its model as unknown", async () => {
    const send = `${sendHeader("completed", "unknown")}\n\n[assistant] done`;
    const { adapter } = liveAdapter({ callTools: async () => ({ send, chat: snapshot({ model: "unknown" }) }) });
    const result = await adapter.run({ ...ctx, model: "cfg-model" });
    expect(result.model).toBe("cfg-model");
  });
});

describe("v3code-mcp stop()", () => {
  it("cancels the thread after a timeout run, exactly once", async () => {
    const { adapter, cancelTool } = liveAdapter({ callTools: async () => toolResult("timeout") });
    await adapter.run(ctx);
    expect(cancelTool).not.toHaveBeenCalled();
    await adapter.stop?.(ctx);
    expect(cancelTool).toHaveBeenCalledTimes(1);
    expect(cancelTool).toHaveBeenCalledWith(THREAD, { sandbox: ctx.sandbox.root });
    await adapter.stop?.(ctx);
    expect(cancelTool).toHaveBeenCalledTimes(1);
  });

  it("cancels a turn left paused in awaiting_user", async () => {
    const { adapter, cancelTool } = liveAdapter({ callTools: async () => toolResult("awaiting_user") });
    await adapter.run(ctx);
    await adapter.stop?.(ctx);
    expect(cancelTool).toHaveBeenCalledWith(THREAD, { sandbox: ctx.sandbox.root });
  });

  it("does not cancel completed or errored turns", async () => {
    for (const status of ["completed", "error"]) {
      const { adapter, cancelTool } = liveAdapter({ callTools: async () => toolResult(status) });
      await adapter.run(ctx);
      await adapter.stop?.(ctx);
      expect(cancelTool).not.toHaveBeenCalled();
    }
  });

  it("cancels the sandbox's open chat when the request timed out before a thread id was known", async () => {
    const { adapter, cancelTool } = liveAdapter({
      callTools: async () => {
        throw new Error("MCP error -32001: Request timed out");
      },
    });
    await adapter.run(ctx);
    await adapter.stop?.(ctx);
    expect(cancelTool).toHaveBeenCalledWith(undefined, { sandbox: ctx.sandbox.root });
  });

  it("is a no-op for blocked runs and never throws", async () => {
    const blocked = createV3CodeMcpAdapter({
      probe: async () => ({ ok: false, reason: "down" }),
      cancelTool: async () => {
        throw new Error("must not be called");
      },
    });
    await blocked.run(ctx);
    await expect(blocked.stop?.(ctx)).resolves.toBeUndefined();

    const throwing = liveAdapter({
      callTools: async () => toolResult("timeout"),
      cancelTool: async () => {
        throw new Error("bridge is gone");
      },
    });
    await throwing.adapter.run(ctx);
    await expect(throwing.adapter.stop?.(ctx)).resolves.toBeUndefined();
  });

  it("does not reach for the real bridge when tools were injected without a cancelTool", async () => {
    // A timeout with injected callTools but no cancelTool must stay inert (no stdio bridge spawn).
    const adapter = createV3CodeMcpAdapter({
      probe: async () => ({ ok: true }),
      openWorkspace: async () => undefined,
      callTools: async () => toolResult("timeout"),
    });
    await adapter.run(ctx);
    await expect(adapter.stop?.(ctx)).resolves.toBeUndefined();
  });
});

describe("v3code-mcp helpers", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("clamps the send_chat timeout_ms onto the schema range", () => {
    expect(clampV3CodeTurnTimeout(1000)).toBe(1000);
    expect(clampV3CodeTurnTimeout(1_000_000)).toBe(600_000);
    expect(clampV3CodeTurnTimeout(0)).toBe(1);
    expect(clampV3CodeTurnTimeout(1234.9)).toBe(1234);
    expect(clampV3CodeTurnTimeout(Number.NaN)).toBe(600_000);
  });

  it("waits until a live endpoint descriptor lists the sandbox", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hek-v3-home-"));
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "hek-v3-sandbox-"));
    dirs.push(home, sandbox);
    const endpoints = path.join(home, ".v3code", "endpoints");
    fs.mkdirSync(endpoints, { recursive: true });
    const descriptor = (workspaces: string[], pid = process.pid) =>
      JSON.stringify({ url: "http://127.0.0.1:1/mcp", pid, instanceId: "test", workspaces });

    // Not listed yet → false at the deadline.
    fs.writeFileSync(path.join(endpoints, "release-1.json"), descriptor(["/somewhere/else"]));
    await expect(waitForV3CodeWorkspace(sandbox, { home, timeoutMs: 60, pollMs: 10 })).resolves.toBe(false);

    // Listed by a dead pid → still false.
    fs.writeFileSync(path.join(endpoints, "release-1.json"), descriptor([sandbox], 2 ** 22 - 1));
    await expect(waitForV3CodeWorkspace(sandbox, { home, timeoutMs: 60, pollMs: 10 })).resolves.toBe(false);

    // Listed by this (live) process, written while polling → true.
    const pending = waitForV3CodeWorkspace(sandbox, { home, timeoutMs: 2000, pollMs: 10 });
    setTimeout(() => fs.writeFileSync(path.join(endpoints, "release-1.json"), descriptor([sandbox])), 30);
    await expect(pending).resolves.toBe(true);
  });
});
