# HEK guide (the detailed version)

This is the full operator guide. The [README](../README.md) is the short, plain-English version.

Local-first kit that answers one question: **does the same model do better in harness A than harness B?**

v0 compares:

- **V3Code** (VS Code fork, live IDE agent via MCP `send_chat`)
- **Cursor SDK** (official `@cursor/sdk` agent loop)
- **mock** (deterministic fixture solutions, no network)

It does **not** scrape Electron windows, and it does **not** treat terminal CLIs as equivalent to an LSP-intelligent IDE.

## Setup

```bash
pnpm install
cp .env.example .env   # reference only: nothing auto-loads .env, export what you need
```

Node ≥ 24 (CI uses 24) and `git` on PATH. No API keys are required for the smoke path. HEK reads plain environment variables (`set -a; source .env; set +a` if you keep them in the file). `pnpm install` builds one native module (`better-sqlite3`; allowed via `pnpm.onlyBuiltDependencies`).

## Smoke (always works)

```bash
pnpm hek -- run --suite smoke --adapters mock
pnpm hek -- export --format json,md,csv
pnpm hek -- ui
```

Open http://127.0.0.1:4310. You should see three PASS cells for `mock` and a `pass@1` row reading `3/3 (100%)`. The run itself ends with a `## Summary` block, e.g. `mock 3/3 pass (100%) · avg 210ms`.

## Live A vs B

Run `hek doctor` first. It is read-only (never calls `send_chat`, never spends Cursor quota) and reports node/git, the `.hek` store, the V3Code binary + MCP bridge, live editor endpoints, `CURSOR_API_KEY`, and whether `@cursor/sdk` resolves.

```bash
pnpm hek -- doctor
```

Then:

1. Start V3Code (the shipped app) and pick the model you want to measure in its chat model picker. HEK finds the editor through `~/.v3code/endpoints`.
2. Set `CURSOR_API_KEY` if you want the Cursor column.
3. Run:

```bash
pnpm hek -- run --suite smoke --adapters v3code-mcp,cursor-sdk --live \
  --model <cursor-model-id> --model-family <alias>
```

`--live` is required. Without it both live adapters return **BLOCKED** before contacting anything, so a running V3Code chat is never hijacked and no Cursor quota is spent by accident. Missing editor or missing key → **BLOCKED**, not FAIL.

Model pinning is per harness because catalog names differ:

- **cursor-sdk**: `--model` → else `HEK_CURSOR_MODEL` → else `auto`.
- **v3code-mcp**: the model selected in the editor. HEK records the label V3Code reports (e.g. `openai/gpt-5`); `--model` is only a fallback label when the editor does not report one.
- `--model-family <alias>` (or `HEK_MODEL_FAMILY`) is a free-form alias stored on every run so two ids that mean the same model can be grouped in exports.

V3Code MCP defaults (macOS app):

```bash
V3CODE_BIN=/Applications/V3Code.app/Contents/MacOS/V3Code
V3CODE_MCP_BRIDGE=/Applications/V3Code.app/Contents/Resources/app/.v3code/mcp/v3code-mcp-bridge.mjs
```

## Commands

Invoke as `pnpm hek -- <command>` (the `--` is required with pnpm).

| Command | What it does |
| --- | --- |
| `run [--suite smoke] [--adapters mock] [--model id] [--model-family alias] [--task a,b] [--live] [--keep-sandbox]` | Run every task in the suite against each adapter, score it, persist it, print the comparison + `## Summary`. `--suite` also accepts a path to a `task.yaml`, a task directory, or a directory of task directories. |
| `tasks [--suite smoke]` | List a suite's tasks (id, difficulty, tags, timeout, protected paths). Unknown suite → prints the suite ids. |
| `doctor` | Read-only environment report; exit code 1 when a required check fails. |
| `export [--format json,md] [--out .hek/exports]` | Write `runs.json` / `runs.md` (matrix + `## Summary` + per-run diffs) / `runs.csv` from the store. |
| `metrics --backfill` | Recompute display metrics from stored `transcript.json` / `diff.patch` (does not re-run harnesses or change PASS/FAIL). |
| `ui [--host 127.0.0.1] [--port 4310]` | Serve the dashboard and `/api/*`. |
| `adapters` | List adapter ids (`mock`, `v3code-mcp`, `cursor-sdk`). |

## Suites and tasks

```text
tasks/<suite>/<task>/task.yaml    # required
tasks/<suite>/<task>/...          # the fixture: copied into the sandbox as-is
tasks/<suite>/<task>/solution/    # used ONLY by the mock adapter; never copied into a sandbox
```

`task.yaml` fields (`TaskSchema` in `packages/core/src/schema.ts`):

| Field | Required | Default / notes |
| --- | --- | --- |
| `id` | yes | Unique within the suite. |
| `source`, `license` | yes | Provenance of the fixture (e.g. `hek-smoke`, `MIT`). |
| `prompt` | yes | Sent verbatim to every harness. |
| `testCommand` | yes | Run in the sandbox after the harness finishes; exit 0 = pass. |
| `fixtureDir` | no | Defaults to the task directory; relative paths resolve from the repo root. |
| `setupCommand` | no | Run before `testCommand` (capped at 60s). |
| `timeoutMs` | no | `180000`. Harness turn budget and test timeout. |
| `protectedPaths` | no | `["**/*.test.js", "**/*.test.ts"]`. Editing any of these fails the run. |
| `tags`, `difficulty` | no | `[]`, `easy`. Shown by `hek tasks`. |
| `repoUrl`, `commit`, `expectedArtifacts` | no | Accepted, not used by the v0 runner (reserved for a repo importer). |

Every run copies the fixture (minus `solution/` and `node_modules`) to `.hek/sandboxes/<runId>`, makes a baseline git commit, hands the folder to the harness, then diffs against the baseline. Artifacts land in `.hek/runs/<runId>/` (`run.json`, `diff.patch`, `transcript.json`, `terminal.log`) and in `.hek/hek.sqlite`. Known secret env values and token-shaped strings are redacted before anything is stored. Sandboxes are deleted unless `--keep-sandbox` or `HEK_KEEP_SANDBOX=1`.

## Scoring

Per run, first matching rule wins, top to bottom (`packages/evaluator/src/score.ts`):

| Status | When |
| --- | --- |
| `blocked` | Harness unavailable: no `--live`, editor not running, missing `CURSOR_API_KEY`, SDK not installed. Tests are not run. |
| `timeout` | The harness exceeded the task budget. Tests are not run. |
| `cancelled` | The run was aborted before finishing (e.g. the Cursor SDK run was cancelled). Tests are not run. |
| `error` | The harness failed (startup error, `send_chat` error, turn paused for user input). Tests are not run. |
| `fail` | The harness reported writes outside the sandbox, **or** edited a protected path (applies to every task). |
| `partial` | The harness finished but no test result was recorded (the CLI always runs tests for finished runs; kept for importers). |
| `pass` / `fail` | Tests passed / tests failed. |

The **pass@1** summary (`## Summary` in `hek run` / `runs.md`, the dashboard footer, `/api/summary`) takes the latest run per task × harness cell and reports `pass / (pass + fail)`. Blocked/timeout/error cells are counted separately and never inflate or deflate the rate: `v3code-mcp 0/0 pass · 3 blocked`.

## Metrics (display only)

After scoring, HEK reads `transcript.json` + `diff.patch` (and the stored token fields) and writes a `metrics` object onto the run. These never change PASS/FAIL/BLOCKED. Missing values are `null` and render as `—`, never a guessed 0.

| Field | Meaning |
| --- | --- |
| `turnCount` | Assistant turns in the transcript. |
| `toolCalls` | Tool invocations (`toolCalls` array, else tool events). |
| `tokensIn` / `tokensOut` / `costUsd` | From the transcript usage payload, else the stored token/cost fields. Never invented. |
| `wallClockMs` | `durationMs` (or `endedAt - startedAt`). |
| `diffLines` | Added + removed lines in `diff.patch` (headers ignored). |
| `stallsRecovered` | Assistant turns that narrated with **no** tool call, then a later turn continued. The "narrate then stop" recovery. |
| `unbackedClaims` | Result claims (`fixed`, `the test passes`, `confirmed`, …) with **no preceding supporting tool result** (a test/terminal-like tool whose result looks like a pass). Same-round tools after the claim do not count as preceding. |

Old runs: `pnpm hek -- metrics --backfill`.

## What `meta` records

`meta` on each run holds harness ids for debugging live runs. Never secrets.

- **v3code-mcp**: `threadId` (chat session URI, usable with `get_chat`/`cancel_chat`), `sendStatus` (`completed` / `awaiting_user` / `error` / `timeout`, or `unknown` when the header could not be parsed), `model` (label reported by the editor), `running` (the `get_chat` live state, if a turn was still going).
- **cursor-sdk**: `agentId`, `runId`, `sdkStatus` (`RunResult.status`: `finished` / `error` / `cancelled`). When `Agent.create`/`send` throws a `CursorAgentError` the run never started and `meta` is `{ startup: true, retryable }`.
- **mock**: none.

## Dashboard

```bash
pnpm --filter @hek/web build   # optional: builds the React app into apps/web/dist
pnpm hek -- ui                 # http://127.0.0.1:4310
```

If `apps/web/dist` exists, `hek ui` serves the React app (hashed assets get the correct `Content-Type` and immutable caching). Otherwise it serves an inline HTML fallback with the same table, `pass@1` row and detail dialog (transcript, diff, `meta`, permission mode).

API on the same port:

| Endpoint | Returns |
| --- | --- |
| `GET /api/runs` | All stored runs, newest first. |
| `GET /api/runs/:id` | One run (404 if unknown). |
| `GET /api/compare` | Task × harness matrix (`status:durationMs`). |
| `GET /api/summary` | Per-harness pass@1 summary. |
| `GET /api/health` | `{ ok: true }`. |

## Safety model

- **No `--live`, no contact.** Both live adapters return `blocked` before spawning the bridge or importing the SDK. `hek doctor` only reads files and env.
- **V3Code** is driven through `send_chat` with `new_thread: true` and `auto_approve: true`; that permission mode is recorded on the run as `auto_approve`. HEK opens the sandbox in the running editor and waits until the editor lists it in its endpoint descriptor (`V3CODE_OPEN_TIMEOUT_MS`, default 20s) so the tool call lands in the sandbox window. A turn that still pauses for user input (`awaiting_user`) maps to `error`, not a score, and `stop()` issues `cancel_chat`; the same cancel runs after a `timeout`.
- **Cursor SDK** runs a local agent with `settingSources: []`, so the caller's Cursor project/user settings are not loaded into the harness; recorded as `sdk-local-auto`. HEK enforces the task deadline itself via `run.cancel()` (guarded by `run.supports("cancel")`) with a 30s hard stop after that.
- Stored transcripts, terminal output and diffs are redacted for known API-key env values and token-shaped strings.

## Limitations

- V3Code eval requires a **running editor**. The MCP bridge does not start a hidden workbench.
- The V3Code model is chosen in the editor, not by HEK; `--model` pins only the Cursor side.
- Cursor comparison is the **SDK agent**, not the Cursor IDE UI.
- Primary score is test pass/fail. There is no separate LSP/index quality score.
- "Wrote outside the sandbox" is based on write roots the adapter reports; HEK does not watch the filesystem.
- `protectedPaths` matching is simple suffix/`**/*` matching, not a full glob engine.
- Tasks must not get arbitrary network; adapters may call a model.
- CLI toys (Aider, Codex, Claude Code, OpenHands) are out of the v0 table.

## Add an adapter

1. Implement `HarnessAdapter` in `packages/adapters/src` (`run`, optional `prepare`/`stop`).
2. Register it in `packages/adapters/src/index.ts`.
3. Normalize transcripts and tool calls in `normalize.ts`.
4. Return `status: "blocked"` with a reason whenever the harness cannot run — including when `HEK_LIVE !== "1"` if the adapter contacts anything real.
5. Put harness ids in `meta`, and record the permission mode you ran with.

## Debug Mode fixture note

`tasks/smoke/fix-off-by-one/src/add.js` is **intentionally broken** (`return a + b + 1`) and `src/add.test.js` must keep failing against it. That bug is the task; the harness under test is what fixes it, and `mock` passes only by copying `solution/`. Do not "fix" the fixture while debugging HEK.

## Roadmap

- Optional `tasks/debug` pack (harder debugging tasks) — idea only, not implemented.

## Tests

```bash
pnpm lint                      # tsc --noEmit
pnpm test                      # vitest
pnpm --filter @hek/web build   # dashboard bundle
```

CI (`.github/workflows/ci.yml`) runs lint, the web build, the tests, the mock smoke run and an export.

MIT. Third-party inventory: [THIRD_PARTY.md](./THIRD_PARTY.md). Research notes and the V3Code MCP / Cursor SDK contracts: [research.md](./research.md).
