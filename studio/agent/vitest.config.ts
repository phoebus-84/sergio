import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globals: true,
    setupFiles: ["tests/setup/provider-fetch.ts", "tests/setup/own-services.ts"],
    // Built, they would load a guard of their own, past what the setup says.
    server: { deps: { inline: [/packages\/(fal-media|worldlabs-atlas)\/dist\//] } },
  },
});
