import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@hek/core";
import { createApp } from "./server.ts";

describe("createApp", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "hek-ui-"));
    const dist = path.join(root, "apps/web/dist");
    const assets = path.join(dist, "assets");
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>built</title>");
    fs.writeFileSync(path.join(assets, "app-abc.js"), "console.log('ok')");
    fs.writeFileSync(path.join(assets, "app.css"), "body{color:red}");
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("serves hashed JS and CSS with the correct Content-Type", async () => {
    const app = createApp(root);
    const js = await app.request("/assets/app-abc.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/text\/javascript/);
    expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const css = await app.request("/assets/app.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toMatch(/text\/css/);
  });

  it("rejects path traversal under /assets", async () => {
    const app = createApp(root);
    const escaped = await app.request("/assets/../index.html");
    expect(escaped.status).toBe(404);
    const encoded = await app.request("/assets/%2e%2e/index.html");
    expect(encoded.status).toBe(404);
  });

  it("reports health and an array summary", async () => {
    const app = createApp(root);
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const summary = await app.request("/api/summary");
    expect(summary.status).toBe(200);
    const body = await summary.json();
    expect(Array.isArray(body)).toBe(true);
  });
});
