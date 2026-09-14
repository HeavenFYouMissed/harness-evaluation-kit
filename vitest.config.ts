import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@hek/core": path.resolve("packages/core/src/index.ts"),
      "@hek/runner": path.resolve("packages/runner/src/index.ts"),
      "@hek/evaluator": path.resolve("packages/evaluator/src/index.ts"),
      "@hek/adapters": path.resolve("packages/adapters/src/index.ts"),
    },
  },
  test: {
    include: ["packages/**/*.test.ts", "apps/cli/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
