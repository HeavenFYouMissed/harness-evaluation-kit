# Research (2026-09-13)

HEK compares **harnesses**, not models in isolation. v0 answers: same tasks, does a model do better in V3Code than in Cursor’s official agent loop?

## Drive surfaces (do not scrape GUIs)

| Harness | Class | Official surface | Notes |
| --- | --- | --- | --- |
| V3Code | IDE + LSP | MCP stdio bridge + `send_chat` / `get_chat` | Live editor agent. Requires a running V3Code. Bridge: `/Applications/V3Code.app/Contents/Resources/app/.v3code/mcp/v3code-mcp-bridge.mjs`. Source of truth: `/Users/daniel/dev/coworkv3/worktrees/v3code-editor-next-20260912`. |
| Cursor SDK | Agent SDK | `@cursor/sdk` `Agent.create` / `run.stream` | Documented eval API: https://cursor.com/docs/evals (retrieved 2026-09-13). Not the Cursor IDE chrome. |
| mock | fixture | in-repo solutions | Deterministic CI path. |

`run_subagent` on V3Code is read-only. It is not a coding-eval path.

## Not in v0 (different harness class)

- Aider (`--yes-always --message`, Apache-2.0) — https://aider.chat/docs/scripting.html
- Codex CLI `codex exec --json`
- Claude Code print/headless
- OpenHands `--headless --json` (always-approve; needs outer isolation)
- Harbor / Inspect / SWE-bench runners — useful datasets, not this kit’s runtime

## Isolation

Git worktree/temp copy first. Optional Docker later. No Electron window automation. No unpublished API reverse engineering.

## Licenses checked

- HEK: MIT
- SWE-bench repo: MIT (importer later; gold patches must not enter prompts)
- `@modelcontextprotocol/sdk`: MIT
- Harbor: Apache-2.0 (not vendored)

## V3Code MCP contract (verified 2026-09-13 against mcpExposeContribution.ts)

Source: `src/vs/workbench/contrib/void/browser/mcpExposeContribution.ts` (send/read/cancel), `common/mcpExpose/mcpExposeTypes.ts` (endpoint descriptor), `.v3code/mcp/v3code-mcp-bridge.mjs` (stdio bridge). HEK's client is `packages/adapters/src/v3code-mcp.ts`; header/snapshot parsing is `normalize.ts`.

### Tool schemas

| Tool | Arguments | Result text |
| --- | --- | --- |
| `send_chat` | `message: string` (required); `thread_id?: string` (session resource URI from a prior header; ignored when `new_thread`); `new_thread?: boolean` (default `false`); `timeout_ms?: integer 1..600000` (default `180000`); `auto_approve?: boolean` (default `false`). `additionalProperties: false`. | Markdown transcript: header line, then `[assistant] …`, `[thinking] …`, `[tool:<toolId>] <State> — <message>` blocks (states: `Streaming`, `WaitingForConfirmation`, `Executing`, `WaitingForPostApproval`, `Completed`, `Cancelled`; serialized parts: `Completed` / `Incomplete`). No JSON form. |
| `get_chat` | `thread_id?: string`; `format?: "json" \| "markdown"` (default `markdown`). | `json` → the `ChatSnapshot` below. `markdown` → header with status `live:running` / `live:idle`, `[user] …` + response blocks per request, `[streaming-now]` tail while a turn runs. Unknown thread → `{"status":"error","message":…}` (json) or plain text. |
| `cancel_chat` | `thread_id?: string` (defaults to the open sidebar chat). | `{"status":"ok"}` or `{"status":"error","message":…}` when there is no such thread. |

### Header and status set

Every `send_chat` / `get_chat(markdown)` transcript starts with

```text
# V3Code chat (thread <session-resource-uri> · model <providerName>/<modelName> · status <status>)
```

`ChatTurnStatus` for `send_chat` is exactly `completed | awaiting_user | error | timeout`:

- `completed` — response `isComplete` without `errorDetails`.
- `error` — response completed with `errorDetails`, `acceptInput` produced no response, no chat widget / view model, or an empty `message`.
- `awaiting_user` — the turn paused on a non-tool prompt (`confirmation`, `questionCarousel`, `elicitation2`), or on a tool approval without `auto_approve`. Also returned up front, without sending, when the visible turn is already waiting for the user and `auto_approve` is off. With `auto_approve: true`, `WaitingForConfirmation` / `WaitingForPostApproval` tool parts are confirmed and the wait continues.
- `timeout` — the deadline fired; V3Code calls `cancelCurrentRequestForSession(…, 'mcp-send-chat-timeout')` asynchronously (best effort), so HEK's `stop()` still issues `cancel_chat`.

The model label is `settingsService` state for the `Chat` feature; it reads `unknown` until settings are ready (HEK treats `unknown` as missing). V3Code's own `scripts/harness/run-evals.mjs` parses the same header with `/·\s*status\s+([a-z_]+)\)/`; HEK's status-only fallback also admits `:` so the `live:running` / `live:idle` read statuses parse.

### ChatSnapshot (`get_chat`, `format: "json"`)

```ts
interface ChatSnapshot {
  threadId: string;                                  // session resource URI
  model: string;                                     // "<providerName>/<modelName>" | "unknown"
  running: 'LLM' | 'tool' | 'awaiting_user' | 'idle' | null;   // null = no turn live
  messages: Array<{
    role: 'user' | 'assistant' | 'tool' | 'system';
    content: string;
    thinking?: string;
    tools: Array<{ name: string; type: string; params: unknown; result: string }>;
  }>;
  partial: { thinking?: string; content?: string };  // unflushed output of the in-progress turn
}
```

Messages are flat and transcript-ordered: one `user` message per request, then the assistant's text/thinking flushed around tool calls, and **each tool call is its own `role: "tool"` message** with `content: ""` and exactly one entry in `tools`. Tool `type` is `success` (completed), `rejected` (cancelled) or `tool_request` (anything else / incomplete serialized part); `result` is the stringified result, truncated at 8000 chars. `running` is `awaiting_user` when the in-progress response is pending confirmation, `tool` when a tool part is `Executing` / `Streaming` / `WaitingForPostApproval`, else `LLM`. The file marks this shape as a contract shared with the v-go phone adapter.

### Timeouts, errors, endpoints

- **Clamp**: the schema accepts `timeout_ms` 1..600000; `_sendChat` applies `Math.min(Math.max(timeout_ms ?? 180000, 5000), 600000)`, so the effective turn budget is **[5000, 600000] ms**. HEK clamps to the schema range (`clampV3CodeTurnTimeout`) and sets the MCP request timeout to `max(turn, 5000) + 30000` ms, because the SDK default (60 s) would abort long turns client-side.
- **`isError`**: the MCP result carries `isError: true` **iff** `send_chat` returned status `error` (also for the pre-checks "requires a non-empty message" / tool not exposed / thrown exceptions). `awaiting_user` and `timeout` are *not* MCP errors; they are only visible in the header.
- **Thread targeting**: `thread_id` must be the exact string from a header (`URI.parse`); `send_chat` with `new_thread: true` clears the visible widget to a fresh session first. HEK always uses `new_thread: true` and then reads/cancels by the returned `thread_id`.
- **Endpoint descriptor**: each editor process publishes `~/.v3code/endpoints/<instanceId>.json` (`McpInstanceDescriptor`: `url`, `port`, `instanceId`, `name`, `channel`, `release?`, `commit?`, `appRoot?`, `workspaces: string[]`, `pid`, `startedAt`, `updatedAt`, `bridge?`) and refreshes the legacy `~/.v3code/endpoint.json`. `workspaces` is the workspace roots of the primary (most recently registered) window. The bridge picks the live loopback descriptor with the longest `workspaces` prefix match against `V3CODE_MCP_WORKSPACE` (then `V3CODE_MCP_PREFERRED_APP_ROOT`, then newest). HEK therefore opens the sandbox in the editor and polls until a live descriptor lists it (`waitForV3CodeWorkspace`, `V3CODE_OPEN_TIMEOUT_MS`, default 20 s) before calling `send_chat`; descriptors that predate `workspaces` fall back to a 1.5 s settle.

## Cursor SDK contract (what `cursor-sdk.ts` relies on)

Source: cursor.com/docs/sdk/typescript + the Cursor SDK skill (2026-09-13); mirrored in `packages/adapters/src/cursor-sdk.d.ts` as loose ambient types because `@cursor/sdk` is not installed in this repo. Anything outside this list is treated as `unknown`.

- `Agent.create({ apiKey, model: { id }, local: { cwd, settingSources: [] } })` → agent with `agentId`. A **model is required for local agents**; HEK resolves `--model` → `HEK_CURSOR_MODEL` → `"auto"`. `settingSources: []` (the SDK default, spelled out) keeps the run to inline config so the caller's project/user/team Cursor settings do not leak into the harness. Valid ids come from `Cursor.models.list()`.
- `agent.send(prompt)` → `Run` with `id`; `run.stream()` yields `SDKMessage`s (`assistant` events carry `message.content[{ type: "text", text }]`; `tool_call` envelopes are merged per call id in `normalizeCursorEvents`); `run.wait()` → `RunResult { id?, status: "finished" | "error" | "cancelled" | …, usage? }`.
- `run.supports("cancel")` guards `run.cancel()` (not every runtime / rehydrated run supports it). The SDK has no per-run timeout, so HEK enforces `task.timeoutMs` itself, cancels at the deadline, and gives up 30 s later if the stream has not ended.
- **`CursorAgentError` vs `status: "error"`**: a thrown `CursorAgentError` (duck-typed on the class name; `isRetryable`, `code?`, `status?`) means the run never started (auth / config / network) → HEK `error` with `meta: { startup: true, retryable }`. `RunResult.status === "error"` means the run executed and failed → HEK `error` with `meta.sdkStatus`.
- `agent[Symbol.asyncDispose]()` is called after every run. `Agent.prompt` / `Agent.resume` / `Agent.getRun` exist but are not used.
- A missing package (`Cannot find module '@cursor/sdk'`) is reported as `blocked`, not `error`.
