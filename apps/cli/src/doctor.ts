import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { probeV3Code, readLiveEndpoints } from "@hek/adapters";
import { closeDb, findRepoRoot, hekDir, openDb } from "@hek/core";

const DEFAULT_BIN = "/Applications/V3Code.app/Contents/MacOS/V3Code";
const DEFAULT_BRIDGE =
  "/Applications/V3Code.app/Contents/Resources/app/.v3code/mcp/v3code-mcp-bridge.mjs";

function line(level: "ok" | "warn" | "fail", check: string, detail: string): string {
  return `[${level}] ${check} — ${detail}`;
}

function resolveCursorSdk(): string | null {
  try {
    const resolved = import.meta.resolve("@cursor/sdk");
    if (typeof resolved === "string") return resolved;
  } catch {
    // fall through to createRequire
  }
  try {
    return createRequire(import.meta.url).resolve("@cursor/sdk");
  } catch {
    return null;
  }
}

export async function runDoctor(): Promise<{ lines: string[]; failures: number }> {
  const root = findRepoRoot();
  const lines: string[] = [];
  let failures = 0;

  if (process.version) {
    lines.push(line("ok", "node", process.version));
  } else {
    lines.push(line("fail", "node", "unable to determine Node.js version"));
    failures += 1;
  }

  try {
    const version = execFileSync("git", ["--version"], { encoding: "utf8" }).trim();
    lines.push(line("ok", "git", version));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    lines.push(line("fail", "git", `not on PATH (${detail})`));
    failures += 1;
  }

  try {
    const dir = hekDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.doctor-write-${process.pid}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    lines.push(line("ok", ".hek writable", dir));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    lines.push(line("fail", ".hek writable", detail));
    failures += 1;
  }

  try {
    openDb(root);
    closeDb(root);
    lines.push(line("ok", "sqlite", "better-sqlite3 opened"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    lines.push(line("fail", "sqlite", detail));
    failures += 1;
  }

  const bin = process.env.V3CODE_BIN ?? DEFAULT_BIN;
  if (fs.existsSync(bin)) {
    lines.push(line("ok", "V3Code binary", bin));
  } else {
    lines.push(line("warn", "V3Code binary", `missing: ${bin}`));
  }

  const bridge = process.env.V3CODE_MCP_BRIDGE ?? DEFAULT_BRIDGE;
  if (fs.existsSync(bridge)) {
    lines.push(line("ok", "V3Code bridge", bridge));
  } else {
    lines.push(line("warn", "V3Code bridge", `missing: ${bridge}`));
  }

  const probe = await probeV3Code();
  const urls = readLiveEndpoints()
    .map((item) => item.url)
    .filter((url): url is string => Boolean(url));
  const endpointDetail = urls.length > 0 ? urls.join(", ") : "none";
  if (probe.ok) {
    lines.push(line("ok", "V3Code running", `running; endpoints: ${endpointDetail}`));
  } else {
    lines.push(line("warn", "V3Code running", `${probe.reason ?? "not running"}; endpoints: ${endpointDetail}`));
  }

  const keySet = Boolean(process.env.CURSOR_API_KEY);
  lines.push(line(keySet ? "ok" : "warn", "CURSOR_API_KEY", keySet ? "set" : "not set"));

  const sdk = resolveCursorSdk();
  if (sdk) {
    lines.push(line("ok", "@cursor/sdk", "resolvable"));
  } else {
    lines.push(line("warn", "@cursor/sdk", "not installed: pnpm add @cursor/sdk --filter @hek/adapters"));
  }

  const liveSet = Boolean(process.env.HEK_LIVE);
  lines.push(line(liveSet ? "warn" : "ok", "HEK_LIVE", liveSet ? "set" : "not set"));

  return { lines, failures };
}
