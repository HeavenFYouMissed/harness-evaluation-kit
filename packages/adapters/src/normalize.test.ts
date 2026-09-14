import { describe, expect, it } from "vitest";
import { normalizeCursorEvents, normalizeV3Chat } from "./normalize.ts";

describe("normalizeV3Chat", () => {
  it("extracts model, text, and tool calls", () => {
    const out = normalizeV3Chat({
      model: "grok-4.6",
      messages: [
        { role: "assistant", text: "I will fix add.ts", toolCalls: [{ name: "edit", status: "completed" }] },
      ],
    });
    expect(out.model).toBe("grok-4.6");
    expect(out.transcript[0]?.text).toContain("fix add.ts");
    expect(out.toolCalls[0]?.name).toBe("edit");
  });

  it("normalizes the get_chat(json) ChatSnapshot contract", () => {
    const out = normalizeV3Chat({
      threadId: "vscode-chat-session://local/abc",
      model: "anthropic/claude-sonnet-4",
      running: null,
      messages: [
        { role: "user", content: "fix it", tools: [] },
        { role: "assistant", content: "Reading the file.", thinking: "Probably an off-by-one.", tools: [] },
        {
          role: "tool",
          content: "",
          tools: [{ name: "read_file", type: "success", params: { path: "src/add.ts" }, result: "export ..." }],
        },
        {
          role: "tool",
          content: "",
          tools: [{ name: "run_terminal", type: "rejected", params: { command: "rm -rf /" }, result: "" }],
        },
        {
          role: "tool",
          content: "",
          tools: [{ name: "edit_file", type: "tool_request", params: { path: "src/add.ts" }, result: "" }],
        },
        { role: "assistant", content: "Done.", tools: [] },
      ],
      partial: {},
    });
    expect(out.model).toBe("anthropic/claude-sonnet-4");
    expect(out.threadId).toBe("vscode-chat-session://local/abc");
    expect(out.running).toBeNull();
    expect(out.transcript.map((event) => [event.type, event.text])).toEqual([
      ["user", "fix it"],
      ["thinking", "Probably an off-by-one."],
      ["assistant", "Reading the file."],
      ["tool", "read_file"],
      ["tool", "run_terminal"],
      ["tool", "edit_file"],
      ["assistant", "Done."],
    ]);
    // thinking is also kept verbatim on the raw assistant message
    expect(out.transcript[2]?.raw).toMatchObject({ thinking: "Probably an off-by-one." });
    expect(out.toolCalls).toEqual([
      { name: "read_file", status: "completed", args: { path: "src/add.ts" }, result: "export ..." },
      { name: "run_terminal", status: "rejected", args: { command: "rm -rf /" }, result: undefined },
      { name: "edit_file", status: "pending", args: { path: "src/add.ts" }, result: undefined },
    ]);
  });

  it("keeps the partial output of a still-running turn and surfaces `running`", () => {
    const out = normalizeV3Chat({
      threadId: "t",
      model: "m",
      running: "tool",
      messages: [{ role: "user", content: "fix it", tools: [] }],
      partial: { thinking: "hmm", content: "Half a sentence" },
    });
    expect(out.running).toBe("tool");
    expect(out.transcript.slice(1)).toEqual([
      { type: "thinking", text: "hmm", raw: { partial: true, thinking: "hmm" } },
      { type: "assistant", text: "Half a sentence", raw: { partial: true, content: "Half a sentence" } },
    ]);
  });

  it("returns an empty result for the get_chat(json) error envelope", () => {
    const out = normalizeV3Chat({ status: "error", message: "no chat session to read." });
    expect(out.transcript).toEqual([]);
    expect(out.toolCalls).toEqual([]);
    expect(out.model).toBeNull();
  });

  it("parses a send_chat markdown transcript into typed events", () => {
    const out = normalizeV3Chat(
      [
        "# V3Code chat (thread vscode-chat-session://local/abc · model openai/gpt-5 · status completed)",
        "",
        "[thinking] Look first.",
        "",
        "[tool:read_file] Completed — Read src/add.ts",
        "",
        "[tool:edit_file] Cancelled",
        "",
        "[assistant] Fixed it.",
      ].join("\n"),
    );
    expect(out.model).toBe("openai/gpt-5");
    expect(out.threadId).toBe("vscode-chat-session://local/abc");
    expect(out.transcript.map((event) => [event.type, event.text])).toEqual([
      ["thinking", "Look first."],
      ["tool", "read_file"],
      ["tool", "edit_file"],
      ["assistant", "Fixed it."],
    ]);
    expect(out.toolCalls).toEqual([
      { name: "read_file", status: "completed", result: "Read src/add.ts" },
      { name: "edit_file", status: "rejected", result: undefined },
    ]);
  });

  it("treats headerless, tag-less text as a single assistant event", () => {
    const out = normalizeV3Chat("plain reply");
    expect(out.transcript).toEqual([{ type: "assistant", text: "plain reply" }]);
    expect(out.model).toBeNull();
  });
});

describe("normalizeCursorEvents", () => {
  it("maps SDK stream events", () => {
    const out = normalizeCursorEvents([
      { type: "assistant", message: { content: [{ type: "text", text: "done" }] } },
      { type: "tool_call", name: "write", status: "completed", args: { path: "src/add.js" } },
    ]);
    expect(out.transcript.some((event) => event.text === "done")).toBe(true);
    expect(out.toolCalls[0]?.name).toBe("write");
  });

  it("merges started/completed tool_call envelopes by call id and reads nested CLI shapes", () => {
    const out = normalizeCursorEvents([
      { type: "tool_call", subtype: "started", call_id: "c1", tool_call: { readToolCall: { args: { path: "a.ts" } } } },
      { type: "tool_call", subtype: "completed", call_id: "c1", tool_call: { readToolCall: { args: { path: "a.ts" }, result: "contents" } } },
      { type: "tool_call", subtype: "started", call_id: "c2", tool_call: { shellToolCall: { args: { command: "npm test" } } } },
    ]);
    expect(out.toolCalls).toEqual([
      { name: "readToolCall", status: "completed", args: { path: "a.ts" }, result: "contents" },
      { name: "shellToolCall", status: "started", args: { command: "npm test" }, result: undefined },
    ]);
    expect(out.transcript.map((event) => event.text)).toEqual(["readToolCall", "shellToolCall"]);
  });

  it("ignores system/result envelopes but picks the model up from them", () => {
    const out = normalizeCursorEvents([
      { type: "system", subtype: "init", model: "composer-2.5", cwd: "/tmp" },
      { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } },
      { type: "result", subtype: "success", result: "hi", duration_ms: 10 },
    ]);
    expect(out.model).toBe("composer-2.5");
    expect(out.transcript).toEqual([
      { type: "assistant", text: "hi", raw: { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } } },
    ]);
  });

  it("keeps other typed events (thinking, user) when they carry text", () => {
    const out = normalizeCursorEvents([
      { type: "user", message: { content: [{ type: "text", text: "fix it" }] } },
      { type: "thinking", text: "considering" },
    ]);
    expect(out.transcript.map((event) => [event.type, event.text])).toEqual([
      ["user", "fix it"],
      ["thinking", "considering"],
    ]);
  });
});
