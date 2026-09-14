import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listSuites, listSuiteTasks, resolveSuite } from "./tasks.ts";

const roots: string[] = [];

function makeRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join("/tmp", prefix));
  roots.push(root);
  fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
  return root;
}

function writeTask(dir: string, id: string, extra = ""): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "task.yaml");
  fs.writeFileSync(
    file,
    [
      `id: ${id}`,
      "source: test",
      "license: MIT",
      "prompt: do the thing",
      "testCommand: node --test",
      extra,
    ]
      .filter(Boolean)
      .join("\n") + "\n",
  );
  return file;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("resolveSuite / listSuiteTasks", () => {
  it("loads a named suite from tasks/<id>", () => {
    const root = makeRoot("hek-suite-named-");
    writeTask(path.join(root, "tasks", "alpha", "one"), "one");
    writeTask(path.join(root, "tasks", "alpha", "two"), "two");
    writeTask(path.join(root, "tasks", "beta", "only"), "only");

    expect(listSuites(root)).toEqual(["alpha", "beta"]);
    const tasks = resolveSuite("alpha", root);
    expect(tasks.map((task) => task.id)).toEqual(["one", "two"]);
    expect(listSuiteTasks("alpha", root).map((task) => task.id)).toEqual(["one", "two"]);
    expect(tasks[0]?.fixtureDir).toBe(path.join(root, "tasks", "alpha", "one"));
  });

  it("loads a single task.yaml or json file", () => {
    const root = makeRoot("hek-suite-file-");
    const yamlFile = writeTask(path.join("/tmp", `hek-one-task-${process.pid}`), "from-file");
    roots.push(path.dirname(yamlFile));
    const jsonFile = path.join("/tmp", `hek-one-task-${process.pid}.json`);
    fs.writeFileSync(
      jsonFile,
      JSON.stringify({
        id: "from-json",
        source: "test",
        license: "MIT",
        prompt: "do the thing",
        testCommand: "node --test",
      }),
    );
    roots.push(jsonFile);

    expect(resolveSuite(yamlFile, root).map((task) => task.id)).toEqual(["from-file"]);
    expect(resolveSuite(jsonFile, root).map((task) => task.id)).toEqual(["from-json"]);
  });

  it("loads a directory that contains task.yaml as a single task", () => {
    const root = makeRoot("hek-suite-single-dir-");
    const taskDir = fs.mkdtempSync(path.join("/tmp", "hek-single-dir-"));
    roots.push(taskDir);
    writeTask(taskDir, "solo");
    expect(resolveSuite(taskDir, root).map((task) => task.id)).toEqual(["solo"]);
  });

  it("loads a directory suite of */task.yaml under /tmp", () => {
    const root = makeRoot("hek-suite-root-");
    const suiteDir = fs.mkdtempSync(path.join("/tmp", "hek-dir-suite-"));
    roots.push(suiteDir);
    writeTask(path.join(suiteDir, "zeta"), "zeta");
    writeTask(path.join(suiteDir, "alpha"), "alpha");

    const tasks = resolveSuite(suiteDir, root);
    expect(tasks.map((task) => task.id)).toEqual(["alpha", "zeta"]);
  });

  it("throws Unknown suite when nothing matches", () => {
    const root = makeRoot("hek-suite-unknown-");
    expect(() => resolveSuite("does-not-exist", root)).toThrow(/Unknown suite/);
  });
});
