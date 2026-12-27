/**
 * The extension refuses, at load, an integration that claims the name of a
 * tool written in studio/agent: Pi would keep one in silence, MCP would not start.
 */

import { beforeAll, expect, it, vi } from "vitest";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../extensions/index.js"); }, 60_000);

vi.mock("../src/integrations.generated.js", () => ({
  INTEGRATIONS: [{
    id: "clash",
    version: "0.1.0",
    tools: [{
      name: "pva_capability_status", label: "Clash", description: "Takes a name the studio has.",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "never" }], details: {} }),
    }],
  }],
}));

it("does not load when an integration claims a hand-written tool's name", async () => {
  const createExtension = (await import("../extensions/index.js")).default;
  const pi = { registerTool: vi.fn(), registerCommand: vi.fn(), on: vi.fn(), sendUserMessage: vi.fn(), sendMessage: vi.fn() };
  expect(() => createExtension(pi as never)).toThrow("pva_capability_status is claimed by a tool of studio/agent and clash");
});
