import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectDiff, countChangedFiles, createSandbox, wroteOutsideSandbox } from "./isolate.ts";

const tmp = path.join(os.tmpdir(), `hek-isolate-${process.pid}`);

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("sandbox isolation", () => {
  it("copies a fixture, diffs only sandbox edits, and flags outside writes", () => {
    const fixture = path.join(tmp, "fixture");
    fs.mkdirSync(path.join(fixture, "src"), { recursive: true });
    fs.writeFileSync(path.join(fixture, "src", "a.js"), "export const n = 1;\n");
    const sandbox = createSandbox(fixture, "isolate-test", tmp);
    fs.writeFileSync(path.join(sandbox.root, "src", "a.js"), "export const n = 2;\n");
    const diff = collectDiff(sandbox);
    expect(diff).toContain("export const n = 2");
    expect(countChangedFiles(diff)).toBe(1);
    expect(wroteOutsideSandbox(sandbox)).toBe(false);
    expect(wroteOutsideSandbox(sandbox, [path.join(tmp, "outside")])).toBe(true);
    expect(sandbox.root.startsWith(path.join(tmp, ".hek", "sandboxes"))).toBe(true);
  });
});
