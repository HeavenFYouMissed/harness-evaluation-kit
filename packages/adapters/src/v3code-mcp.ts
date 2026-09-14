import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AdapterContext, AdapterResult, HarnessAdapter } from "./types.ts";
import { normalizeV3Chat, parseV3ChatHeader } from "./normalize.ts";

const DEFAULT_BIN = "/Applications/V3Code.app/Contents/MacOS/V3Code";
const DEFAULT_BRIDGE =
  "/Applications/V3Code.app/Contents/Resources/app/.v3code/mcp/v3code-mcp-bridge.mjs";
const DEFAULT_APP_ROOT = "/Applications/V3Code.app/Contents/Resources/app";
const PERMISSION_MODE = "auto_approve";

/** send_chat's schema allows timeout_ms 1..600000; V3Code additionally raises anything below 5s to 5s. */
const V3CODE_MAX_TURN_MS = 600_000;
const V3CODE_MIN_EFFECTIVE_TURN_MS = 5_000;
/** Slack on top of the turn deadline for the MCP request itself (the SDK default is only 60s). */
const MCP_REQUEST_SLACK_MS = 30_000;
/** How long to wait for the editor to publish the sandbox in its endpoint descriptor after opening it. */
const DEFAULT_OPEN_TIMEOUT_MS = 20_000;
const OPEN_POLL_MS = 250;
/** Fallback spawn settle for editors whose endpoint descriptor does not list `workspaces`. */
const OPEN_SETTLE_MS = 1_500;

/** Turn outcome reported in the send_chat transcript header. */
export type V3CodeTurnStatus = "completed" | "awaiting_user" | "error" | "timeout";

export interface V3CodeToolCallResult {
  /** Unwrapped send_chat payload: the markdown transcript (send_chat has no JSON form). */
  send: unknown;
  /** Unwrapped get_chat(format:"json") snapshot; undefined when the follow-up read failed. */
  chat: unknown;
  /** Session resource URI parsed from the send_chat header. */
  threadId?: string;
  /** Turn status parsed from the send_chat header. */
  sendStatus?: V3CodeTurnStatus | string;
  /** Model label parsed from the send_chat header, e.g. "openai/gpt-5". */
  sendModel?: string;
  /** MCP-level `isError` of the send_chat result (V3Code sets it exactly when status is "error"). */
  sendIsError?: boolean;
}

export interface V3CodeMcpDeps {
  probe?: () => Promise<{ ok: boolean; reason?: string }>;
  openWorkspace?: (sandbox: string) => Promise<void>;
  callTools?: (input: {
    sandbox: string;
    prompt: string;
    timeoutMs: number;
  }) => Promise<V3CodeToolCallResult>;
  /** cancel_chat for a turn that is still running when stop() is called (timeout / awaiting_user). */
  cancelTool?: (threadId: string | undefined, input: { sandbox: string }) => Promise<unknown>;
}

interface LiveTurn {
  threadId?: string;
  reason: "timeout" | "awaiting_user" | "transport-timeout";
}

export function createV3CodeMcpAdapter(deps: V3CodeMcpDeps = {}): HarnessAdapter {
  // Turns that may still be running inside the editor, keyed by sandbox root; drained by stop().
  const liveTurns = new Map<string, LiveTurn>();

  return {
    id: "v3code-mcp",
    harnessClass: "ide-lsp",
    async run(ctx): Promise<AdapterResult> {
      const root = ctx.sandbox.root;
      liveTurns.delete(root);
      if (process.env.HEK_LIVE !== "1" && !deps.probe && !deps.callTools) {
        return {
          status: "blocked",
          blockedReason: "pass --live to drive the running V3Code editor (refuses to hijack a session by default).",
          permissionMode: PERMISSION_MODE,
        };
      }
      const probe = deps.probe ?? probeV3Code;
      const health = await probe();
      if (!health.ok) {
        return {
          status: "blocked",
          blockedReason: health.reason ?? "V3Code MCP is not available",
          permissionMode: PERMISSION_MODE,
        };
      }

      const open = deps.openWorkspace ?? openV3CodeWorkspace;
      try {
        await open(root);
      } catch (error) {
        return {
          status: "error",
          error: `failed to open V3Code on the sandbox: ${errorMessage(error)}`,
          permissionMode: PERMISSION_MODE,
        };
      }

      const call = deps.callTools ?? callV3CodeTools;
      let raw: V3CodeToolCallResult;
      try {
        raw = await call({ sandbox: root, prompt: ctx.task.prompt, timeoutMs: ctx.task.timeoutMs });
      } catch (error) {
        const message = errorMessage(error);
        if (/timeout|timed out/i.test(message)) {
          // The MCP request died before send_chat reported back, so the editor's turn may still be
          // running. We never learned the thread id; cancel_chat then targets the sandbox's open chat.
          liveTurns.set(root, { reason: "transport-timeout" });
          return { status: "timeout", error: message, permissionMode: PERMISSION_MODE };
        }
        return { status: "error", error: message, permissionMode: PERMISSION_MODE };
      }

      return interpretTurn(raw, ctx, liveTurns);
    },
    async stop(ctx): Promise<void> {
      const live = liveTurns.get(ctx.sandbox.root);
      liveTurns.delete(ctx.sandbox.root);
      if (!live) return;
      // When the tool calls are injected (tests), never fall back to the real bridge for cancellation.
      const cancel = deps.cancelTool ?? (deps.callTools ? undefined : cancelV3CodeChat);
      if (!cancel) return;
      try {
        await cancel(live.threadId, { sandbox: ctx.sandbox.root });
      } catch {
        // stop() must never throw: the sandbox is torn down regardless of whether the abort landed.
      }
    },
  };
}

/**
 * Map a finished send_chat/get_chat exchange onto an AdapterResult.
 *
 * | send_chat status | AdapterResult.status | notes                                              |
 * | ---------------- | -------------------- | -------------------------------------------------- |
 * | completed        | (unset → tests run)  | normal result                                      |
 * | timeout          | "timeout"            | turn still running → stop() calls cancel_chat      |
 * | awaiting_user    | "error"              | turn paused → stop() calls cancel_chat             |
 * | error            | "error"              | first non-header line as the error                 |
 * | (no header)      | "error" when the MCP result has isError; otherwise treated as completed    |
 * |                  |                      | with meta.sendStatus "unknown"                     |
 */
function interpretTurn(raw: V3CodeToolCallResult, ctx: AdapterContext, liveTurns: Map<string, LiveTurn>): AdapterResult {
  const header = parseV3ChatHeader(raw.send);
  const fromChat = normalizeV3Chat(raw.chat);
  const fromSend = normalizeV3Chat(raw.send);
  const threadId = raw.threadId ?? header.threadId ?? fromChat.threadId ?? undefined;
  const sendStatus = raw.sendStatus ?? header.status ?? (raw.sendIsError ? "error" : undefined);
  const model = pickModel(raw.sendModel ?? header.model, fromChat.model, fromSend.model, ctx.model) ?? null;

  const base: AdapterResult = {
    model,
    transcript: fromChat.transcript.length ? fromChat.transcript : fromSend.transcript,
    toolCalls: fromChat.toolCalls.length ? fromChat.toolCalls : fromSend.toolCalls,
    permissionMode: PERMISSION_MODE,
    meta: compact({
      threadId,
      sendStatus: sendStatus ?? "unknown",
      model: model ?? undefined,
      running: fromChat.running ?? undefined,
    }),
  };
  const detail = firstLine(header.body);

  switch (sendStatus) {
    case "completed":
      return base;
    case "timeout":
      // V3Code aborted the turn at its deadline, but the abort is asynchronous; stop() confirms it.
      liveTurns.set(ctx.sandbox.root, { threadId, reason: "timeout" });
      return {
        ...base,
        status: "timeout",
        error: `V3Code turn timed out after ${clampV3CodeTurnTimeout(ctx.task.timeoutMs)}ms`,
      };
    case "awaiting_user":
      // "error", not "partial": with auto_approve only a non-tool prompt (elicitation / question)
      // can pause the turn, so the harness never finished and running the task's tests would
      // measure an interrupted agent rather than the model. The evaluator reserves "partial" for
      // runs whose tests were skipped, so an explicit error keeps the two apart. The turn is still
      // pending in the editor; stop() aborts it.
      liveTurns.set(ctx.sandbox.root, { threadId, reason: "awaiting_user" });
      return {
        ...base,
        status: "error",
        error: "V3Code turn paused for user input despite auto_approve",
      };
    case "error": {
      // With a header the turn ran and failed; without one the send_chat call itself was rejected
      // (e.g. the tool is not exposed) and the MCP result only carried isError.
      const prefix = header.status ? "V3Code turn failed" : "V3Code send_chat failed";
      return { ...base, status: "error", error: detail ? `${prefix}: ${detail}` : prefix };
    }
    default:
      // No recognizable header and no MCP error: the contract drifted. Let the tests run anyway;
      // meta.sendStatus "unknown" flags the run for inspection.
      return base;
  }
}

/** Clamp a task deadline onto send_chat's timeout_ms schema (integer, 1..600000). */
export function clampV3CodeTurnTimeout(timeoutMs: number): number {
  const ms = Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : V3CODE_MAX_TURN_MS;
  return Math.max(1, Math.min(ms, V3CODE_MAX_TURN_MS));
}

function pickModel(...candidates: Array<string | null | undefined>): string | undefined {
  // V3Code reports "unknown" when its settings are not ready yet; treat that as missing.
  return candidates.find((value) => typeof value === "string" && value.trim() && value !== "unknown") ?? undefined;
}

function firstLine(body: string): string | undefined {
  const line = body
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

function compact(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const v3codeMcpAdapter = createV3CodeMcpAdapter();

/** One `~/.v3code/endpoints/<instanceId>.json` descriptor (one per running editor process). */
export interface V3CodeEndpoint {
  url?: string;
  port?: number;
  pid?: number;
  instanceId?: string;
  name?: string;
  channel?: string;
  release?: string;
  appRoot?: string;
  /** Workspace roots of the editor's primary (most recently registered) window. */
  workspaces?: string[];
  startedAt?: string;
  updatedAt?: string;
}

export function readLiveEndpoints(home = os.homedir()): V3CodeEndpoint[] {
  const dir = path.join(home, ".v3code", "endpoints");
  const files: string[] = [];
  if (fs.existsSync(dir)) {
    files.push(...fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => path.join(dir, name)));
  }
  const legacy = path.join(home, ".v3code", "endpoint.json");
  if (fs.existsSync(legacy)) files.push(legacy);
  return files.flatMap((file) => {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      return parsed && typeof parsed === "object" ? [parsed as V3CodeEndpoint] : [];
    } catch {
      return [];
    }
  });
}

export async function probeV3Code(): Promise<{ ok: boolean; reason?: string }> {
  const bin = process.env.V3CODE_BIN ?? DEFAULT_BIN;
  const bridge = process.env.V3CODE_MCP_BRIDGE ?? DEFAULT_BRIDGE;
  if (!fs.existsSync(bin)) {
    return { ok: false, reason: `V3Code binary missing: ${bin}` };
  }
  if (!fs.existsSync(bridge)) {
    return { ok: false, reason: `V3Code MCP bridge missing: ${bridge}` };
  }
  const live = readLiveEndpoints().filter((item) => item.pid && isLivePid(item.pid));
  if (!live.length) {
    return {
      ok: false,
      reason: "V3Code is not running (no live ~/.v3code/endpoints). Start the editor, then rerun.",
    };
  }
  return { ok: true };
}

function isLivePid(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Open the sandbox in the running editor. The editor adopts the folder as a new window and
 * re-publishes its endpoint descriptor with the sandbox in `workspaces`; the stdio bridge routes
 * `V3CODE_MCP_WORKSPACE` on that list, so we wait for it (instead of a blind settle) — it also
 * guarantees the sandbox window is the one that serves send_chat.
 */
export async function openV3CodeWorkspace(
  sandbox: string,
  options: { timeoutMs?: number; pollMs?: number; home?: string } = {},
): Promise<void> {
  const bin = process.env.V3CODE_BIN ?? DEFAULT_BIN;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, [sandbox], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
  const listed = await waitForV3CodeWorkspace(sandbox, options);
  // Editors that predate `workspaces` in the descriptor never list it: keep the spawn settle for them.
  if (!listed) await sleep(OPEN_SETTLE_MS);
}

/** Poll the endpoint registry until a live editor lists `sandbox` as a workspace root. */
export async function waitForV3CodeWorkspace(
  sandbox: string,
  options: { timeoutMs?: number; pollMs?: number; home?: string } = {},
): Promise<boolean> {
  const envTimeout = Number(process.env.V3CODE_OPEN_TIMEOUT_MS);
  const timeoutMs = options.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_OPEN_TIMEOUT_MS);
  const pollMs = options.pollMs ?? OPEN_POLL_MS;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (endpointListsWorkspace(readLiveEndpoints(options.home), sandbox)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await sleep(Math.min(pollMs, remaining));
  }
}

function endpointListsWorkspace(endpoints: V3CodeEndpoint[], sandbox: string): boolean {
  const wanted = canonicalPath(sandbox);
  return endpoints.some(
    (endpoint) =>
      endpoint.pid !== undefined &&
      isLivePid(endpoint.pid) &&
      Array.isArray(endpoint.workspaces) &&
      endpoint.workspaces.some((root) => typeof root === "string" && canonicalPath(root) === wanted),
  );
}

function canonicalPath(value: string): string {
  let resolved = path.resolve(value);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // Not on disk (yet): compare the lexical path.
  }
  return resolved.replace(/[\\/]+$/, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Drive one turn: send_chat(new_thread, auto_approve) → parse the transcript header for
 * `{ threadId, model, status }` → get_chat(thread_id, format:"json") for the structured snapshot.
 */
export async function callV3CodeTools(input: {
  sandbox: string;
  prompt: string;
  timeoutMs: number;
}): Promise<V3CodeToolCallResult> {
  const turnTimeoutMs = clampV3CodeTurnTimeout(input.timeoutMs);
  return withV3CodeClient(input.sandbox, async (client) => {
    const sendResult = await client.callTool(
      {
        name: "send_chat",
        arguments: {
          message: input.prompt,
          new_thread: true,
          auto_approve: true,
          timeout_ms: turnTimeoutMs,
        },
      },
      undefined,
      // The editor owns the deadline (and raises it to >= 5s); the MCP request must outlive it.
      { timeout: Math.max(turnTimeoutMs, V3CODE_MIN_EFFECTIVE_TURN_MS) + MCP_REQUEST_SLACK_MS },
    );
    const send = unwrapTool(sendResult);
    const header = parseV3ChatHeader(send);

    let chat: unknown;
    try {
      const chatResult = await client.callTool({
        name: "get_chat",
        arguments: { ...(header.threadId ? { thread_id: header.threadId } : {}), format: "json" },
      });
      chat = unwrapTool(chatResult);
    } catch {
      chat = undefined; // the caller falls back to the send_chat markdown transcript
    }

    return {
      send,
      chat,
      threadId: header.threadId,
      sendStatus: header.status,
      sendModel: header.model,
      sendIsError: isToolError(sendResult),
    };
  });
}

/** Abort a running turn. Without a thread id V3Code targets the sandbox window's open chat. */
export async function cancelV3CodeChat(threadId: string | undefined, input: { sandbox: string }): Promise<unknown> {
  return withV3CodeClient(input.sandbox, async (client) => {
    const result = await client.callTool({
      name: "cancel_chat",
      arguments: threadId ? { thread_id: threadId } : {},
    });
    return unwrapTool(result);
  });
}

async function withV3CodeClient<T>(sandbox: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const bin = process.env.V3CODE_BIN ?? DEFAULT_BIN;
  const bridge = process.env.V3CODE_MCP_BRIDGE ?? DEFAULT_BRIDGE;
  const transport = new StdioClientTransport({
    command: bin,
    args: [bridge],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      V3CODE_MCP_PREFERRED_APP_ROOT: process.env.V3CODE_MCP_PREFERRED_APP_ROOT ?? DEFAULT_APP_ROOT,
      V3CODE_MCP_WORKSPACE: sandbox,
    },
  });
  const client = new Client({ name: "hek", version: "0.1.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

function isToolError(result: unknown): boolean {
  return Boolean(result && typeof result === "object" && (result as { isError?: unknown }).isError === true);
}

function unwrapTool(result: unknown): unknown {
  const record = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const content = record.content;
  if (Array.isArray(content)) {
    const texts = content
      .map((block) => {
        const item = block && typeof block === "object" ? (block as Record<string, unknown>) : {};
        return typeof item.text === "string" ? item.text : "";
      })
      .filter(Boolean);
    if (texts.length === 1) {
      try {
        return JSON.parse(texts[0]);
      } catch {
        return texts[0];
      }
    }
    if (texts.length) return texts.join("\n");
  }
  return result;
}
