import { afterEach, describe, expect, it } from "vitest";
import { closeDb, findRepoRoot, listRuns } from "@hek/core";
import { getAdapter } from "@hek/adapters";
import { resolveSuite } from "@hek/core";
import { executeTask } from "./execute.ts";
import { toMarkdown } from "@hek/evaluator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("mock smoke", () => {
  const root = path.join(os.tmpdir(), `hek-e2e-${process.pid}`);

  afterEach(() => {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("runs all smoke tasks deterministically through mock", async () => {
    const repo = findRepoRoot();
    fs.cpSync(path.join(repo, "pnpm-workspace.yaml"), path.join(root, "pnpm-workspace.yaml"));
    fs.cpSync(path.join(repo, "tasks"), path.join(root, "tasks"), { recursive: true });
    const tasks = resolveSuite("smoke", root);
    expect(tasks.map((task) => task.id)).toEqual([
      "do-not-touch-tests",
      "fix-off-by-one",
      "multi-file-rename",
    ]);

    const runs = [];
    for (const task of tasks) {
      runs.push(
        await executeTask({
          suiteId: "smoke",
          adapter: getAdapter("mock"),
          task,
          root,
        }),
      );
    }
    expect(runs.every((run) => run.status === "pass")).toBe(true);
    expect(runs.every((run) => run.harness === "mock")).toBe(true);
    expect(listRuns(root)).toHaveLength(3);
    expect(toMarkdown(listRuns(root))).toContain("PASS");
  });
});
