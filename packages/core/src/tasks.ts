import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { TaskSchema, type Task } from "./schema.ts";
import { findRepoRoot, tasksDir } from "./paths.ts";

export function loadTaskFile(file: string): Task {
  const raw = fs.readFileSync(file, "utf8");
  const data = file.endsWith(".json") ? JSON.parse(raw) : parseYaml(raw);
  return TaskSchema.parse(data);
}

function applyFixtureDir(task: Task, file: string, root: string): Task {
  if (!task.fixtureDir) {
    task.fixtureDir = path.dirname(file);
  } else if (!path.isAbsolute(task.fixtureDir)) {
    task.fixtureDir = path.resolve(root, task.fixtureDir);
  }
  return task;
}

function loadTaskFromFile(file: string, root: string): Task {
  return applyFixtureDir(loadTaskFile(file), file, root);
}

function listTaskYamlsInDir(dir: string, root: string): Task[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name, "task.yaml"))
    .filter((file) => fs.existsSync(file))
    .map((file) => loadTaskFromFile(file, root))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function listSuiteTasks(suiteId: string, root = findRepoRoot()): Task[] {
  return listTaskYamlsInDir(path.join(tasksDir(root), suiteId), root);
}

export function listSmokeTasks(root = findRepoRoot()): Task[] {
  return listSuiteTasks("smoke", root);
}

export function listSuites(root = findRepoRoot()): string[] {
  const dir = tasksDir(root);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((id) => listSuiteTasks(id, root).length > 0)
    .sort((a, b) => a.localeCompare(b));
}

export function resolveSuite(suite: string, root = findRepoRoot()): Task[] {
  const named = path.join(tasksDir(root), suite);
  if (fs.existsSync(named)) {
    return listSuiteTasks(suite, root);
  }

  const candidate = path.resolve(root, suite);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return [loadTaskFromFile(candidate, root)];
  }

  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    const nested = path.join(candidate, "task.yaml");
    if (fs.existsSync(nested)) {
      return [loadTaskFromFile(nested, root)];
    }
    const nestedTasks = listTaskYamlsInDir(candidate, root);
    if (nestedTasks.length > 0) {
      return nestedTasks;
    }
  }

  throw new Error(`Unknown suite: ${suite}`);
}
