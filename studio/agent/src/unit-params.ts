// ---------------------------------------------------------------------------
// The names of the unit a tool is given, held before the tool runs (ADR-0097)
// ---------------------------------------------------------------------------
// A tool makes a path of the names it is given, each in its own place: some
// asked a slug of them, some looked for a `/`, some neither. So they are held
// once, where every tool is registered, by the guard the gateway holds a
// request's address by (contracts unit-address.mjs): under Pi, over MCP, from
// `studio:tool` and in a run the operator asks of the gateway alike. What a
// tool asks of the names beyond that, and of the links on the way to its
// files (#280), stays the tool's.
// ---------------------------------------------------------------------------

import { guardUnitNames, namesUnit } from "@studio/contracts/src/unit-address.mjs";

type Tool = { name: string; parameters?: unknown; execute: (...args: never[]) => unknown };

/**
 * Hold the names a call gives, by the tool's own schema: `source` is a
 * channel's shared material only where it stands instead of an episode
 * (elsewhere it is where a shot or a skill comes from). An optional name left
 * empty is the tool's own to read: most take it as left out.
 */
function holdNames(tool: { parameters?: unknown }, params: Record<string, unknown>): void {
  const { properties = {}, required = [] } = (tool.parameters ?? {}) as { properties?: Record<string, unknown>; required?: string[] };
  const has = (word: string) => Object.hasOwn(properties, word);
  const given = Object.entries(params).filter(([word, name]) => (namesUnit(word) || word === "source") && has(word) && (name !== "" || required.includes(word)));
  guardUnitNames(Object.fromEntries(given), { sourceIsUnit: has("source") && has("episode") });
}

/** The extension's API, with the names of a unit held for every tool it registers. `toolOf` finds the tool that a call asks about, for one that prices another's. */
export function holdingUnitNames<T extends object>(api: T, toolOf: (name: string) => { parameters?: unknown } | undefined = () => undefined): T {
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: never[]) {
      const params = ((args as unknown[])[1] ?? {}) as Record<string, unknown>;
      holdNames(tool, params);
      const asked = typeof params.tool === "string" ? toolOf(params.tool) : undefined;
      if (asked && params.params && typeof params.params === "object") holdNames(asked, params.params as Record<string, unknown>);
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
