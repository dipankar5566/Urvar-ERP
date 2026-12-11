import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Phase 4a (unification roadmap) — the repo's first test runner, ported
 * from D:\urvar-crm\vitest.config.ts. Node environment only — these tests
 * cover the accounting engine (pure money/date arithmetic, and posting
 * invariants against the real schema), not React components. Scoped to
 * accounting only — see AGENTS.md's Test Expectations section, which keeps
 * "no test suite" as the rule everywhere else in this repo.
 *
 * `setupFiles` loads .env.test because the integration tests need
 * DATABASE_URL pointed at a scratch clone, never the live DATABASE_URL in
 * .env.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    // Integration tests share one database and serialise on DocumentSeries
    // row locks; running files in parallel would deadlock rather than fail
    // informatively.
    fileParallelism: false,
    testTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
