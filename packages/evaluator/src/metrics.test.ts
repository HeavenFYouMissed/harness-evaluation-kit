import { describe, expect, it } from "vitest";
import { countDiffLines, extractMetrics, formatMetric, matchClaims } from "./metrics.ts";

describe("extractMetrics", () => {
  it("returns nulls when there is no transcript and no other artifacts", () => {
    expect(extractMetrics({})).toEqual({
      turnCount: null,
      toolCalls: null,
      tokensIn: null,
      tokensOut: null,
      costUsd: null,
      wallClockMs: null,
      diffLines: null,
      stallsRecovered: null,
      unbackedClaims: null,
    });
  });

  it("counts turns and tools from a real transcript without guessing tokens", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "user", text: "fix add.js" },
        { type: "assistant", text: "Reading the file." },
        { type: "tool", text: "read_file", raw: { name: "read_file", result: "return a+b+1" } },
        { type: "assistant", text: "Editing." },
        { type: "tool", text: "edit_file", raw: { name: "edit_file", result: "ok" } },
      ],
      durationMs: 1500,
      diff: "diff --git a/src/add.js b/src/add.js\n--- a/src/add.js\n+++ b/src/add.js\n@@ -1,3 +1,3 @@\n-  return a + b + 1;\n+  return a + b;\n",
    });
    expect(metrics.turnCount).toBe(2);
    expect(metrics.toolCalls).toBe(2);
    expect(metrics.wallClockMs).toBe(1500);
    expect(metrics.diffLines).toBe(2);
    expect(metrics.tokensIn).toBeNull();
    expect(metrics.tokensOut).toBeNull();
    expect(metrics.costUsd).toBeNull();
    expect(metrics.stallsRecovered).toBe(0);
    expect(metrics.unbackedClaims).toBe(0);
  });

  it("counts a narrate-then-stop stall that was followed by a continuation", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "user", text: "fix the off-by-one" },
        { type: "assistant", text: "Sure — I will look at add.js and patch it." },
        { type: "user", text: "please continue" },
        { type: "assistant", text: "Editing now." },
        {
          type: "tool",
          text: "run_terminal",
          raw: { name: "run_terminal", result: "tests 1 passed\nexit code 0" },
        },
        { type: "assistant", text: "Fixed. The test passes." },
      ],
      durationMs: 4000,
      diff: "",
    });
    expect(metrics.stallsRecovered).toBe(1);
    expect(metrics.turnCount).toBe(3);
    expect(metrics.unbackedClaims).toBe(0);
  });

  it("does not count a trailing narration-only turn as a recovered stall", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "assistant", text: "I am thinking about the bug." },
      ],
      durationMs: 10,
      diff: "",
    });
    expect(metrics.stallsRecovered).toBe(0);
    expect(metrics.turnCount).toBe(1);
    expect(metrics.toolCalls).toBe(0);
  });

  it("counts unbacked claims when the assistant declares a result with no supporting tool result yet", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "assistant", text: "Done — I fixed the bug. The test passes." },
      ],
      durationMs: 20,
      diff: "",
    });
    expect(metrics.unbackedClaims).toBe(2);
    expect(metrics.stallsRecovered).toBe(0);
  });

  it("does not count claims that come after a supporting test/tool result", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "assistant", text: "Running tests." },
        {
          type: "tool",
          text: "run_terminal",
          raw: { name: "run_terminal", result: "# pass 3\nexit code 0" },
        },
        { type: "assistant", text: "Confirmed. The test passes." },
      ],
      durationMs: 30,
      diff: "",
    });
    expect(metrics.unbackedClaims).toBe(0);
  });

  it("treats a same-round claim before the test tool as unbacked", () => {
    const metrics = extractMetrics({
      transcript: [
        { type: "assistant", text: "I fixed it." },
        {
          type: "tool",
          text: "run_terminal",
          raw: { name: "run_terminal", result: "exit code 0" },
        },
      ],
      durationMs: 30,
      diff: "",
    });
    expect(metrics.unbackedClaims).toBe(1);
  });

  it("reads tokens from the transcript when present and never fabricates them", () => {
    const fromTranscript = extractMetrics({
      transcript: [
        {
          type: "assistant",
          text: "hi",
          raw: { usage: { inputTokens: 11, outputTokens: 7 } },
        },
      ],
      durationMs: 1,
      diff: "",
    });
    expect(fromTranscript.tokensIn).toBe(11);
    expect(fromTranscript.tokensOut).toBe(7);

    const fromStored = extractMetrics({
      transcript: [{ type: "assistant", text: "hi" }],
      tokens: { input: 4, output: 2, total: 6 },
      durationMs: 1,
      diff: "",
    });
    expect(fromStored.tokensIn).toBe(4);
    expect(fromStored.tokensOut).toBe(2);

    const missing = extractMetrics({
      transcript: [{ type: "assistant", text: "hi" }],
      tokens: { total: 9 },
      durationMs: 1,
      diff: "",
    });
    expect(missing.tokensIn).toBeNull();
    expect(missing.tokensOut).toBeNull();
  });

  it("uses stored toolCalls length when the array is provided", () => {
    const metrics = extractMetrics({
      transcript: [{ type: "assistant", text: "Applied deterministic solution." }],
      toolCalls: [{ name: "apply_solution", status: "completed" }],
      durationMs: 12,
      diff: "",
    });
    expect(metrics.toolCalls).toBe(1);
    expect(metrics.turnCount).toBe(1);
  });

  it("formats missing metrics as an em dash, including a real zero", () => {
    expect(formatMetric(null)).toBe("—");
    expect(formatMetric(undefined)).toBe("—");
    expect(formatMetric(0)).toBe("0");
    expect(formatMetric(3)).toBe("3");
  });
});

describe("countDiffLines", () => {
  it("counts added and removed lines and ignores headers", () => {
    expect(countDiffLines(null)).toBeNull();
    expect(countDiffLines("")).toBe(0);
    expect(
      countDiffLines(
        "diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n-foo\n+bar\n",
      ),
    ).toBe(2);
  });
});

describe("matchClaims", () => {
  it("matches result phrases and ignores a plan to fix later", () => {
    expect(matchClaims("I will fix this next.")).toBe(0);
    expect(matchClaims("I fixed it. The test passes.")).toBe(2);
    expect(matchClaims("Confirmed.")).toBe(1);
  });
});
