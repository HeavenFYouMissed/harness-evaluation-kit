import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, openDb } from "./store.ts";

const roots: string[] = [];

afterEach(() => {
  closeDb();
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("openDb cache", () => {
  it("keys the connection cache by resolved db path", () => {
    const a = fs.mkdtempSync(path.join("/tmp", "hek-db-a-"));
    const b = fs.mkdtempSync(path.join("/tmp", "hek-db-b-"));
    roots.push(a, b);

    const firstA = openDb(a);
    const secondA = openDb(a);
    const firstB = openDb(b);
    expect(secondA).toBe(firstA);
    expect(firstB).not.toBe(firstA);

    closeDb(a);
    const reopenedA = openDb(a);
    expect(reopenedA).not.toBe(firstA);
    expect(openDb(b)).toBe(firstB);
  });
});
