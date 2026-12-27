import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Each test file gets its own in-memory Postgres (PGlite) and its own server on a random port.
    env: { PGLITE_DIR: "memory://", SIM_SECONDS_PER_MINUTE: "0.02", SIM_TICK_MS: "50", LLM_API_KEY: "", LLM_MODEL: "" },
  },
});
