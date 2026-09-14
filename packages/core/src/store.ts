import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { NormalizedRun } from "./schema.ts";
import { dbPath, hekDir, runDir } from "./paths.ts";
import { redact, redactDeep } from "./redact.ts";

export interface StoredRun extends NormalizedRun {
  suiteId: string;
  createdAt: string;
}

const cached = new Map<string, Database.Database>();

function resolvedDbPath(root?: string): string {
  return path.resolve(dbPath(root));
}

export function openDb(root?: string): Database.Database {
  const file = resolvedDbPath(root);
  const existing = cached.get(file);
  if (existing) return existing;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      suite_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      harness TEXT NOT NULL,
      model TEXT,
      model_family TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_suite ON runs(suite_id, task_id, harness);
  `);
  cached.set(file, db);
  return db;
}

export function closeDb(root?: string): void {
  if (root === undefined) {
    for (const db of cached.values()) db.close();
    cached.clear();
    return;
  }
  const file = resolvedDbPath(root);
  const db = cached.get(file);
  if (!db) return;
  db.close();
  cached.delete(file);
}

export function persistRun(
  run: NormalizedRun,
  suiteId: string,
  root?: string,
  options?: { createdAt?: string },
): StoredRun {
  const safe = redactDeep(run);
  const stored: StoredRun = {
    ...safe,
    suiteId,
    createdAt: options?.createdAt ?? new Date().toISOString(),
  };
  const dir = runDir(run.id, root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify(stored, null, 2));
  fs.writeFileSync(path.join(dir, "diff.patch"), stored.diff ?? "");
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(stored.transcript, null, 2));
  if (stored.terminalOutput) {
    fs.writeFileSync(path.join(dir, "terminal.log"), redact(stored.terminalOutput));
  }

  const db = openDb(root);
  db.prepare(
    `INSERT OR REPLACE INTO runs
      (id, suite_id, task_id, harness, model, model_family, status, created_at, payload)
      VALUES (@id, @suite_id, @task_id, @harness, @model, @model_family, @status, @created_at, @payload)`,
  ).run({
    id: stored.id,
    suite_id: suiteId,
    task_id: stored.taskId,
    harness: stored.harness,
    model: stored.model,
    model_family: stored.modelFamily,
    status: stored.status,
    created_at: stored.createdAt,
    payload: JSON.stringify(stored),
  });
  return stored;
}

export function listRuns(root?: string): StoredRun[] {
  const db = openDb(root);
  const rows = db.prepare(`SELECT payload FROM runs ORDER BY created_at DESC`).all() as Array<{
    payload: string;
  }>;
  return rows.map((row) => JSON.parse(row.payload) as StoredRun);
}

export function getRun(id: string, root?: string): StoredRun | undefined {
  const db = openDb(root);
  const row = db.prepare(`SELECT payload FROM runs WHERE id = ?`).get(id) as
    | { payload: string }
    | undefined;
  return row ? (JSON.parse(row.payload) as StoredRun) : undefined;
}

export function ensureHekDir(root?: string): string {
  const dir = hekDir(root);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
