// ---------------------------------------------------------------------------
// The unit a tool is given, held to the library before the tool runs
// ---------------------------------------------------------------------------
// A tool makes a path of the names it is given, each in its own place: some
// asked a slug of them, some looked for a `/`, some neither, and none asked
// whether the folder was a link out of the library. So they are held once,
// where every tool is registered, by the guard the gateway holds a request's
// address by (contracts unit-address.mjs): under Pi, over MCP, from
// `studio:tool` and in a run the operator asks of the gateway alike.
// ---------------------------------------------------------------------------

import { guardNamedUnits, namesUnit } from "@studio/contracts/src/unit-address.mjs";
import { libraryRootNow } from "./integration-host.js";

type Tool = { name: string; parameters?: unknown; execute: (...args: never[]) => unknown };

/** What of a tool's parameters its schema has, and which of them it requires. */
function schemaOf(tool: { parameters?: unknown }): { properties: Record<string, unknown>; required: readonly string[] } {
  const { properties = {}, required = [] } = (tool.parameters ?? {}) as { properties?: Record<string, unknown>; required?: string[] };
  return { properties, required };
}

/**
 * The names a call gives, by the tool's own schema: `source` is a channel's
 * shared material only where it stands instead of an episode (elsewhere it is
 * where a shot or a skill comes from). An optional name left empty is the
 * tool's own to read: most take it as left out.
 */
function namesGiven(tool: { parameters?: unknown }, params: Record<string, unknown>) {
  const { properties, required } = schemaOf(tool);
  const has = (word: string) => Object.hasOwn(properties, word);
  const given = Object.fromEntries(Object.entries(params).filter(([word, name]) => namesUnit(word) && has(word) && (name !== "" || required.includes(word))));
  const source = has("source") && has("episode") && params.source !== "" ? params.source : undefined;
  return { ...given, ...(source !== undefined && source !== null ? { source } : {}) };
}

/** The extension's API, with every tool it registers held to units of the library. `toolOf` finds the tool that a call asks about, for one that prices another's. */
export function heldToLibrary<T extends object>(api: T, toolOf: (name: string) => { parameters?: unknown } | undefined = () => undefined): T {
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: never[]) {
      const params = ((args as unknown[])[1] ?? {}) as Record<string, unknown>;
      await guardNamedUnits(libraryRootNow(), namesGiven(tool, params));
      const asked = typeof params.tool === "string" ? toolOf(params.tool) : undefined;
      if (asked && params.params && typeof params.params === "object") await guardNamedUnits(libraryRootNow(), namesGiven(asked, params.params as Record<string, unknown>));
      return tool.execute(...args);
    },
  });
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
