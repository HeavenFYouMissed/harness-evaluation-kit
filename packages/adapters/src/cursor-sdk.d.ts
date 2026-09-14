/**
 * Ambient, deliberately loose typing of the optional `@cursor/sdk` dependency (public beta).
 * The package is not installed in this repo; `cursor-sdk.ts` pulls this file in with a
 * triple-slash reference (tsc drops a `.d.ts` that shares its basename with a `.ts` file from
 * `include`). Everything the adapter touches is declared here; anything else is `unknown`.
 * Source of truth for the shapes: the Cursor SDK skill / cursor.com/docs/sdk/typescript.
 */
declare module "@cursor/sdk" {
  /** Terminal result of `run.wait()` / `Agent.prompt()`. `status` is "finished" | "error" | "cancelled" | … */
  export interface RunResult {
    id?: string;
    status?: string;
    usage?: unknown;
    result?: unknown;
    [key: string]: unknown;
  }

  /** One `run.stream()` message. Assistant events are `{ type: "assistant", message: { content: [{ type: "text", text }] } }`. */
  export interface SDKMessage {
    type?: string;
    [key: string]: unknown;
  }

  export type RunOperation = "stream" | "wait" | "cancel" | "conversation" | (string & {});

  export interface Run {
    readonly id?: string;
    stream(): AsyncIterable<SDKMessage>;
    wait(): Promise<RunResult>;
    cancel?(): Promise<void>;
    /** Not every operation is supported on every runtime / rehydrated run: guard before calling. */
    supports?(operation: RunOperation): boolean;
    unsupportedReason?(operation: RunOperation): string | undefined;
    conversation?(): Promise<unknown>;
  }

  export interface AgentInstance {
    readonly agentId?: string;
    send(prompt: string, options?: Record<string, unknown>): Promise<Run>;
    getRun?(runId: string): Promise<Run>;
    [Symbol.asyncDispose]?(): Promise<void>;
  }

  export interface LocalAgentOptions {
    cwd: string;
    /** Default `[]` = inline config only; "all" loads project/user/team settings from the caller's machine. */
    settingSources?: "all" | string[];
    [key: string]: unknown;
  }

  export interface AgentOptions {
    apiKey?: string;
    model?: { id: string; [key: string]: unknown };
    local?: LocalAgentOptions;
    cloud?: Record<string, unknown>;
    mcpServers?: unknown;
    [key: string]: unknown;
  }

  export const Agent: {
    create(options: AgentOptions): Promise<AgentInstance>;
    prompt(prompt: string, options: AgentOptions): Promise<RunResult>;
    resume(agentId: string, options: AgentOptions): Promise<AgentInstance>;
    get?(agentId: string, options?: Record<string, unknown>): Promise<unknown>;
    getRun?(runId: string, options?: Record<string, unknown>): Promise<Run>;
    list?(options?: Record<string, unknown>): Promise<unknown>;
  };

  /** Thrown when a run never started (auth, config, network). `result.status === "error"` means it ran and failed. */
  export class CursorAgentError extends Error {
    readonly isRetryable: boolean;
    readonly code?: string;
    readonly status?: number;
    constructor(message: string, options?: Record<string, unknown>);
  }

  export const Cursor: {
    models: {
      /** Lists model ids / parameter definitions for the calling account. */
      list(options?: { apiKey?: string; [key: string]: unknown }): Promise<unknown>;
    };
    [key: string]: unknown;
  };
}
