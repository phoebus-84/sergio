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

import * as path from "node:path";
import { isUnread } from "@studio/contracts/src/engine-records.mjs";
import { UnitNameError, workspacePath } from "@studio/contracts/src/layout.mjs";
import { PATH_ENGINE_ONLY, isEngineOnly, realPathOf } from "@studio/contracts/src/path-guard.mjs";
import { guardUnitNames, guardUnitNamesWithin, namesUnit } from "@studio/contracts/src/unit-address.mjs";
import { PathRefused } from "./trust-guards.js";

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
  pva_edit_cut: { "$.ops": "a cut: a clip's `source.project` is a file's path in the film, or in the episode's channel" },
  pva_footage: { "$.scene": SHOT_FOR, "$.annotate.scene": SHOT_FOR, "$.annotate.shot": SHOT_FOR },
  pva_ingest_footage: { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  pva_register_take: { "$.settings": "what the take was made with, kept as given" },
  pva_retarget_clip: { "$.map": "names of bones" },
  pva_run_job: { "$.units[].params": "a job's own parameters, checked by its declaration" },
  pva_set_approach: { "$.approach": "an approach's parts, held to their contract" },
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

/**
 * Refuse a call of which any text is a path into a folder that only the engine
 * reads (contracts engine-records.mjs, ADR-0103), by its values as the names
 * are, whichever parameter has it: by the text of it, and, where the library
 * is known, by where it leads from there and from each level the call names.
 */
async function holdFromEngineOnly(params: Record<string, unknown>, root?: string): Promise<void> {
  const { film, project, owner, channel, series, scene, episode, shot } = params as Record<string, string | undefined>;
  const names = [film || project || owner || channel, scene || series, shot || episode].map((name) => (typeof name === "string" && name !== "" ? name : undefined));
  const from = new Set<string>();
  if (root) {
    from.add(path.resolve(root));
    const [channel, series, episode] = names;
    for (const level of [{ channel }, { channel, series }, { channel, series, episode }]) {
      if (Object.values(level).some((name) => name === undefined)) break;
      try {
        from.add(workspacePath(root, level as { channel: string }));
      } catch (error) {
        // A word that names no unit here, a person's own text among them (FREE): there is no level of it to lead from.
        if (!(error instanceof UnitNameError)) throw error;
      }
    }
  }
  const refuse = (text: string) => new PathRefused(`Path "${text}" is in a folder only the engine reads`, PATH_ENGINE_ONLY);
  const library = root && await realPathOf(path.resolve(root));
  const left: unknown[] = [params];
  const seen = new Set<string>();
  while (left.length > 0) {
    const value = left.pop();
    if (value && typeof value === "object" && !ArrayBuffer.isView(value)) left.push(...Object.values(value));
    if (typeof value !== "string" || seen.has(value)) continue;
    seen.add(value);
    if (isUnread(value.split(/[\\/]/))) throw refuse(value);
    // A path has no line's end, and is not this long: prose is not looked for on the disk.
    if (!library || value === "" || value.length > 1024 || /[\0\n]/.test(value)) continue;
    for (const dir of from) if (isEngineOnly(library, await realPathOf(path.resolve(dir, value)))) throw refuse(value);
  }
}

/** The extension's API, with the names of a unit held for every tool it registers. `toolOf` finds the tool that a call asks about, for one that prices another's; `root` is the library, now. */
export function holdingUnitNames<T extends object>(api: T, toolOf: (name: string) => { name?: string; parameters?: unknown } | undefined = () => undefined, root?: () => string): T {
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: never[]) {
      const params = ((args as unknown[])[1] ?? {}) as Record<string, unknown>;
      // Another tool's call, held as that call would be.
      const asked = typeof params.tool === "string" && params.params && typeof params.params === "object" ? toolOf(params.tool) : undefined;
      holdNames(tool, params, asked ? ["$.params"] : []);
      if (asked) holdNames(asked, params.params as Record<string, unknown>);
      await holdFromEngineOnly(params, root?.());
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
