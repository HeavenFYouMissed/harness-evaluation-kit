import fs from "node:fs";
import path from "node:path";

export function findRepoRoot(start = process.cwd()): string {
  let current = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(start);
    current = parent;
  }
}

export function hekDir(root = findRepoRoot()): string {
  return path.join(root, ".hek");
}

export function dbPath(root = findRepoRoot()): string {
  return path.join(hekDir(root), "hek.sqlite");
}

export function runDir(runId: string, root = findRepoRoot()): string {
  return path.join(hekDir(root), "runs", runId);
}

export function sandboxDir(runId: string, root = findRepoRoot()): string {
  return path.join(hekDir(root), "sandboxes", runId);
}

export function tasksDir(root = findRepoRoot()): string {
  return path.join(root, "tasks");
}
