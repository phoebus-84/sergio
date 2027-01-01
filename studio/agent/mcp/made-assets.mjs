// ---------------------------------------------------------------------------
// The assets a call of a tool is asked for, told from its parameters (ADR-0105)
// ---------------------------------------------------------------------------
// Each tool that generates an asset names it by a parameter of its own (a
// `sceneId`, a `shotId`, a `name`). This is the one table of them: by it a
// run keeps the prompt it was given beside the unit's other prompts, its line
// in the journal says what it was for, the gateway lets two runs of one tool
// work at once on different assets, and the listing of a unit's generations
// reads what an older line does not say.
//
// Not in it: what transforms or assembles files and is asked of no asset by
// name (a cut's render, an episode's, a stitch, a mix, a rig's sheet, a step
// of a location's set). Plain JavaScript, and no tool is loaded for it: the
// gateway reads it before it needs any. tests/generations.test.ts holds the
// two lists to what the engine registers.
// ---------------------------------------------------------------------------

import { assetOfFile, isAsset, isGivenName, runName } from "@studio/contracts/src/generation-assets.mjs";
import places from "./made-assets.json" with { type: "json" };

/** @typedef {{ asset: string | null, kind: string, key: string, at: string, textAt?: string, text?: string, code?: string, params: Record<string, unknown> }} Asked */

const text = (value) => (typeof value === "string" && value !== "" ? value : undefined);

/** One asset in a folder, named by one parameter, as its tool takes a name; its text by another. */
const named = ({ kind, folder, by, longest, text: says }) => (params) => {
  if (!isGivenName(params[by], longest)) return [];
  const asset = `${folder}/${params[by]}`;
  return [{ asset, kind, key: asset, at: "$", ...(says && text(params[says]) !== undefined ? { text: params[says], textAt: `$.${says}` } : {}), params }];
};

/** Each of a list's items as a call of its own, with what the call says beside the list; the call itself when it has none. */
const each = (list, one) => (params) => {
  const { [list]: items, ...rest } = params;
  if (!Array.isArray(items)) return one(params);
  return items.flatMap((item, i) => (item && typeof item === "object" ? one({ ...rest, ...item }) : []).map((asked) => {
    const at = `$.${list}[${i}]`;
    return { ...asked, at, ...(asked.textAt ? { textAt: `${at}${asked.textAt.slice(1)}` } : {}) };
  }));
};

/** The words among a workflow's inputs: the names the studio's own give them. */
export const wordsOfInputs = (inputs) => (inputs && typeof inputs === "object" ? text(inputs.prompt) ?? text(inputs.text) : undefined);

/** A workflow says the folder of what it makes, which its file has: known here only when the call names one. The tool says the asset once it has read it. */
const workflow = (params) => {
  const { name } = params;
  if (!isGivenName(name)) return [];
  const folder = text(params.folder)?.replace(/\\/g, "/").replace(/\/+$/, "");
  const asset = folder !== undefined && isAsset(`${folder}/${name}`) ? `${folder}/${name}` : null;
  const says = wordsOfInputs(params.inputs);
  // By its name alone: a call that says the folder and one that does not may be for one file.
  // What it makes is the workflow's to say: the tool does, once it has read it.
  return [{ asset, kind: "unknown", key: name, at: "$", ...(says !== undefined ? { text: says, textAt: text(params.inputs.prompt) !== undefined ? "$.inputs.prompt" : "$.inputs.text" } : {}), params }];
};

/** A piece's render: where it goes unless the call says (@studio/episode's `outputPath`), made from the piece's code. */
const piece = (params) => {
  const path = text(params.path)?.replace(/\\/g, "/");
  if (path === undefined) return [];
  const asset = assetOfFile(text(params.output)?.replace(/\\/g, "/") ?? `assets/sounds/${path.split("/").at(-1).replace(/\.strudel$/, "")}.wav`);
  return isAsset(asset) ? [{ asset, kind: "music", key: asset, at: "$", ...(isAsset(assetOfFile(path)) ? { code: path } : {}), params }] : [];
};

/** What each tool that generates an asset is asked for, from its parameters: where it puts what it makes and which parameter names it (made-assets.json), and two that say it otherwise. */
const ASKED = Object.freeze({
  ...Object.fromEntries(Object.entries(places).map(([tool, place]) => [tool, place.each ? each(place.each, named(place)) : named(place)])),
  pva_comfyui_run: each("batch", workflow),
  pva_music_render: piece,
});

/** The tools that generate an asset they are given the name of. */
export const GENERATING_TOOLS = Object.freeze(Object.keys(ASKED));

/** The tools of a person's list that make or transform a file, and generate no asset by a name of theirs. */
const OTHER_MAKING_TOOLS = Object.freeze([
  "pva_cut_frame", "pva_layout_sheet", "pva_location_views", "pva_render_graphics", "pva_render_vector_animation", "pva_compose_video", "pva_render_sections",
  "pva_compose_multitrack_video", "pva_extend_episode", "pva_render_cut", "pva_stitch_video_clips", "pva_clean_voice", "pva_rig_sheet", "pva_release_model",
  "pva_retarget_clip", "pva_register_take", "pva_make_face", "pva_blender_render", "pva_location_set", "pva_location_splat", "pva_location_mesh", "pva_edit_audio",
]);

/** Every tool that makes or transforms a file and that a person may run: whose runs leave a line in the journal, whoever asked. */
export const MAKING_TOOLS = Object.freeze([...GENERATING_TOOLS, ...OTHER_MAKING_TOOLS]);

export { runName };

/** How a tool is asked for several results of one asset in a run, to choose among (ADR-0106): its parameter and the most it takes; null for a tool that makes one, which takes the place of the one before. */
export const severalOf = (tool) => (Object.prototype.hasOwnProperty.call(places, tool) ? places[tool].several ?? null : null);

export const generates = (tool) => Object.prototype.hasOwnProperty.call(ASKED, tool);

/**
 * What a call is asked for: each asset by its place, with the `text` it is
 * made from, or the file of its `code`; `key` is what tells it from another
 * where the place is not known yet (`asset` null). Empty for a tool that
 * generates none, and for a call that names none well: the tool refuses it.
 */
export function assetsAsked(tool, params) {
  return generates(tool) && params && typeof params === "object" ? ASKED[tool](params) : [];
}

/**
 * Whether two calls, each `{ tool, params }`, are asked for one asset,
 * whatever their tools. By letters alone: a file system may not tell their
 * case apart. One whose folder is not known yet is taken for any of its name.
 * Null when either's assets are not known.
 */
export function sameAsset(one, other) {
  const [these, those] = [one, other].map(({ tool, params }) => assetsAsked(tool, params).map(({ asset, key }) => ({ asset: asset?.toLowerCase(), name: key.split("/").at(-1).toLowerCase() })));
  if (these.length === 0 || those.length === 0) return null;
  return these.some((a) => those.some((b) => (a.asset === undefined || b.asset === undefined ? a.name === b.name : a.asset === b.asset)));
}

/**
 * Whether a run, by the line it began with, is asked for an asset: by letters
 * alone, as two calls are compared. One whose folder is not known yet is
 * taken for any asset of its name.
 */
export function makesAsset({ tool, params, assets }, asset) {
  const own = asset.toLowerCase();
  const said = assets?.length > 0 ? assets : assetsAsked(tool, params);
  return said.some((one) => (one.asset === null ? one.key.toLowerCase() === own.split("/").at(-1) : one.asset.toLowerCase() === own));
}

/**
 * What a run waits for, and in which words its tool says it, when it answered
 * only that a person is to approve a cost first (a rented machine's,
 * ADR-0060): it is no failure of the tool's, and it made nothing. Null for any
 * other answer. The one place where a tool's answer is read for this: whoever
 * reads the run reads `waitsFor`.
 */
export function waitsForApproval(details) {
  return details && typeof details === "object" && details.started === false && typeof details.approval === "string"
    ? { waitsFor: "cost-approval", words: text(details.next) ?? "It was not started: its cost is to be approved first" } : null;
}

/** What is known of a run's assets, by their place, with what its tool says of one now: a prompt once kept stays the one it was made from. */
export function noted(assets, said) {
  const before = assets.get(said.asset);
  assets.set(said.asset, { ...before, ...said, ...(before?.prompt ? { prompt: before.prompt } : {}), ...(said.kind === "unknown" && before?.kind ? { kind: before.kind } : {}) });
}
