import type { NormalizedRun } from "@hek/core";

type Normalized = Pick<NormalizedRun, "transcript" | "toolCalls" | "model">;
type ToolCall = NormalizedRun["toolCalls"][number];

export interface V3ChatNormalized extends Normalized {
  /** Session resource URI of the thread (get_chat json `threadId` or the transcript header). */
  threadId?: string | null;
  /** get_chat json `running`: "LLM" | "tool" | "awaiting_user" | "idle" | null (no turn live). */
  running?: string | null;
}

/** Parsed "# V3Code chat (thread <uri> · model <label> · status <status>)" transcript header. */
export interface V3ChatHeader {
  threadId?: string;
  model?: string;
  /** send_chat: completed | awaiting_user | error | timeout. get_chat markdown: live:running | live:idle. */
  status?: string;
  /** Everything after the header line, trimmed (the whole text when there is no header). */
  body: string;
}

const V3_CHAT_HEADER_LINE_RE = /^#\s*V3Code chat\b/;
const V3_CHAT_HEADER_RE = /\(thread (\S+) · model (.*?) · status ([a-z_:]+)\)/;
// Same status-only fallback V3Code's own scripts/harness/run-evals.mjs uses.
const V3_CHAT_STATUS_RE = /·\s*status\s+([a-z_:]+)\)/;

/**
 * Parse the header line V3Code prepends to every send_chat / get_chat(markdown) transcript.
 * send_chat has no JSON form: this header is the only place the thread id and turn status live.
 */
export function parseV3ChatHeader(text: unknown): V3ChatHeader {
  if (typeof text !== "string") return { body: "" };
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => V3_CHAT_HEADER_LINE_RE.test(line));
  if (index === -1) return { body: text.trim() };
  const header = lines[index] ?? "";
  const body = lines
    .slice(index + 1)
    .join("\n")
    .trim();
  const match = header.match(V3_CHAT_HEADER_RE);
  if (match) {
    return { threadId: match[1], model: match[2]?.trim() || undefined, status: match[3], body };
  }
  return { status: header.match(V3_CHAT_STATUS_RE)?.[1], body };
}

/** get_chat(json) ChatSnapshotTool.type → normalized tool status. */
const V3_TOOL_TYPE_STATUS: Record<string, string> = {
  success: "completed",
  tool_request: "pending",
  rejected: "rejected",
};

/** Markdown transcript "[tool:<id>] <StateName> — <message>" state names → normalized tool status. */
const V3_TOOL_STATE_STATUS: Record<string, string> = {
  Completed: "completed",
  Cancelled: "rejected",
  Incomplete: "pending",
  Streaming: "running",
  Executing: "running",
  WaitingForConfirmation: "pending",
  WaitingForPostApproval: "pending",
};

/**
 * Normalize a V3Code chat payload. Accepts the get_chat(format:"json") snapshot
 * `{ threadId, model, running, messages[], partial }` — where each message is
 * `{ role, content, thinking?, tools[] }` and every tool call is its own role:"tool" message —
 * or the markdown transcript returned by send_chat / get_chat(format:"markdown").
 */
export function normalizeV3Chat(raw: unknown): V3ChatNormalized {
  if (typeof raw === "string") return normalizeV3Markdown(raw);

  const payload = asRecord(raw);
  const model = stringish(payload.model) ?? null;
  const threadId = stringish(payload.threadId) ?? null;
  const running = typeof payload.running === "string" ? payload.running : null;
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const transcript: NormalizedRun["transcript"] = [];
  const toolCalls: NormalizedRun["toolCalls"] = [];

  for (const message of messages) {
    const item = asRecord(message);
    const role = stringish(item.role) ?? stringish(item.type) ?? "message";
    // Reasoning is flushed before the content it produced, so keep that order in the transcript.
    const thinking = stringish(item.thinking);
    if (thinking) transcript.push({ type: "thinking", text: thinking, raw: item });
    const text = extractText(item);
    if (text) transcript.push({ type: role, text, raw: item });
    const tools = item.toolCalls ?? item.tool_calls ?? item.tools;
    if (Array.isArray(tools) && tools.length) {
      const names: string[] = [];
      for (const tool of tools) {
        const call = normalizeV3Tool(tool);
        toolCalls.push(call);
        names.push(call.name);
      }
      // role:"tool" messages carry no content; record the call itself so transcript order survives.
      if (!text) transcript.push({ type: "tool", text: names.join(", "), raw: item });
    }
  }

  // A turn that is still streaming (e.g. read after a timeout) exposes its unflushed output here.
  const partial = asRecord(payload.partial);
  const partialThinking = stringish(partial.thinking);
  if (partialThinking) {
    transcript.push({ type: "thinking", text: partialThinking, raw: { partial: true, thinking: partialThinking } });
  }
  const partialContent = stringish(partial.content);
  if (partialContent) {
    transcript.push({ type: "assistant", text: partialContent, raw: { partial: true, content: partialContent } });
  }

  return { transcript, toolCalls, model, threadId, running };
}

function normalizeV3Tool(tool: unknown): ToolCall {
  const record = asRecord(tool);
  const type = stringish(record.type);
  return {
    name: stringish(record.name) ?? stringish(record.tool) ?? "tool",
    status: stringish(record.status) ?? (type ? V3_TOOL_TYPE_STATUS[type] ?? type : "completed"),
    args: record.params ?? record.args ?? record.arguments,
    result: record.result === "" ? undefined : record.result,
  };
}

const V3_MARKDOWN_BLOCK_RE = /^\[(assistant|thinking|user|tool:([^\]]+))\] ?(.*)$/;

/**
 * Parse the markdown transcript V3Code returns from send_chat: a header line followed by
 * "[assistant] …", "[thinking] …" and "[tool:<id>] <State> — <message>" blocks (each may span lines).
 * Used when the get_chat(json) snapshot is unavailable.
 */
function normalizeV3Markdown(text: string): V3ChatNormalized {
  const header = parseV3ChatHeader(text);
  const transcript: NormalizedRun["transcript"] = [];
  const toolCalls: NormalizedRun["toolCalls"] = [];
  let current: { type: string; name?: string; lines: string[] } | undefined;

  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    if (current.type === "tool") {
      const name = current.name ?? "tool";
      const [state, ...rest] = body.split(" — ");
      const stateName = state?.trim();
      toolCalls.push({
        name,
        status: stateName ? V3_TOOL_STATE_STATUS[stateName] ?? stateName : undefined,
        result: rest.length ? rest.join(" — ").trim() : undefined,
      });
      transcript.push({ type: "tool", text: name, raw: { line: body } });
    } else if (body) {
      transcript.push({ type: current.type, text: body });
    }
    current = undefined;
  };

  for (const line of header.body.split(/\r?\n/)) {
    const match = line.match(V3_MARKDOWN_BLOCK_RE);
    if (match) {
      flush();
      const tag = match[1] ?? "assistant";
      current = tag.startsWith("tool:")
        ? { type: "tool", name: match[2], lines: [match[3] ?? ""] }
        : { type: tag, lines: [match[3] ?? ""] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();

  if (!transcript.length && header.body) transcript.push({ type: "assistant", text: header.body });

  return {
    transcript,
    toolCalls,
    model: header.model ?? null,
    threadId: header.threadId ?? null,
    running: null,
  };
}

/**
 * Normalize the SDKMessage stream from `run.stream()` (@cursor/sdk).
 * - `assistant` → `{ message: { content: [{ type: "text", text }] } }` becomes transcript text.
 * - `tool_call` / `tool_use` / `tool_result` → one tool call per call id (started + completed
 *   envelopes for the same id are merged), best effort across the flat `{ name, args, result }`
 *   and nested `{ tool_call: { <toolName>: { args, result } } }` shapes.
 * - `system` / `result` are lifecycle envelopes: skipped, except that they may name the model.
 */
export function normalizeCursorEvents(events: unknown[]): Normalized {
  const transcript: NormalizedRun["transcript"] = [];
  const toolCalls: NormalizedRun["toolCalls"] = [];
  const callIndexById = new Map<string, number>();
  let model: string | null = null;

  for (const event of events) {
    const item = asRecord(event);
    const type = stringish(item.type) ?? "event";
    model = model ?? stringish(item.model) ?? stringish(asRecord(item.message).model) ?? null;

    if (type === "assistant") {
      const text = extractText(item.message ?? item);
      if (text) transcript.push({ type, text, raw: item });
      continue;
    }
    if (type === "tool_call" || type === "tool_use" || type === "tool_result") {
      const { id, call } = normalizeCursorToolCall(item);
      const existing = id ? callIndexById.get(id) : undefined;
      if (existing !== undefined) {
        const previous = toolCalls[existing]!;
        toolCalls[existing] = {
          name: previous.name === "tool" ? call.name : previous.name,
          status: call.status ?? previous.status,
          args: previous.args ?? call.args,
          result: call.result ?? previous.result,
        };
        continue;
      }
      if (id) callIndexById.set(id, toolCalls.length);
      toolCalls.push(call);
      transcript.push({ type: "tool_call", text: call.name, raw: item });
      continue;
    }
    if (type === "system" || type === "result") continue;

    // user / thinking / other typed events: text may sit on the event or on its nested message.
    const text = extractText(item) ?? extractText(item.message);
    if (text) transcript.push({ type, text, raw: item });
  }

  return { transcript, toolCalls, model };
}

function normalizeCursorToolCall(item: Record<string, unknown>): { id?: string; call: ToolCall } {
  const nested = asRecord(item.tool_call ?? item.toolCall ?? item.tool);
  let name =
    stringish(item.name) ??
    stringish(item.tool) ??
    stringish(item.toolName) ??
    stringish(item.tool_name) ??
    stringish(nested.name);
  let payload = nested;
  if (!name) {
    // CLI-style envelope: { tool_call: { readToolCall: { args, result } } } — the single key is the tool.
    const keys = Object.keys(nested);
    const only = keys.length === 1 ? keys[0] : undefined;
    if (only && nested[only] && typeof nested[only] === "object") {
      name = only;
      payload = asRecord(nested[only]);
    }
  }
  const status = stringish(item.status) ?? stringish(item.subtype) ?? stringish(payload.status);
  const args = item.args ?? item.arguments ?? item.input ?? payload.args ?? payload.arguments ?? payload.input;
  const result = item.result ?? item.output ?? payload.result ?? payload.output;
  const id =
    stringish(item.call_id) ??
    stringish(item.callId) ??
    stringish(item.tool_call_id) ??
    stringish(item.toolCallId) ??
    stringish(item.id);
  return { id, call: { name: name ?? "tool", status, args, result } };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringish(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function extractText(value: unknown): string | undefined {
  const record = asRecord(value);
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  if (Array.isArray(record.content)) {
    return record.content
      .map((block) => {
        const item = asRecord(block);
        return typeof item.text === "string" ? item.text : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof record.result === "string") return record.result;
  return undefined;
}
