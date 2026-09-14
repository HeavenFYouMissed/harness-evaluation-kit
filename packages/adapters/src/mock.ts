import fs from "node:fs";
import path from "node:path";
import type { AdapterResult, HarnessAdapter } from "./types.ts";

export const mockAdapter: HarnessAdapter = {
  id: "mock",
  harnessClass: "mock",
  async run(ctx): Promise<AdapterResult> {
    const fixture = ctx.task.fixtureDir;
    if (!fixture) throw new Error("mock adapter requires fixtureDir");
    const solution = path.join(fixture, "solution");
    if (!fs.existsSync(solution)) {
      return { status: "error", error: `missing solution at ${solution}` };
    }
    fs.cpSync(solution, ctx.sandbox.root, { recursive: true });
    return {
      model: "mock",
      permissionMode: "none",
      transcript: [
        { type: "assistant", text: `Applied deterministic solution for ${ctx.task.id}.` },
      ],
      toolCalls: [{ name: "apply_solution", status: "completed" }],
      tokens: { input: 0, output: 0, total: 0 },
      costUsd: 0,
    };
  },
};
