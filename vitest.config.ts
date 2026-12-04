import { defineConfig } from "vitest/config";

/**
 * Mirrors the node options of `createBaseInlineConfig` in `@n8n/vitest-config/node` (n8n monorepo).
 * When this project moves to `packages/frontend`, replace this file with:
 * `export default mergeConfig(defineConfig({}), vitestConfig)` from `@n8n/vitest-config/node`.
 */
export default defineConfig({
  test: {
    silent: true,
    globals: true,
    restoreMocks: true,
    environment: "node",
    testTimeout: 10_000,
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
