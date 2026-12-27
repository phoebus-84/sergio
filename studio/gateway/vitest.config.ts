import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Every event the gateway publishes in a test is held to its schema (#183).
    // The agent's tools run here too, and a provider is a test's own `fetch`: the agent's setup shows it to the guard.
    setupFiles: ["test/support/hold-events.ts", "test/support/no-real-pi.ts", "../agent/tests/setup/provider-fetch.ts", "../agent/tests/setup/own-services.ts", "test/support/own-worker.ts"],
    server: { deps: { inline: [/packages\/(fal-media|worldlabs-atlas)\/dist\//] } },
    // These start a real Fastify server and open real sockets. A cold CI
    // runner needs more than 10s for that; the first run on GitHub Actions
    // failed with "Hook timed out in 10000ms" while passing locally.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
