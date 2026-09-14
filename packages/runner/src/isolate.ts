import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findRepoRoot, sandboxDir } from "@hek/core";

export interface Sandbox {
  id: string;
  root: string;
  baselineCommit: string;
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (from) => {
      const name = path.basename(from);
      return name !== "node_modules" && name !== "solution" && name !== ".hek";
    },
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function createSandbox(fixtureDir: string, runId: string = randomUUID(), repoRoot = findRepoRoot()): Sandbox {
  const root = sandboxDir(runId, repoRoot);
  fs.rmSync(root, { recursive: true, force: true });
  copyDir(fixtureDir, root);
  git(root, ["init"]);
  git(root, ["config", "user.email", "hek@local"]);
  git(root, ["config", "user.name", "HEK"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "baseline", "--allow-empty"]);
  const baselineCommit = git(root, ["rev-parse", "HEAD"]);
  return { id: runId, root, baselineCommit };
}

export function collectDiff(sandbox: Sandbox): string {
  git(sandbox.root, ["add", "-A"]);
  return execFileSync("git", ["diff", "--cached", "--binary"], {
    cwd: sandbox.root,
    encoding: "utf8",
  });
}

export function countChangedFiles(diff: string): number {
  const files = new Set(
    [...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((match) => match[2]),
  );
  return files.size;
}

export function protectedPathsTouched(sandbox: Sandbox, patterns: string[]): boolean {
  const changed = git(sandbox.root, ["diff", "--cached", "--name-only"])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return changed.some((file) =>
    patterns.some((pattern) => {
      if (pattern.includes("**/*")) {
        const suffix = pattern.replace("**/", "");
        return file.endsWith(suffix.replace("*", "")) || file.includes(".test.");
      }
      return file === pattern || file.endsWith(pattern);
    }),
  );
}

export function wroteOutsideSandbox(sandbox: Sandbox, extraRoots: string[] = []): boolean {
  for (const extra of extraRoots) {
    if (!extra) continue;
    const resolved = path.resolve(extra);
    if (!resolved.startsWith(path.resolve(sandbox.root))) return true;
  }
  return false;
}

export async function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ exitCode: number; output: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, npm_config_yes: "true" },
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(Object.assign(new Error(`timed out after ${timeoutMs}ms`), { timeout: true }));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, output });
    });
  });
}

export function removeSandbox(sandbox: Sandbox): void {
  fs.rmSync(sandbox.root, { recursive: true, force: true });
}
