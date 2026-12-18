/**
 * Integrations (ADR-0074): a folder under integrations/ becomes Pi's tools,
 * and the MCP server's, from its description alone, and each call is handed
 * the studio's services.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { spawnSync } from "node:child_process";
import { registerIntegrations, studioServices } from "../src/integration-host.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { createPvaServer } from "../mcp/server.js";
import { createModelRegistry } from "../mcp/credentials.js";

// Under this workspace's node_modules, not the system's temp folder: Vitest does not load a module
// written outside the project while it runs, and the generated list has to be loaded to be proved.
const SCRATCH = fileURLToPath(new URL("../node_modules/.cache/integration-host/", import.meta.url));

let dir: string;
beforeEach(() => {
  mkdirSync(SCRATCH, { recursive: true });
  dir = mkdtempSync(SCRATCH);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Registered {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  execute(toolCallId: string, params: unknown, signal?: AbortSignal, onUpdate?: unknown, ctx?: unknown): Promise<{ content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean }>;
}
function mockPi() {
  const tools = new Map<string, Registered>();
  return { tools, api: { registerTool: (tool: Registered) => tools.set(tool.name, tool) } as never };
}

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("a new integration", () => {
  it("is a folder: the generator lists it, and it is registered with the studio's services", async () => {
    // A checkout with one integration, written as anyone would write one, and no other file touched.
    const checkout = join(dir, "checkout");
    write(join(checkout, "integrations", "echo-unit", "package.json"), JSON.stringify({
      name: "@integration/echo-unit", version: "0.2.0", type: "module", exports: { ".": "./src/index.js" },
    }));
    write(join(checkout, "integrations", "echo-unit", "src", "index.js"), `export default {
  id: "echo-unit",
  version: "0.2.0",
  tools: [{
    name: "pva_echo_unit",
    label: "Echo Unit",
    description: "Says which unit the parameters name.",
    parameters: { type: "object", properties: { channel: { type: "string" }, series: { type: "string" }, episode: { type: "string" } }, required: ["channel"] },
    async execute(params, services, call) {
      const unit = services.unit.of(params);
      return { content: [{ type: "text", text: unit.label + " at " + unit.dir }], details: { toolCallId: call.toolCallId } };
    },
  }],
};
`);
    // What `bun install` does: run the generator, and link the workspace.
    const generator = fileURLToPath(new URL("../../../tools/gen-integrations.mjs", import.meta.url));
    mkdirSync(join(checkout, "studio", "agent", "src"), { recursive: true });
    const ran = spawnSync(process.execPath, [generator, `--root=${checkout}`], { encoding: "utf-8" });
    expect(ran.status, ran.stderr).toBe(0);
    const generated = join(checkout, "studio", "agent", "src", "integrations.generated.ts");
    mkdirSync(join(checkout, "node_modules", "@integration"), { recursive: true });
    symlinkSync(join(checkout, "integrations", "echo-unit"), join(checkout, "node_modules", "@integration", "echo-unit"), "junction");

    const { INTEGRATIONS: found } = await import(/* @vite-ignore */ generated) as { INTEGRATIONS: readonly unknown[] };
    const pi = mockPi();
    const library = join(dir, "library");
    registerIntegrations(pi.api, found, studioServices(library));

    const tool = pi.tools.get("pva_echo_unit")!;
    expect([...pi.tools.keys()]).toEqual(["pva_echo_unit"]);
    expect([tool.label, tool.description]).toEqual(["Echo Unit", "Says which unit the parameters name."]);
    const result = await tool.execute("call-1", { channel: "c", series: "s", episode: "e" });
    expect(result.content[0]!.text).toBe(`c/s/e at ${join(library, "c", "series", "s", "episodes", "e")}`);
    expect(result.details).toEqual({ toolCallId: "call-1" });
    // The services keep the studio's rules: a name that is not a slug never becomes a path.
    await expect(tool.execute("call-2", { channel: "../c", series: "s", episode: "e" })).rejects.toThrow('"../c" is not a slug');
  });
});

describe("registerIntegrations", () => {
  const tool = (name: string) => ({
    name, label: "T", description: "A tool.", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
  });

  it("registers nothing when a description is not valid, and says what is wrong", () => {
    const pi = mockPi();
    expect(() => registerIntegrations(pi.api, [{ id: "good", version: "0.1.0", tools: [tool("pva_good")] }, { id: "Bad", version: "1", tools: [] }]))
      .toThrow(/integrations not registered:\n- Bad: id must be a slug[\s\S]*version must be semver/);
    expect(pi.tools.size).toBe(0);
  });

  it("refuses a tool name two integrations claim", () => {
    const pi = mockPi();
    expect(() => registerIntegrations(pi.api, [{ id: "one", version: "0.1.0", tools: [tool("pva_same")] }, { id: "two", version: "0.1.0", tools: [tool("pva_same")] }]))
      .toThrow("pva_same is claimed by one and two");
    expect(pi.tools.size).toBe(0);
  });
});

describe("the integrations of this checkout", () => {
  it("are served over MCP, with their schemas, and handed the studio's unit", async () => {
    const library = join(dir, "library");
    const pva = await createPvaServer({
      extension: new URL("../extensions/index.ts", import.meta.url).href,
      cwd: dir,
      env: { AVG_CLAUDE_STATE_DIR: join(dir, "state"), AVG_LIBRARY_ROOT: library },
      modelRegistry: createModelRegistry({ env: {}, piRegistry: async () => null, codexCli: () => undefined }),
      log: () => {},
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await pva.server.connect(serverSide);
    await client.connect(clientSide);

    const { tools } = await client.listTools();
    for (const integration of INTEGRATIONS) {
      for (const described of integration.tools) {
        const served = tools.find((t) => t.name === described.name);
        expect(served?.description).toBe(described.description);
        expect(served?.inputSchema).toEqual(JSON.parse(JSON.stringify(described.parameters)));
      }
    }

    // pva_render_graphics asks the unit service; a name that is not a slug is refused as before the move.
    const refused = await client.callTool({ name: "pva_render_graphics", arguments: { channel: "../x", series: "s", episode: "e", contentKind: "overlay", text: "t" } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: "text", text: '❌ Failed: "../x" is not a slug' }]);
  });
});
