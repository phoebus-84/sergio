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

import { assetOfFile, isAsset } from "@studio/contracts/src/generation-assets.mjs";
import places from "./made-assets.json" with { type: "json" };

/** @typedef {{ asset: string | null, key: string, text?: string, code?: string, params: Record<string, unknown> }} Asked */

const text = (value) => (typeof value === "string" && value !== "" ? value : undefined);

/** One asset in a folder, named by one parameter; its text by another. */
const named = ({ folder, by, text: says }) => (params) => {
  const name = text(params[by]);
  if (name === undefined) return [];
  const asset = `${folder}/${name}`;
  return isAsset(asset) ? [{ asset, key: asset, ...(says && text(params[says]) !== undefined ? { text: params[says] } : {}), params }] : [];
};

/** Each of a list's items as a call of its own, with what the call says beside the list; the call itself when it has none. */
const each = (list, one) => (params) => {
  const { [list]: items, ...rest } = params;
  return Array.isArray(items) ? items.flatMap((item) => (item && typeof item === "object" ? one({ ...rest, ...item }) : [])) : one(params);
};

/** The words among a workflow's inputs: the names the studio's own give them. */
export const wordsOfInputs = (inputs) => (inputs && typeof inputs === "object" ? text(inputs.prompt) ?? text(inputs.text) : undefined);

/** A workflow says the folder of what it makes, which its file has: known here only when the call names one. The tool says the asset once it has read it. */
const workflow = (params) => {
  const name = text(params.name);
  if (name === undefined) return [];
  const folder = text(params.folder)?.replace(/\\/g, "/").replace(/\/+$/, "");
  const asset = folder !== undefined && isAsset(`${folder}/${name}`) ? `${folder}/${name}` : null;
  const says = wordsOfInputs(params.inputs);
  // By its name alone: a call that says the folder and one that does not may be for one file.
  return [{ asset, key: name, ...(says !== undefined ? { text: says } : {}), params }];
};

/** A piece's render: where it goes unless the call says (@studio/episode's `outputPath`), made from the piece's code. */
const piece = (params) => {
  const path = text(params.path)?.replace(/\\/g, "/");
  if (path === undefined) return [];
  const asset = assetOfFile(text(params.output)?.replace(/\\/g, "/") ?? `assets/sounds/${path.split("/").at(-1).replace(/\.strudel$/, "")}.wav`);
  return isAsset(asset) ? [{ asset, key: asset, ...(isAsset(assetOfFile(path)) ? { code: path } : {}), params }] : [];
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
  "pva_cut_frame", "pva_layout_sheet", "pva_location_views", "pva_render_graphics", "pva_render_vector_animation", "pva_compose_video",
  "pva_compose_multitrack_video", "pva_extend_episode", "pva_render_cut", "pva_stitch_video_clips", "pva_clean_voice", "pva_rig_sheet",
  "pva_retarget_clip", "pva_make_face", "pva_blender_render", "pva_location_set", "pva_location_splat", "pva_location_mesh", "pva_edit_audio",
]);

/** Every tool that makes or transforms a file and that a person may run: whose runs leave a line in the journal, whoever asked. */
export const MAKING_TOOLS = Object.freeze([...GENERATING_TOOLS, ...OTHER_MAKING_TOOLS]);

/** The name held while the agent's run works (contracts `withNameHeld`): who reads that it is held knows it is at work. */
export const runName = (id) => `the run ${id}`;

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

/** Whether two calls of a tool are asked for one asset. By letters alone: a file system may not tell their case apart. Null when either's are not known. */
export function sameAsset(tool, one, other) {
  const [these, those] = [one, other].map((params) => assetsAsked(tool, params).map(({ key }) => key.toLowerCase()));
  if (these.length === 0 || those.length === 0) return null;
  return these.some((key) => those.includes(key));
}
