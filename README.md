# HEK — Harness Evaluation Kit

**Same homework. Two coding helpers. Tests pick the winner.**

People argue about which AI coding app is “better.” They usually mix two things together:

1. **The model** (the brain)
2. **The harness** (the desk the brain sits at — the editor, the tools, the agent loop)

HEK is a small local kit that holds the homework still, so you can change only the desk.

![How HEK works: same broken program, two harnesses try, tests decide](docs/images/how-it-works.png)

## What it is

HEK is a **scoreboard for coding harnesses**.

It is not a new chatbot. It is not a website you log into. You run it on your machine. It copies a tiny broken program, asks each harness to fix it, then runs the tests. Pass or fail. That is the score.

v0 can race:

- **V3Code** — a real IDE agent (the live editor chat)
- **Cursor SDK** — Cursor’s official agent loop (not the Cursor window)
- **mock** — a fake helper that already knows the answer, so you can check the kit itself

It does **not** click around editor windows. It does **not** pretend a terminal CLI is the same thing as an IDE.

## Why it exists

If two people use different problems, different models, and different apps, the “winner” is just a story.

HEK asks one fair question:

> If the **same model** gets the **same tasks**, does it do better in harness A or harness B?

## What it does

1. **Copies the homework.** Each task is a little broken project with tests. HEK copies it into a sandbox so helpers cannot cheat by editing the original.
2. **Asks each harness the same prompt.** “Fix this. Do not touch the tests.”
3. **Runs the tests.** Green = PASS. Red = FAIL. If the harness is not even set up, that is **BLOCKED** — not a fail. Blocked means “we could not run,” not “the helper is dumb.”
4. **Shows a table.** Rows are tasks. Columns are harnesses. Click a cell to see the transcript and the code diff.

That table looks like this:

![HEK scoreboard: mock passed 3/3, live harnesses blocked without --live](docs/images/scoreboard.png)

Click a cell and you get the receipts:

![Run detail dialog with transcript and git diff](docs/images/run-detail.png)

The bottom row is **pass@1**: how many tasks that harness actually passed, out of the ones that were scored. Blocked cells do not count as wins or losses.

## Try it (no keys, no live editor)

You need Node 24+, `git`, and `pnpm`.

```bash
pnpm install
pnpm hek -- run --suite smoke --adapters mock
pnpm hek -- ui
```

Open [http://127.0.0.1:4310](http://127.0.0.1:4310). You should see **mock** at **3/3 (100%)**.

Each cell also shows **turns / tools / diff lines / stalls recovered / unbacked claims**. Those numbers do not change the score. They tell you *how* the helper got there. Old runs from before this column existed:

```bash
pnpm hek -- metrics --backfill
```

That smoke suite is three tiny MIT puzzles:

- fix an off-by-one
- rename a function across two files
- fix the code without rewriting the tests

The off-by-one file is **supposed to be wrong**. Do not “fix” it in the repo. That bug *is* the homework.

## Race two real harnesses

This spends quota and talks to a running editor. HEK will not do it unless you say `--live`.

```bash
pnpm hek -- doctor
pnpm hek -- run --suite smoke --adapters v3code-mcp,cursor-sdk --live
```

- Start V3Code first. Pick the model in the editor.
- Set `CURSOR_API_KEY` if you want the Cursor column.
- Missing editor or missing key → **BLOCKED**, not FAIL.

## What the words mean

| You see | Plain English |
| --- | --- |
| **PASS** | Tests went green. |
| **FAIL** | Tests went red, or the helper edited the test files, or it wrote outside the sandbox. |
| **BLOCKED** | HEK refused to start (no `--live`, no editor, no key). |
| **TIMEOUT / CANCELLED / ERROR** | The run did not finish. Tests were not used as a score. |

## Extra reading

- [docs/guide.md](docs/guide.md) — commands, scoring rules, how to add a harness
- [docs/research.md](docs/research.md) — why these two drive surfaces, and the contracts HEK follows
- [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) — licenses

MIT. Local only. No SaaS. We will keep making the kit clearer.
