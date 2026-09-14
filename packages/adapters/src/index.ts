import type { HarnessAdapter } from "./types.ts";
import { mockAdapter } from "./mock.ts";
import { v3codeMcpAdapter } from "./v3code-mcp.ts";
import { cursorSdkAdapter } from "./cursor-sdk.ts";

export * from "./types.ts";
export * from "./mock.ts";
export * from "./v3code-mcp.ts";
export * from "./cursor-sdk.ts";
export * from "./normalize.ts";

const adapters: Record<string, HarnessAdapter> = {
  mock: mockAdapter,
  "v3code-mcp": v3codeMcpAdapter,
  "cursor-sdk": cursorSdkAdapter,
};

export function getAdapter(id: string): HarnessAdapter {
  const adapter = adapters[id];
  if (!adapter) {
    throw new Error(`Unknown adapter '${id}'. Known: ${Object.keys(adapters).join(", ")}`);
  }
  return adapter;
}

export function listAdapters(): string[] {
  return Object.keys(adapters);
}
