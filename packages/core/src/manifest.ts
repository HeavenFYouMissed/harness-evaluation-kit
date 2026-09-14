import os from "node:os";
import process from "node:process";

export interface RunManifest {
  hekVersion: string;
  createdAt: string;
  os: string;
  arch: string;
  node: string;
  cwd: string;
  suiteId: string;
  adapters: string[];
  modelFamily: string | null;
  seed: number;
}

export function buildManifest(input: {
  suiteId: string;
  adapters: string[];
  modelFamily?: string | null;
  seed?: number;
}): RunManifest {
  return {
    hekVersion: "0.1.0",
    createdAt: new Date().toISOString(),
    os: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    node: process.version,
    cwd: process.cwd(),
    suiteId: input.suiteId,
    adapters: input.adapters,
    modelFamily: input.modelFamily ?? null,
    seed: input.seed ?? 0,
  };
}
