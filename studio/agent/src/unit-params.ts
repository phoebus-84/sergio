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

import { guardUnitNames, guardUnitNamesWithin, namesUnit } from "@studio/contracts/src/unit-address.mjs";

type Tool = { name: string; parameters?: unknown; execute: (...args: never[]) => unknown };

const SHOT_FOR = "what a clip was shot for, in a person's words (`INT. KITCHEN / DAY`): kept in the footage's log, compared and shown, never joined";

/**
 * The places of a tool's parameters where a word that names a unit elsewhere
 * is a document's own, handed on as data and never joined as a unit: each with
 * why. Everywhere else, at any depth and whatever the schema says, it is held.
 */
export const FREE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pva_comfyui_run: { "$.inputs": "a workflow's inputs, by the names it gives them", "$.batch[].inputs": "a workflow's inputs, of each run" },
  pva_edit_audio: { "$.recipe": "the edit's own document" },
  pva_edit_cut: { "$.ops": "a cut: a clip's `source.project` is a file's path in the film" },
  pva_footage: { "$.scene": SHOT_FOR, "$.annotate.scene": SHOT_FOR, "$.annotate.shot": SHOT_FOR },
  pva_ingest_footage: { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  pva_register_take: { "$.settings": "what the take was made with, kept as given" },
  pva_retarget_clip: { "$.map": "names of bones" },
  pva_run_job: { "$.units[].params": "a job's own parameters, checked by its declaration" },
  pva_set_style: { "$.set": "a style's values, by names of its own" },
  pva_synthesize_speech: { "$.voiceSettings": "a voice's settings, sent to its provider" },
  pva_update_unit: { "$.set": "a manifest's fields, `metadata` among them" },
};

/**
 * Hold the units a call names, by its values and not by its schema: what a
 * schema does not say, or says in a way nobody here reads, hides no name. An
 * optional name left empty is the tool's own to read, most take it as left
 * out; a required one is no name.
 */
function holdNames(tool: { name?: string; parameters?: unknown }, params: Record<string, unknown>, elsewhere: readonly string[] = []): void {
  const { required = [] } = (tool.parameters ?? {}) as { required?: string[] };
  guardUnitNames(Object.fromEntries(required.filter((word) => namesUnit(word) && params[word] === "").map((word) => [word, ""])));
  guardUnitNamesWithin(params, { free: [...Object.keys(FREE[tool.name ?? ""] ?? {}), ...elsewhere] });
}

/** The extension's API, with the names of a unit held for every tool it registers. `toolOf` finds the tool that a call asks about, for one that prices another's. */
export function holdingUnitNames<T extends object>(api: T, toolOf: (name: string) => { name?: string; parameters?: unknown } | undefined = () => undefined): T {
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: never[]) {
      const params = ((args as unknown[])[1] ?? {}) as Record<string, unknown>;
      // Another tool's call, held as that call would be.
      const asked = typeof params.tool === "string" && params.params && typeof params.params === "object" ? toolOf(params.tool) : undefined;
      holdNames(tool, params, asked ? ["$.params"] : []);
      if (asked) holdNames(asked, params.params as Record<string, unknown>);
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
