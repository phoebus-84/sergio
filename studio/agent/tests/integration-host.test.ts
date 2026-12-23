/**
 * Integrations (ADR-0074): a folder under integrations/ becomes Pi's tools,
 * and the MCP server's, from its description alone, and each call is handed
 * what it needs: its unit, the services, the signal, onUpdate and the call's id.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { spawnSync } from "node:child_process";
import { publishedSchema, registerIntegrations } from "../src/integration-host.js";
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
  it("is a folder: the generator lists it, and its tool is registered with the unit's parameters added and resolved", async () => {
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
    description: "Says which unit it works in.",
    unit: true,
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(params, call) {
      call.onUpdate?.({ message: "half" });
      return { content: [{ type: "text", text: call.unit.label + " at " + call.unit.dir }], details: { params, call } };
    },
  }],
};
`);
    // What \`npm run integrations:generate\` does, and \`bun install\`: list it, link it.
    const generator = fileURLToPath(new URL("../../../tools/gen-integrations.mjs", import.meta.url));
    mkdirSync(join(checkout, "studio", "agent", "src"), { recursive: true });
    write(join(checkout, "studio", "agent", "package.json"), JSON.stringify({ name: "@studio/agent", dependencies: {} }));
    const ran = spawnSync(process.execPath, [generator, `--root=${checkout}`], { encoding: "utf-8" });
    expect(ran.status, ran.stderr).toBe(0);
    const generated = join(checkout, "studio", "agent", "src", "integrations.generated.ts");
    mkdirSync(join(checkout, "node_modules", "@integration"), { recursive: true });
    symlinkSync(join(checkout, "integrations", "echo-unit"), join(checkout, "node_modules", "@integration", "echo-unit"), "junction");

    const { INTEGRATIONS: found } = await import(/* @vite-ignore */ generated) as { INTEGRATIONS: readonly unknown[] };
    const pi = mockPi();
    const library = join(dir, "library");
    registerIntegrations(pi.api, found, { libraryRoot: () => library });

    const tool = pi.tools.get("pva_echo_unit")!;
    expect([...pi.tools.keys()]).toEqual(["pva_echo_unit"]);
    expect([tool.label, tool.description]).toEqual(["Echo Unit", "Says which unit it works in."]);
    const schema = JSON.parse(JSON.stringify(tool.parameters));
    expect(Object.keys(schema.properties)).toEqual(["channel", "series", "episode", "source", "text"]);
    expect(schema.required).toEqual(["channel", "text"]);

    const updates: unknown[] = [];
    const signal = new AbortController().signal;
    const result = await tool.execute("call-1", { channel: "c", series: "s", episode: "e", text: "hi" }, signal, (u: unknown) => updates.push(u));
    expect(result.content[0]!.text).toBe(`c/s/e at ${join(library, "c", "series", "s", "episodes", "e")}`);
    const { params, call } = result.details as { params: unknown; call: { toolCallId: string; signal: unknown; services: unknown } };
    // The tool never sees the studio's words: only its own parameters, and the unit's folder and label.
    expect(params).toEqual({ text: "hi" });
    expect(call.toolCallId).toBe("call-1");
    expect(call.signal).toBe(signal);
    expect(Object.keys(call.services as object).sort()).toEqual(["files", "keys", "models", "money", "paths", "rented"]);
    expect(updates).toEqual([{ message: "half" }]);
    // What a call receives is made for that call.
    const again = await tool.execute("call-2", { channel: "c", series: "s", episode: "e", text: "hi" });
    expect((again.details as { call: unknown }).call).not.toBe(call);
    // The unit keeps the studio's rules: a name that is not a slug never becomes a path.
    await expect(tool.execute("call-3", { channel: "../c", series: "s", episode: "e", text: "x" })).rejects.toThrow('"../c" is not a slug');
  });
});

describe("registerIntegrations", () => {
  const tool = (name: string, extra: Record<string, unknown> = {}) => ({
    name, label: "T", description: "A tool.", parameters: { type: "object", properties: {} },
    execute: async (params: unknown, call: unknown) => ({ content: [{ type: "text" as const, text: "ok" }], details: { params, call } }),
    ...extra,
  });

  it("hands a tool that works in no unit its parameters as they came, and no unit", async () => {
    const pi = mockPi();
    registerIntegrations(pi.api, [{ id: "plain", version: "0.1.0", tools: [tool("pva_plain")] }]);
    const result = await pi.tools.get("pva_plain")!.execute("c", { channel: "kept" });
    const { params, call } = result.details as { params: unknown; call: object };
    expect(params).toEqual({ channel: "kept" });
    expect("unit" in call).toBe(false);
    expect(pi.tools.get("pva_plain")!.parameters).toEqual({ type: "object", properties: {} });
  });

  it("names a unit with a budget by channel, series and episode, all required, as the studio's paid tools always have", () => {
    const paid = tool("pva_paid", { unit: "budgeted", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } });
    const schema = JSON.parse(JSON.stringify(publishedSchema(paid as never)));
    expect(schema).toEqual({
      type: "object",
      required: ["channel", "series", "episode", "name"],
      properties: {
        channel: { type: "string", description: "Channel slug" },
        series: { type: "string", description: "Series slug" },
        episode: { type: "string", description: "Episode slug" },
        name: { type: "string" },
      },
    });
  });

  it("registers nothing when a description is not valid, and says what is wrong", () => {
    const pi = mockPi();
    expect(() => registerIntegrations(pi.api, [{ id: "good", version: "0.1.0", tools: [tool("pva_good")] }, { id: "Bad", version: "1", tools: [] }]))
      .toThrow(/integrations not registered:\n- Bad: id must be a slug[\s\S]*version must be semver/);
    expect(pi.tools.size).toBe(0);
  });

  it("refuses a tool name two integrations claim, or one a tool of the studio has", () => {
    const pi = mockPi();
    expect(() => registerIntegrations(pi.api, [{ id: "one", version: "0.1.0", tools: [tool("pva_same")] }, { id: "two", version: "0.1.0", tools: [tool("pva_same")] }]))
      .toThrow("pva_same is claimed by one and two");
    expect(() => registerIntegrations(pi.api, [{ id: "one", version: "0.1.0", tools: [tool("pva_version")] }], { taken: new Set(["pva_version"]) }))
      .toThrow("pva_version is claimed by a tool of studio/agent and one");
    expect(pi.tools.size).toBe(0);
  });

  it("refuses a unit tool whose parameters name the unit's own", () => {
    const pi = mockPi();
    const clash = tool("pva_clash", { unit: true, parameters: { type: "object", properties: { channel: { type: "string" } } } });
    expect(() => registerIntegrations(pi.api, [{ id: "one", version: "0.1.0", tools: [clash] }]))
      .toThrow("one: pva_clash works in a unit, so its parameters may not name channel: the studio adds them");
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
        expect(served?.inputSchema).toEqual(JSON.parse(JSON.stringify(publishedSchema(described))));
      }
    }

    // pva_render_graphics reads its unit inside its own try: a name that is not a slug is refused as before the move.
    const refusal = async (channel: string) => {
      const refused = await client.callTool({ name: "pva_render_graphics", arguments: { channel, series: "s", episode: "e", contentKind: "overlay", text: "t" } });
      expect(refused.isError).toBe(true);
      return refused.content;
    };
    expect(await refusal("a b")).toEqual([{ type: "text", text: '❌ Failed: "a b" is not a slug' }]);
    // One that is no folder's name is refused before the tool is asked, in the words every tool's is (src/unit-params.ts).
    expect(await refusal("../x")).toEqual([{ type: "text", text: '"../x" is no name of a unit: one folder\'s name, without a slash, a backslash or `..`, that does not begin with `.` or `_`' }]);
  });
});
