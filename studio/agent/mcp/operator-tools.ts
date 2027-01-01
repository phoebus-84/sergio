// ---------------------------------------------------------------------------
// The tools a person may run, and the host that runs them (ADR-0085)
// ---------------------------------------------------------------------------
// From the application the operator does what the agent does, by the same
// tools. The gateway asks here: this loads the studio extension once, in the
// gateway's process, in the same host the MCP server uses (./host.ts), and
// calls the `execute` it registered. No tool is written, or changed, for it.
// One that says it holds its process while it works (../src/apart.ts) is
// called in a process of its own, which loads the same (./apart.ts, ADR-0093).
//
// Which tools is one list, OPERATOR_TOOLS, with why each is in it. A tool the
// extension registers and the list does not name is neither listed nor run; a
// tool the list names and this engine does not register is left out.
//
// The gateway reaches this through ./operator.mjs, whose types are written by
// hand: the gateway's compiler does not read the agent's sources.
// ---------------------------------------------------------------------------

import { Value } from "typebox/value";
import { createApartRunner } from "./apart.js";
import { createModelRegistry } from "./credentials.js";
import { createToolHost, runHostedTool, updateText, type HostedToolResult, type ModelRegistryLike, type NoticeLevel } from "./host.js";
import type { RunContext } from "../src/run-context.js";
import { saysStopped } from "../src/stopped.js";

export type ToolKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "edit" | "research" | "read";

export interface AllowedTool {
  kind: ToolKind;
  /** It writes nothing and spends nothing: it is answered at once. */
  readOnly?: true;
  /** It works on a film itself, by `film`, or for a series' episode, by `channel`, `series` and `episode` (ADR-0137); on no scene and no shot. */
  filmOrEpisode?: true;
  /** It works on a series' episode, by its series' rules or its timeline, and never on a film's unit, whose cut has tools of its own. */
  episodeOnly?: true;
  /**
   * The places its schema leaves open (`$.batch[].inputs`) whose content the
   * tool hands on as data and never reads, or spreads, as its unit: a name
   * there is anyone's, `scene` included. Read in its `execute`, with why.
   */
  opaque?: Readonly<Record<string, string>>;
  /** Its parameters that name something of the unit's own level, or of the one above it, by an id alone: one that names an owner too (`owner/id`) is refused to a person. */
  idsAlone?: readonly string[];
  /** It is asked about another call: its `tool` names a tool of this list, and its `params` are that tool's, for the same unit. */
  asksOfAnother?: true;
  /** Why a person may run it. */
  why: string;
}

/** Each is looked up among the inputs the workflow declares: one it does not is refused, one that is a file is read inside the unit. */
const WORKFLOW_INPUTS = Object.freeze({ "$.inputs": "the workflow's inputs, by the names it gives them", "$.batch[].inputs": "the workflow's inputs, of each run" });

/**
 * Every tool a person may run through the gateway. In it: a tool that makes
 * or transforms a media file in one unit, the research ones (they find free
 * material, bring it in with its licence, and keep the footage log), and the
 * read-only ones a panel needs to offer the choices of those.
 *
 * Not in it, on purpose: pipeline, claim, approval, snapshot and journal
 * tools, unit and character making, cuts and styles (the gateway has routes
 * for what a person does there); skills, configuration, health and issue
 * reports; what writes data and no media (specs, timelines, manifests, takes'
 * alignment, a face's timeline); and what works on several units at once
 * (pva_run_job, pva_compose_videos), since a run is one unit's.
 *
 * A tool goes in only once its `execute` was read, down to the processes it
 * starts and the files it opens: it builds no shell command from a parameter;
 * no path or name a parameter gives, as it is written, leads out of where it
 * must stay; and it does not hold this process while it works, or says that
 * it does (`runsApart`, ../src/apart.ts) and is run in another.
 * (A version asked, or a length measured, of a program that answers in
 * moments is not work.) What fails is in LEFT_OUT, below.
 *
 * Where each writes, and what it reads of the unit by a name it is given, is
 * asked of the guard that follows links (ADR-0104).
 *
 * Three read outside the unit because that is what they are for:
 * pva_ingest_footage takes files by their full path on this machine, as
 * `POST /api/films/:film/footage` does; pva_save_reference_picture copies a
 * picture so, when it is one by its bytes; and pva_reuse_local_media a record
 * of the same channel, held inside it. The research tools also read, and with
 * `level` write, a record of the levels above the unit: its series and channel.
 */
export const OPERATOR_TOOLS: Readonly<Record<string, AllowedTool>> = Object.freeze({
  // Pictures
  pva_generate_image: { kind: "image", why: "makes a picture of the unit" },
  pva_generate_images: { kind: "image", why: "makes several pictures of the unit at once" },
  pva_cut_frame: { kind: "image", why: "writes one frame of the unit's cut as a picture" },
  pva_layout_sheet: { kind: "image", episodeOnly: true, why: "renders the stills and the grid of the episode's layout sheet" },
  pva_location_views: { kind: "image", filmOrEpisode: true, why: "renders views, or a plate, of a location's set" },
  pva_render_graphics: { kind: "image", why: "draws a title card, an overlay, a lower third or an end card" },

  // Video
  pva_generate_minimax_h3_video: { kind: "video", why: "animates a keyframe of the unit" },
  pva_generate_flux3_max_video: { kind: "video", why: "makes a clip from words or a picture" },
  pva_generate_wan_video: { kind: "video", why: "animates a picture of the unit" },
  pva_generate_avatar_speech: { kind: "video", why: "makes a person in a picture say a sound file" },
  pva_render_vector_animation: { kind: "video", why: "renders a drawn animation" },
  pva_compose_video: { kind: "video", episodeOnly: true, why: "renders the episode's edit timeline" },
  pva_render_sections: { kind: "video", episodeOnly: true, why: "renders sections of the episode, each to a file of its own" },
  pva_compose_multitrack_video: { kind: "video", episodeOnly: true, why: "composes a clip with its sound cues" },
  pva_extend_episode: { kind: "video", episodeOnly: true, why: "makes a long version of a finished render" },
  pva_render_cut: { kind: "video", why: "renders the unit's cut" },
  pva_stitch_video_clips: { kind: "video", why: "joins clips of the unit, in order, into one silent master" },
  pva_rig_shot: { kind: "video", why: "films a rigged character" },
  pva_stage_shot: { kind: "video", why: "films characters on a set" },
  pva_comfyui_run: { kind: "video", why: "runs a ComfyUI workflow: a picture, a clip, speech or music", opaque: WORKFLOW_INPUTS },

  // Voice
  pva_synthesize_speech: { kind: "voice", why: "speaks a text", opaque: { "$.voiceSettings": "sent to ElevenLabs as the voice's settings" } },
  pva_register_take: { kind: "voice", why: "makes a line of narration a take of the unit, as the agent does with the first", opaque: { "$.settings": "recorded with the take, as what the voice was given" } },
  pva_clean_voice: { kind: "voice", why: "separates a voice from what is behind it" },

  // Sound and music
  pva_synthesize_sound: { kind: "sound", why: "makes an effect, an ambience, applause or a music bed" },
  pva_synthesize_nonverbal_audio: { kind: "sound", why: "makes a character's speechless cue" },
  pva_music_render: { kind: "music", why: "renders a piece of music to a sound file" },
  pva_music_check: { kind: "music", readOnly: true, why: "says what is wrong with a piece before it is rendered" },

  // Models, rigs and places in three dimensions
  pva_generate_model: { kind: "model3d", why: "makes a 3D model from a picture" },
  pva_rig_model: { kind: "model3d", why: "gives a model a skeleton" },
  pva_rig_sheet: { kind: "model3d", why: "renders a rig in known poses" },
  pva_retarget_clip: { kind: "model3d", why: "carries a motion to a rig", opaque: { "$.map": "names of bones, looked up in the clip and the rig" } },
  pva_generate_motion: { kind: "model3d", why: "makes a motion for a rig" },
  pva_release_model: { kind: "model3d", idsAlone: ["character"], why: "publishes a model or a rig of the unit as a form of a character that the unit's series or channel, or its film, has" },
  pva_make_face: { kind: "model3d", why: "gives a rig a face that speaks" },
  pva_blender_render: { kind: "video", why: "renders a Blender scene, a still or a clip" },
  pva_location_set: { kind: "model3d", filmOrEpisode: true, why: "starts a location's set from pictures" },
  pva_location_splat: { kind: "model3d", filmOrEpisode: true, why: "makes the splat of a location's set" },
  pva_location_mesh: { kind: "model3d", filmOrEpisode: true, why: "makes the mesh of a location's set" },

  // It reads, and with `cancel` closes a paid job, so it is not answered at once as what only reads.
  pva_location_sets: { kind: "research", filmOrEpisode: true, why: "the 3D sets of the film's places, or of those the episode sees, with the jobs they have at the provider; and stops a job, gives it up, or lets go of one that cannot be read, which holds its set" },

  // Files made from files
  pva_edit_audio: { kind: "edit", why: "cuts, layers and mixes sound", opaque: { "$.recipe": "the edit's own document: the folder it works in is found from the unit before it is read" } },

  // Free material: found, brought in with its licence, logged
  pva_search_media: { kind: "read", readOnly: true, why: "what an archive has, for pva_fetch_media" },
  pva_fetch_media: { kind: "research", why: "brings an archive's file into the unit, with its licence" },
  pva_search_local_media: { kind: "read", readOnly: true, why: "what the channel has, for pva_reuse_local_media" },
  pva_index_media_meaning: { kind: "research", why: "reads what the channel's or the film's media show, so that they can be found; what it writes is the machine's own, in `.cache`" },
  pva_find_by_meaning: { kind: "read", readOnly: true, why: "what the unit can use that shows what a person describes, for pva_reuse_local_media or the cut" },
  pva_find_similar_media: { kind: "read", readOnly: true, why: "alternatives to one of those" },
  pva_pick_different_media: { kind: "read", readOnly: true, why: "the most varied of a list of those" },
  pva_reuse_local_media: { kind: "research", why: "brings a file the channel has already into the unit" },
  pva_derive_media: { kind: "research", why: "trims or converts a fetched file, its licence kept" },
  pva_check_provenance: { kind: "read", readOnly: true, why: "whether every fetched file is still the one its record names" },
  pva_mapillary: { kind: "research", why: "finds street imagery and makes a photograph or a move of it" },
  pva_poly_haven: { kind: "research", why: "finds and brings in a free model, texture or light" },
  pva_sources: { kind: "read", readOnly: true, why: "the channel's sources" },
  pva_create_source: { kind: "research", why: "starts a source of the channel, to gather material in" },
  pva_add_research_source: { kind: "research", why: "writes down a source, a link or a note that informs the unit" },
  pva_research_sources: { kind: "read", readOnly: true, why: "the sources the unit sees" },
  pva_citations: { kind: "read", readOnly: true, why: "what a text cites, and which texts cite a source" },
  pva_search_reference_pictures: { kind: "read", readOnly: true, why: "stills of films to look at, for pva_save_reference_picture" },
  pva_save_reference_picture: { kind: "research", why: "keeps a still, or a picture of the person's own, as a reference of the unit" },
  pva_reference_pictures: { kind: "read", readOnly: true, why: "the reference pictures the unit sees" },
  pva_ingest_footage: { kind: "research", why: "brings files of this machine into the film's footage" },
  pva_footage: { kind: "research", why: "searches the film's footage log, and notes a clip" },
  pva_inspect_media: { kind: "research", why: "looks at a file of the unit or the film, and writes its contact sheet" },

  // What a panel reads to offer choices
  pva_voices: { kind: "read", readOnly: true, why: "the voices speech can use" },
  pva_comfyui_workflows: { kind: "read", readOnly: true, why: "the workflows, with their inputs" },
  pva_capability_status: { kind: "read", readOnly: true, why: "which of the tools can work on this machine" },
  pva_blender_probe: { kind: "read", readOnly: true, why: "whether Blender can be used" },
  pva_styles: { kind: "read", readOnly: true, why: "the style templates there are" },
  // Of a tool a person runs, and of no other: a price of what they cannot run is no use, and nothing here says how that tool is held to the unit.
  pva_estimate_cost: { kind: "read", readOnly: true, asksOfAnother: true, why: "what a call would cost, before it is made: it reads settings, and a sound's length, and reserves nothing" },
  pva_budget_status: { kind: "read", readOnly: true, why: "what is left to spend, before a paid tool" },
  pva_music: { kind: "read", readOnly: true, why: "the pieces of music and their renders" },
  pva_stock_clips: { kind: "read", readOnly: true, why: "the motions a new rig can carry" },
  pva_probe_media: { kind: "read", readOnly: true, why: "what a file of the unit is: its size, length and codecs" },
  pva_analyze_audio: { kind: "read", readOnly: true, why: "a sound's loudness and silences, before an edit" },
  pva_kept_versions: { kind: "read", readOnly: true, why: "what the earlier versions of the unit's files take, before a person frees any" },
  pva_episode_sections: { kind: "read", readOnly: true, episodeOnly: true, why: "which sections of the episode are rendered, and which are to be rendered again" },
  pva_plan_free_space: { kind: "read", readOnly: true, why: "what a person would drop by freeing space, before they do: the drop is a route of its own" },
});

/**
 * Tools that would belong in the list and are left out until they change,
 * each with why. The agent has them all the same.
 */
export const LEFT_OUT: Readonly<Record<string, string>> = Object.freeze({
  pva_render_terminal: "`tapeContent` is commands typed into a real terminal, where the gateway's credentials are within reach whatever environment it is given, and which come with the request and are no file of the unit that a person can read first; and the tape and the recording are written at their final names, over what is there, with nothing kept",
  pva_blender_create_scene: "runs a script with no sandbox, which can reach the gateway's credentials whatever environment it is given; and Blender writes the scene at its final place in the unit, so a run that fails or is stopped leaves half of one, and no line says what was made; made elsewhere and moved, a scene may lose the files it names by where they were",
});

/**
 * Tools of the list that write in the unit without the one function that
 * keeps, places and journals a file (ADR-0088), each with why: what they
 * replace is not kept, and the history does not say it. Every other tool of
 * the list that writes puts what it makes in place through it, and
 * tests/kept-outputs.test.ts runs each and holds the unit's folder to the
 * journal: a tool that starts to write otherwise fails there, until it is
 * mended or written here. Each here reports what it writes as it writes it
 * (contracts write-ledger.mjs, ADR-0090), so that what a person's run brings in
 * while the agent works is not said to be the agent's.
 *
 * Nor are the caches of what can be drawn again at no cost: the pieces a cut
 * was rendered from (`.cut/`, @studio/film's WORK_DIR) and the frames the
 * editor shows (`.cache/previews/`). No tool's answer names them.
 */
export const WRITES_UNJOURNALED: Readonly<Record<string, string>> = Object.freeze({
  pva_fetch_media: "the archive's file and its licence record are published by @studio/episode under a name nothing has, and a record already there is refreshed in place",
  pva_reuse_local_media: "publishes a copy and its record under a name nothing has (@studio/episode), as pva_fetch_media does",
  pva_derive_media: "publishes the derived file and its record under a name nothing has (publishMedia), as pva_fetch_media does",
  pva_mapillary: "publishes a photograph or a move as pva_fetch_media does, and writes the list of what it found over the last one",
  pva_poly_haven: "@av/blender downloads into a new folder of the unit itself, never over a file",
  pva_create_source: "makes a channel's source: its README is in the channel's own history, and not in the unit's the run is asked at",
  pva_ingest_footage: "footage is links or copies of a camera's files, gigabytes at a time, with a catalog of its own that says what came in and when",
  pva_footage: "writes a clip's note in the footage's catalog, whose lock and format are @studio/film's",
  pva_index_media_meaning: "writes nothing of a unit's: its index and the stills it shows are a cache of the channel's or the film's (`.cache/media-index/`), made again from the files at no cost",
  pva_location_sets: "writes no file of the unit's: a job it closes is the engine's own note, and a line of the ledger",
  pva_inspect_media: "writes a contact sheet of a file, a view made again whenever it is asked for",
});

/**
 * Tools of the list that write nothing in the unit they are run at, but in a level
 * around it, in that level's own history (ADR-0118): each with where. A step of
 * theirs is undone there. tests/kept-outputs.test.ts holds each to that journal.
 */
export const WRITES_AROUND: Readonly<Record<string, string>> = Object.freeze({
  pva_release_model: "the character's folder, in the series, the channel, the film or the scene whose it is",
});

export interface OperatorTool {
  name: string;
  label: string;
  description: string;
  /** The tool's parameters, as JSON Schema: what the extension registered, as it is. */
  parameters: Record<string, unknown>;
  kind: ToolKind;
  readOnly: boolean;
  /** It works on a series' episode and never on a film's unit. */
  episodeOnly: boolean;
  /** The places its schema leaves open that it hands on as data: any name may be there. */
  opaque: readonly string[];
  /** The parameters that are an id alone: never another owner's. */
  idsAlone: readonly string[];
  /** It works on a film itself or for a series' episode, by the names of either. */
  filmOrEpisode: boolean;
  /** Its `tool` and `params` are another tool's call, held as that call would be. */
  asksOfAnother: boolean;
}

/** The unit a run is for, by its three positions (`_` for a film's level itself), and whether it is a film's. */
export interface RunUnit {
  channel: string;
  series: string;
  episode: string;
  film: boolean;
}

export interface ParamProblem {
  path: string;
  message: string;
}

export type PreparedParams =
  | { ok: true; params: Record<string, unknown> }
  /** `unit`: they name another unit, or the tool does not work at this one; `params`: they are not what the tool takes. */
  | { ok: false; reason: "unit" | "params"; problems: ParamProblem[] };

const SELF = "_";
const has = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

/** What each parameter that names a unit is for `unit`; undefined where that name does not apply. */
function unitNames(unit: RunUnit): Record<string, string | undefined> {
  const level = (name: string) => (name === SELF ? undefined : name);
  return {
    channel: unit.channel, series: unit.series, episode: unit.episode,
    // A style's `project` is the channel or the film.
    project: unit.channel,
    film: unit.film ? unit.channel : undefined,
    scene: unit.film ? level(unit.series) : undefined,
    shot: unit.film ? level(unit.episode) : undefined,
    // A channel's source is no unit of these routes.
    source: undefined,
  };
}

/** The names a unit goes by: none of them is a parameter's below the top, unless the tool's schema names it there. */
const UNIT_NAMES = new Set(["channel", "series", "episode", "project", "film", "scene", "shot"]);

interface Stray {
  path: string;
  name: string;
}

/**
 * What `value` holds that the tool's schema does not name, at every depth of
 * its objects, its lists and its unions: a schema that is not closed lets it
 * through, and a tool may work with what it is given (it spreads a list's item
 * over the unit, and works in another). A unit's name is said even where the
 * schema is open, except in the places `opaque` lists, which the tool hands on
 * as data (a recipe, a workflow's inputs).
 */
function strays(schema: unknown, value: unknown, path: string, opaque: readonly string[]): Stray[] {
  if (!value || typeof value !== "object" || opaque.includes(path.replace(/\[\d+\]/g, "[]"))) return [];
  const node = (schema && typeof schema === "object" ? schema : {}) as Record<string, unknown>;
  const branches = (node.anyOf ?? node.oneOf) as unknown[] | undefined;
  if (branches) {
    // The branches it holds under; one that names all it has is the one meant.
    const found = branches.filter((branch) => Value.Check(branch as never, value)).map((branch) => strays(branch, value, path, opaque));
    return found.length === 0 ? strays({}, value, path, opaque) : found.reduce((least, each) => (each.length < least.length ? each : least));
  }
  if (Array.isArray(value)) return value.flatMap((item, index) => strays(node.items, item, `${path}[${index}]`, opaque));
  const parts = [node, ...((node.allOf as Record<string, unknown>[] | undefined) ?? [])];
  const named: Record<string, unknown> = Object.assign({}, ...parts.map((part) => part.properties ?? {}));
  const rest = parts.map((part) => part.additionalProperties ?? Object.values((part.patternProperties ?? {}) as object)[0]).find((open) => open !== undefined && open !== false);
  const open = rest !== undefined || !parts.some((part) => part.properties);
  return Object.entries(value).flatMap(([name, item]) => {
    const at = `${path}.${name}`;
    if (has(named, name)) return strays(named[name], item, at, opaque);
    return !open || UNIT_NAMES.has(name) ? [{ path: at, name }] : strays(rest === true ? {} : rest, item, at, opaque);
  });
}

/** Whether a text is an id as one is made (@studio/cast `assertSlug`): no path, and no name of an owner. */
const isId = (text: string): boolean => text.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);

/** A tool as far as its parameters are held by it. */
export type HeldTool = Pick<OperatorTool, "name" | "parameters"> & Partial<Pick<OperatorTool, "episodeOnly" | "filmOrEpisode" | "opaque" | "idsAlone" | "asksOfAnother">>;

/**
 * What the tool is called with, from what a person sent: the parameters that
 * name the unit are filled from `unit`, and refused when they name another,
 * at the top or below it; the rest is held to the tool's schema, and a
 * parameter the tool does not have, at any depth, is refused rather than
 * dropped, since a tool may spend.
 *
 * A tool that asks of another's call (`asksOfAnother`) has that call held the
 * same way, so that what is asked about is what would be run: the unit filled
 * in and no other named, no parameter the other tool does not have. `toolOf`
 * finds the other tool among those a person runs. What is missing there, or
 * has a value it would not take, is the answer's to say.
 */
export function prepareParams(tool: HeldTool, unit: RunUnit, sent: Record<string, unknown>, toolOf: (name: string) => HeldTool | null = () => null): PreparedParams {
  const own = held(tool, unit, sent, { values: true });
  if (!own.ok || !tool.asksOfAnother) return own;
  const { params } = own;

  const other = toolOf(params.tool as string);
  if (!other || other.asksOfAnother) {
    return { ok: false, reason: "params", problems: [{ path: "$.tool", message: `names no tool ${tool.name} is asked about here: it is one of those a person runs, which GET /api/tools lists` }] };
  }
  const asked = held(other, unit, (params.params ?? {}) as Record<string, unknown>, { values: false });
  if (!asked.ok) return { ...asked, problems: asked.problems.map(({ path, message }) => ({ path: `$.params${path.slice(1)}`, message })) };
  return { ok: true, params: { ...params, params: asked.params } };
}

/** The parameters with the unit's names filled in, refused where they name another unit or what the tool does not have; and, with `values`, where they lack or have what its schema does not take. */
function held(tool: HeldTool, unit: RunUnit, sent: Record<string, unknown>, { values }: { values: boolean }): PreparedParams {
  const properties = (tool.parameters.properties ?? {}) as Record<string, unknown>;
  const key = `${unit.channel}/${unit.series}/${unit.episode}`;
  const names = unitNames(unit);
  // Settings are read from a series or a scene: a film's own are the film's, asked with no series.
  if (has(properties, "series") && !has(properties, "episode") && unit.series === SELF) names.series = undefined;
  const refused = (reason: "unit" | "params", problems: ParamProblem[]): PreparedParams => ({ ok: false, reason, problems });

  if (tool.episodeOnly && unit.film) {
    return refused("unit", [{ path: "$.channel", message: `${tool.name} works on a series' episode, and ${key} is a film's: a film's picture is its cut` }]);
  }
  const forEpisode = tool.filmOrEpisode === true && !unit.film && has(properties, "episode");
  if (has(properties, "film") && !forEpisode) {
    if (!unit.film) return refused("unit", [{ path: "$.film", message: `${tool.name} works in a film, and ${key} is not one's` }]);
    for (const [name, expected] of [["scene", names.scene], ["shot", names.shot]] as const) {
      if (expected !== undefined && !has(properties, name)) {
        return refused("unit", [{ path: `$.${name}`, message: `${tool.name} works on the film itself: run it at ${unit.channel}/_/_` }]);
      }
    }
  }

  const params: Record<string, unknown> = { ...sent };
  const others: ParamProblem[] = [];
  for (const [name, expected] of Object.entries(names)) {
    const given = params[name];
    // `_` is how the levels a unit has none of are spelled: the same as leaving them out.
    if (given !== undefined && given !== (expected ?? SELF)) {
      others.push({ path: `$.${name}`, message: `names another unit than ${key}, which the address names: leave it out` });
    }
    // A tool that names a unit either way (a cut's) is told a film's by film, scene and shot alone.
    const otherWay = !forEpisode && has(properties, "film") && ["channel", "series", "episode"].includes(name);
    if (expected !== undefined && has(properties, name) && !otherWay) params[name] = expected;
    else delete params[name];
  }
  if (others.length > 0) return refused("unit", others);

  const found = strays({ ...tool.parameters, properties }, params, "$", [...(tool.opaque ?? []), ...(tool.asksOfAnother ? ["$.params"] : [])]);
  const elsewhere = found.filter(({ name }) => UNIT_NAMES.has(name));
  if (elsewhere.length > 0) return refused("unit", elsewhere.map(({ path }) => ({ path, message: `names a unit below the top: the run is of ${key}, which the address names` })));
  const problems: ParamProblem[] = found.map(({ path }) => ({ path, message: `is not a parameter of ${tool.name}` }));
  for (const name of tool.idsAlone ?? []) {
    if (typeof params[name] === "string" && !isId(params[name])) problems.push({ path: `$.${name}`, message: `is an id alone here, lowercase letters, digits and single hyphens, of what ${key} has or the level above it: another owner's is not a person's to name` });
  }
  for (const error of values ? Value.Errors(tool.parameters as never, params) : []) {
    const missing = (error.params as { requiredProperties?: string[] } | undefined)?.requiredProperties;
    const path = `$${error.instancePath.replace(/\/(\d+)(?=\/|$)/g, "[$1]").replace(/\//g, ".")}`;
    if (missing) problems.push(...missing.map((name) => ({ path: `${path}.${name}`, message: "is required" })));
    else problems.push({ path, message: error.message });
  }
  return problems.length > 0 ? refused("params", problems) : { ok: true, params };
}

export interface OperatorToolsOptions {
  /** Module whose default export is the extension's factory; the studio's when omitted. */
  extension?: string;
  /** The library served: what a tool reads as its working folder. */
  cwd: string;
  /**
   * Set in this process's environment while the tools are open, and put back
   * at `close`: the tools read the library, the gateway and the keys' file
   * there (`AVG_LIBRARY_ROOT`…), as they do in the process of an agent.
   */
  environment?: Record<string, string>;
  modelRegistry?: ModelRegistryLike;
  /** Run in this process the tools that say they hold it too: all of them (this is the process one is run apart in), or those named (a test's, whose renderer is a fake of this process). */
  here?: boolean | readonly string[];
  log?(message: string, level: NoticeLevel): void;
}

export interface OperatorRunOptions {
  signal: AbortSignal;
  context: RunContext;
  /** Each update the tool streams: its words, and its details when it has some; `cut` when they were too large to come whole from a tool that runs apart. */
  onUpdate(update: { text: string | null; details?: unknown; cut?: true }): void;
}

/** What a tool answered, up to a size when it ran apart (`cut` says of what), and whether it failed; `stopped` when it failed because its signal told it to stop. */
export type OperatorResult = HostedToolResult & { isError: boolean; stopped: boolean; cut?: ("content" | "details")[] };

export interface OperatorTools {
  /** The tools a person may run that this engine registers, in the list's order. */
  list(): OperatorTool[];
  get(name: string): OperatorTool | null;
  /** Call the tool's `execute`. Never rejects: a tool that threw answers `isError`, its words in `content`. */
  run(name: string, params: Record<string, unknown>, options: OperatorRunOptions): Promise<OperatorResult>;
  /** End the tools that run apart, stop what the tools keep in this process (a rented machine is stopped and settled) and put the environment back. Idempotent. */
  close(): Promise<void>;
}

const DEFAULT_EXTENSION = new URL("../extensions/index.ts", import.meta.url).href;

/** The library this process's tools are open on: the environment they read is one, so it is one at a time. */
let openOn: string | null = null;

function setEnvironment(values: Record<string, string>): () => void {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/**
 * Load the extension and hold its tools. Its `session_start` is not run: it
 * opens the agent's own line to a gateway, and there is no session here.
 */
export async function openOperatorTools(options: OperatorToolsOptions): Promise<OperatorTools> {
  if (openOn !== null) throw new Error(`the tools of this process are open on another library (${openOn}): close them first`);
  openOn = options.cwd;
  const restore = setEnvironment(options.environment ?? {});
  const log = options.log ?? (() => {});
  const host = createToolHost({
    mode: "gateway",
    cwd: options.cwd,
    modelRegistry: options.modelRegistry ?? createModelRegistry(),
    notify: log,
    setStatus: () => {},
    // A tool that asks for a turn of an agent: none is here, and a person's run starts none.
    message: (message) => log(`a tool asked for an agent's turn, and none was started: ${message.kind === "user" ? message.text : message.content}`, "warning"),
  });
  try {
    // After the environment is set: some tools read the library once, as they are registered.
    const factory = (await import(options.extension ?? DEFAULT_EXTENSION)).default as (api: never) => void | Promise<void>;
    await factory(host.api as never);
  } catch (error) {
    restore();
    openOn = null;
    throw error;
  }

  const tools = new Map<string, OperatorTool>();
  for (const [name, { kind, readOnly, episodeOnly, filmOrEpisode, opaque, idsAlone, asksOfAnother }] of Object.entries(OPERATOR_TOOLS)) {
    const tool = host.tools.get(name);
    if (!tool) continue;
    tools.set(name, {
      name,
      label: tool.label ?? name,
      description: tool.description,
      // TypeBox schemas are JSON Schema; the round trip drops TypeBox's symbol keys.
      parameters: JSON.parse(JSON.stringify(tool.parameters)) as Record<string, unknown>,
      kind,
      readOnly: readOnly === true,
      episodeOnly: episodeOnly === true,
      filmOrEpisode: filmOrEpisode === true,
      opaque: Object.keys(opaque ?? {}),
      idsAlone: idsAlone ?? [],
      asksOfAnother: asksOfAnother === true,
    });
  }

  // A tool that holds its process while it works is run in another (./apart.ts): this one goes on answering.
  const { here = false } = options;
  const apart = here === true ? null : createApartRunner({ ...(options.extension ? { extension: options.extension } : {}), cwd: options.cwd, log });

  let closed: Promise<void> | null = null;
  return {
    list: () => [...tools.values()],
    get: (name) => tools.get(name) ?? null,
    async run(name, params, { signal, context, onUpdate }) {
      if (!tools.has(name)) throw new Error(`${name} is not a tool a person runs`);
      const declared = host.tools.get(name)!.apart;
      if (apart && declared && !(Array.isArray(here) && here.includes(name))) return apart.run(declared, name, params, { signal, context, onUpdate });
      const result = await runHostedTool(host, name, params, {
        signal,
        context,
        toolCallId: context.correlationId,
        onUpdate: (update) => {
          const details = update && typeof update === "object" ? (update as { details?: unknown }).details : undefined;
          onUpdate({ text: updateText(update), ...(details !== undefined ? { details } : {}) });
        },
      });
      const { thrown: _thrown, ...answer } = result;
      return { ...answer, stopped: saysStopped(result, signal) };
    },
    close: () => (closed ??= (async () => {
      try {
        await apart?.close();
        await host.emit("session_shutdown");
      } finally {
        restore();
        openOn = null;
      }
    })()),
  };
}
