# Third-party licenses

Populated from the lockfile after `pnpm install` (licenses re-checked against `node_modules` on 2026-09-13). Direct runtime dependencies first, then build/test tooling:

| Package | Role | License |
| --- | --- | --- |
| zod | schemas | MIT |
| yaml | task YAML | ISC |
| better-sqlite3 | local store (native module; built via `pnpm.onlyBuiltDependencies`) | MIT |
| commander | CLI | MIT |
| hono | local API | MIT |
| @hono/node-server | local API | MIT |
| @modelcontextprotocol/sdk | V3Code MCP client | MIT |
| react / react-dom | dashboard | MIT |
| vite | dashboard build | MIT |
| @vitejs/plugin-react | dashboard build | MIT |
| vitest | tests | MIT |
| typescript | types | Apache-2.0 |
| tsx | CLI runner | MIT |
| turbo | task runner | MIT |

HEK does not vendor Harbor, Inspect, SWE-bench, Aider, or Cursor IDE source.
`@cursor/sdk` is an optional peer loaded at runtime when present; it is not required to install or smoke-test HEK.
