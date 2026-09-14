import type { NormalizedRun, RunMetrics } from "@hek/core";

export type { RunMetrics };

export interface MetricsInput {
  transcript?: NormalizedRun["transcript"] | null;
  toolCalls?: NormalizedRun["toolCalls"] | null;
  diff?: string | null;
  durationMs?: number | null;
  startedAt?: string | null;
  endedAt?: string | null;
  tokens?: NormalizedRun["tokens"] | null;
  costUsd?: number | null;
}

type TranscriptEvent = NormalizedRun["transcript"][number];
type ToolCall = NormalizedRun["toolCalls"][number];

/** Assistant claims of a finished result. Conservative: only these result-phrases, not "I will fix". */
export const CLAIM_RE =
  /\b(?:i(?:'ve| have)?\s+)?(?:fixed|confirmed|verified)\b|\bthe tests? pass(?:es|ed)?\b|\ball tests pass(?:ed)?\b|\btests? (?:are )?passing\b|\b(?:bug|issue|problem) is (?:fixed|resolved|gone)\b/gi;

const SUPPORTING_TOOL_NAME_RE = /test|terminal|shell|bash|command|run_|execute|eval|vitest|jest|npm|node/;
const SUPPORTING_RESULT_RE = /\bpass(?:ed|es|ing)?\b|\bok\b|#\s*pass|exit code[: ]0|✓|✔|tests?\s+\d/i;

const EMPTY_METRICS: RunMetrics = {
  turnCount: null,
  toolCalls: null,
  tokensIn: null,
  tokensOut: null,
  costUsd: null,
  wallClockMs: null,
  diffLines: null,
  stallsRecovered: null,
  unbackedClaims: null,
};

/**
 * Derive display metrics from stored artifacts. Missing data is `null`, never a guessed 0.
 * Countable fields are 0 only when the artifact exists and the count is actually zero.
 */
export function extractMetrics(input: MetricsInput): RunMetrics {
  const metrics: RunMetrics = { ...EMPTY_METRICS };
  metrics.wallClockMs = wallClockMs(input);
  metrics.diffLines = countDiffLines(input.diff);
  const usage = tokensFromTranscript(input.transcript) ?? usageFromStored(input.tokens);
  metrics.tokensIn = usage.input;
  metrics.tokensOut = usage.output;
  metrics.costUsd = finiteNumber(input.costUsd);

  if (!Array.isArray(input.transcript)) {
    if (Array.isArray(input.toolCalls)) metrics.toolCalls = input.toolCalls.length;
    return metrics;
  }

  const events = input.transcript;
  metrics.turnCount = events.filter((event) => kind(event.type) === "assistant").length;
  metrics.toolCalls = Array.isArray(input.toolCalls)
    ? input.toolCalls.length
    : events.filter((event) => kind(event.type) === "tool").length;

  const rounds = groupRounds(events);
  metrics.stallsRecovered = countStallsRecovered(rounds);
  metrics.unbackedClaims = countUnbackedClaims(rounds);
  return metrics;
}

export function formatMetric(value: number | null | undefined): string {
  return value == null || Number.isNaN(value) ? "—" : String(value);
}

export function cellMetricsLine(metrics: RunMetrics | null | undefined): string {
  if (!metrics) return "";
  return [
    `turns ${formatMetric(metrics.turnCount)}`,
    `tools ${formatMetric(metrics.toolCalls)}`,
    `Δ ${formatMetric(metrics.diffLines)}`,
    `stalls ${formatMetric(metrics.stallsRecovered)}`,
    `unbacked ${formatMetric(metrics.unbackedClaims)}`,
  ].join(" · ");
}

export function metricsDetailLines(metrics: RunMetrics | null | undefined): string[] {
  if (!metrics) return ["(no metrics — run `pnpm hek -- metrics --backfill`)"];
  return [
    `turns ${formatMetric(metrics.turnCount)}`,
    `tools ${formatMetric(metrics.toolCalls)}`,
    `tokens in ${formatMetric(metrics.tokensIn)}`,
    `tokens out ${formatMetric(metrics.tokensOut)}`,
    `cost ${formatMetric(metrics.costUsd)}`,
    `wall clock ${formatMetric(metrics.wallClockMs)}ms`,
    `diff lines ${formatMetric(metrics.diffLines)}`,
    `stalls recovered ${formatMetric(metrics.stallsRecovered)}`,
    `unbacked claims ${formatMetric(metrics.unbackedClaims)}`,
  ];
}

function wallClockMs(input: MetricsInput): number | null {
  if (finiteNumber(input.durationMs) != null) return input.durationMs!;
  const start = Date.parse(input.startedAt ?? "");
  const end = Date.parse(input.endedAt ?? "");
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) return end - start;
  return null;
}

export function countDiffLines(diff: string | null | undefined): number | null {
  if (diff == null) return null;
  let lines = 0;
  for (const line of diff.split("\n")) {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("@@")
    ) {
      continue;
    }
    if (line.startsWith("+") || line.startsWith("-")) lines += 1;
  }
  return lines;
}

function tokensFromTranscript(
  transcript: MetricsInput["transcript"],
): { input: number | null; output: number | null } | null {
  if (!Array.isArray(transcript)) return null;
  let input: number | null = null;
  let output: number | null = null;
  for (const event of transcript) {
    const found = findUsage(event.raw) ?? findUsage(event);
    if (!found) continue;
    if (found.input != null) input = found.input;
    if (found.output != null) output = found.output;
  }
  if (input == null && output == null) return null;
  return { input, output };
}

function usageFromStored(tokens: MetricsInput["tokens"]): { input: number | null; output: number | null } {
  if (!tokens || typeof tokens !== "object") return { input: null, output: null };
  return {
    input: finiteNumber(tokens.input),
    output: finiteNumber(tokens.output),
  };
}

function findUsage(value: unknown): { input: number | null; output: number | null } | null {
  const record = asRecord(value);
  const nested = record.usage ?? record.tokens ?? record.tokenUsage ?? record.token_usage;
  const bag = nested && typeof nested === "object" ? asRecord(nested) : record;
  const input = finiteNumber(
    bag.input ?? bag.inputTokens ?? bag.input_tokens ?? bag.promptTokens ?? bag.prompt_tokens,
  );
  const output = finiteNumber(
    bag.output ?? bag.outputTokens ?? bag.output_tokens ?? bag.completionTokens ?? bag.completion_tokens,
  );
  if (input == null && output == null) return null;
  return { input, output };
}

interface Round {
  text: string;
  hadTool: boolean;
  supporting: boolean;
}

function groupRounds(events: TranscriptEvent[]): Round[] {
  const rounds: Round[] = [];
  let i = 0;
  while (i < events.length) {
    const k = kind(events[i]?.type);
    if (k === "other") {
      i += 1;
      continue;
    }
    if (k === "user") {
      i += 1;
      continue;
    }
    if (k === "assistant" || k === "thinking") {
      const texts: string[] = [];
      while (i < events.length) {
        const next = kind(events[i]?.type);
        if (next !== "assistant" && next !== "thinking") break;
        if (next === "assistant") texts.push(events[i]?.text ?? "");
        i += 1;
      }
      const toolsHere: ToolCall[] = [];
      while (i < events.length && kind(events[i]?.type) === "tool") {
        toolsHere.push(toolFromEvent(events[i]!));
        i += 1;
      }
      rounds.push({
        text: texts.join("\n"),
        hadTool: toolsHere.length > 0,
        supporting: toolsHere.some(isSupportingTool),
      });
      continue;
    }
    if (k === "tool") {
      const toolsHere: ToolCall[] = [];
      while (i < events.length && kind(events[i]?.type) === "tool") {
        toolsHere.push(toolFromEvent(events[i]!));
        i += 1;
      }
      if (rounds.length) {
        const last = rounds[rounds.length - 1]!;
        last.hadTool = true;
        last.supporting = last.supporting || toolsHere.some(isSupportingTool);
      } else {
        rounds.push({ text: "", hadTool: true, supporting: toolsHere.some(isSupportingTool) });
      }
      continue;
    }
    i += 1;
  }
  return rounds;
}

function countStallsRecovered(rounds: Round[]): number {
  let count = 0;
  for (let i = 0; i < rounds.length; i += 1) {
    const round = rounds[i]!;
    if (!round.text.trim() || round.hadTool) continue;
    const continued = rounds.slice(i + 1).some((later) => later.text.trim() || later.hadTool);
    if (continued) count += 1;
  }
  return count;
}

function countUnbackedClaims(rounds: Round[]): number {
  let count = 0;
  let evidence = false;
  for (const round of rounds) {
    const claims = matchClaims(round.text);
    // Supporting tools in this round come after the assistant text, so they
    // do not back claims in the same round — only later rounds.
    if (!evidence) count += claims;
    if (round.supporting) evidence = true;
  }
  return count;
}

export function matchClaims(text: string): number {
  if (!text.trim()) return 0;
  const matches = text.match(CLAIM_RE);
  return matches?.length ?? 0;
}

function isSupportingTool(tool: ToolCall): boolean {
  const name = (tool.name ?? "").toLowerCase();
  const result = stringify(tool.result);
  const nameHit = SUPPORTING_TOOL_NAME_RE.test(name);
  const resultHit = result ? SUPPORTING_RESULT_RE.test(result) : false;
  return Boolean(result) && (nameHit || resultHit);
}

function toolFromEvent(event: TranscriptEvent): ToolCall {
  const raw = asRecord(event.raw);
  return {
    name: stringish(raw.name) ?? stringish(event.text) ?? "tool",
    status: stringish(raw.status) ?? stringish(raw.type),
    args: raw.args ?? raw.arguments ?? raw.params,
    result: raw.result,
  };
}

function kind(type: string | undefined): "user" | "assistant" | "thinking" | "tool" | "other" {
  const value = (type ?? "").toLowerCase();
  if (value === "user" || value === "human") return "user";
  if (value === "thinking" || value === "reasoning") return "thinking";
  if (value === "assistant" || value === "ai" || value === "model") return "assistant";
  if (value === "tool" || value === "tool_call" || value === "tool_result") return "tool";
  return "other";
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringish(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stringify(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}
