// ---------------------------------------------------------------------------
// The tools a person may run, and the host that runs them (ADR-0085)
// ---------------------------------------------------------------------------
// From the application the operator does what the agent does, by the same
// tools. The gateway asks here: this loads the studio extension once, in the
// gateway's process, in the same host the MCP server uses (./host.ts), and
// calls the `execute` it registered. No tool is written, or changed, for it.
//
// Which tools is one list, OPERATOR_TOOLS, with why each is in it. A tool the
// extension registers and the list does not name is neither listed nor run; a
// tool the list names and this engine does not register is left out.
//
// The gateway reaches this through ./operator.mjs, whose types are written by
// hand: the gateway's compiler does not read the agent's sources.
// ---------------------------------------------------------------------------

import { Value } from "typebox/value";
import { createModelRegistry } from "./credentials.js";
import { createToolHost, runHostedTool, updateText, type HostedToolResult, type ModelRegistryLike, type NoticeLevel } from "./host.js";
import type { RunContext } from "../src/run-context.js";

export type ToolKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "edit" | "research" | "read";

export interface AllowedTool {
  kind: ToolKind;
  /** It writes nothing and spends nothing: it is answered at once. */
  readOnly?: true;
  /** Why a person may run it. */
  why: string;
}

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
 * alignment, a face's timeline); what works on several units at once
 * (pva_run_job, pva_compose_videos), since a run is one unit's; and
 * pva_location_sets, which reads but also cancels a paid job.
 *
 * A tool goes in only once its code was read for two things: that it builds
 * no shell command from a parameter, and that no path or name a parameter
 * gives leads out of the unit. The ones that fail are UNSAFE_TOOLS, below. Two
 * read outside the unit because that is what they are for:
 * pva_ingest_footage takes files by their full path on this machine, as
 * `POST /api/films/:film/footage` does, and pva_reuse_local_media a record of
 * the same channel, held inside it.
 */
export const OPERATOR_TOOLS: Readonly<Record<string, AllowedTool>> = Object.freeze({
  // Pictures
  pva_generate_image: { kind: "image", why: "makes a picture of the unit" },
  pva_generate_images: { kind: "image", why: "makes several pictures of the unit at once" },
  pva_render_graphics: { kind: "image", why: "draws a title card, an overlay or a lower third" },
  pva_cut_frame: { kind: "image", why: "writes one frame of the unit's cut as a picture" },
  pva_layout_sheet: { kind: "image", why: "renders the stills and the grid of the episode's layout sheet" },
  pva_location_views: { kind: "image", why: "renders views, or a plate, of a location's set" },

  // Video
  pva_generate_minimax_h3_video: { kind: "video", why: "animates a keyframe of the unit" },
  pva_generate_flux3_max_video: { kind: "video", why: "makes a clip from words or a picture" },
  pva_generate_wan_video: { kind: "video", why: "animates a picture of the unit" },
  pva_generate_avatar_speech: { kind: "video", why: "makes a person in a picture say a sound file" },
  pva_render_vector_animation: { kind: "video", why: "renders a drawn animation" },
  pva_compose_video: { kind: "video", why: "renders the episode's edit timeline" },
  pva_compose_multitrack_video: { kind: "video", why: "composes a clip with its sound cues" },
  pva_extend_episode: { kind: "video", why: "makes a long version of a finished render" },
  pva_render_cut: { kind: "video", why: "renders the unit's cut" },
  pva_rig_shot: { kind: "video", why: "films a rigged character" },
  pva_stage_shot: { kind: "video", why: "films characters on a set" },
  pva_comfyui_run: { kind: "video", why: "runs a ComfyUI workflow: a picture, a clip, speech or music" },

  // Voice
  pva_synthesize_speech: { kind: "voice", why: "speaks a text" },
  pva_clean_voice: { kind: "voice", why: "separates a voice from what is behind it" },

  // Sound and music
  pva_synthesize_nonverbal_audio: { kind: "sound", why: "makes a character's speechless cue" },
  pva_synthesize_sound: { kind: "sound", why: "makes an effect, an ambience or a bed" },
  pva_music_render: { kind: "music", why: "renders a piece of music to a sound file" },
  pva_music_check: { kind: "music", readOnly: true, why: "says what is wrong with a piece before it is rendered" },

  // Models, rigs and places in three dimensions
  pva_generate_model: { kind: "model3d", why: "makes a 3D model from a picture" },
  pva_rig_model: { kind: "model3d", why: "gives a model a skeleton" },
  pva_rig_sheet: { kind: "model3d", why: "renders a rig in known poses" },
  pva_retarget_clip: { kind: "model3d", why: "carries a motion to a rig" },
  pva_generate_motion: { kind: "model3d", why: "makes a motion for a rig" },
  pva_make_face: { kind: "model3d", why: "gives a rig a face that speaks" },
  pva_release_model: { kind: "model3d", why: "stands a model and releases it as a character's form" },
  pva_blender_create_scene: { kind: "model3d", why: "builds a Blender scene from a script" },
  pva_blender_render: { kind: "video", why: "renders a Blender scene, a still or a clip" },
  pva_location_set: { kind: "model3d", why: "starts a location's set from pictures" },
  pva_location_splat: { kind: "model3d", why: "makes the splat of a location's set" },
  pva_location_mesh: { kind: "model3d", why: "makes the mesh of a location's set" },

  // Files made from files
  pva_edit_audio: { kind: "edit", why: "cuts, layers and mixes sound" },
  pva_stitch_video_clips: { kind: "edit", why: "joins clips" },

  // Free material: found, brought in with its licence, logged
  pva_search_media: { kind: "read", readOnly: true, why: "what an archive has, for pva_fetch_media" },
  pva_fetch_media: { kind: "research", why: "brings an archive's file into the unit, with its licence" },
  pva_search_local_media: { kind: "read", readOnly: true, why: "what the channel has, for pva_reuse_local_media" },
  pva_reuse_local_media: { kind: "research", why: "brings a file the channel has already into the unit" },
  pva_derive_media: { kind: "research", why: "trims or converts a fetched file, its licence kept" },
  pva_check_provenance: { kind: "read", readOnly: true, why: "whether every fetched file is still the one its record names" },
  pva_mapillary: { kind: "research", why: "finds street imagery and makes a photograph or a move of it" },
  pva_poly_haven: { kind: "research", why: "finds and brings in a free model, texture or light" },
  pva_sources: { kind: "read", readOnly: true, why: "the channel's sources" },
  pva_create_source: { kind: "research", why: "starts a source of the channel, to gather material in" },
  pva_ingest_footage: { kind: "research", why: "brings files of this machine into the film's footage" },
  pva_footage: { kind: "research", why: "searches the film's footage log, and notes a clip" },

  // What a panel reads to offer choices
  pva_voices: { kind: "read", readOnly: true, why: "the voices speech can use" },
  pva_comfyui_workflows: { kind: "read", readOnly: true, why: "the workflows, with their inputs" },
  pva_capability_status: { kind: "read", readOnly: true, why: "which of the tools can work on this machine" },
  pva_blender_probe: { kind: "read", readOnly: true, why: "whether Blender can be used" },
  pva_styles: { kind: "read", readOnly: true, why: "the style templates there are" },
  pva_budget_status: { kind: "read", readOnly: true, why: "what is left to spend, before a paid tool" },
  pva_music: { kind: "read", readOnly: true, why: "the pieces of music and their renders" },
  pva_stock_clips: { kind: "read", readOnly: true, why: "the motions a new rig can carry" },
  pva_analyze_audio: { kind: "read", readOnly: true, why: "a sound's loudness and silences, before an edit" },
});

/**
 * Tools that would belong in the list and are left out until they are fixed,
 * each with why. Fixing one is moving its line up.
 */
export const UNSAFE_TOOLS: Readonly<Record<string, string>> = Object.freeze({
  pva_probe_media: "builds a shell command from `assetPath`, and does not hold that path inside the unit (issue #309)",
  pva_inspect_media: "`path` can leave the film: it is held to the film's folder by the start of its text, so `project:../<film>-two/x` reads another film's file, and a link is not followed",
  pva_render_terminal: "`tapePath` and `sceneId` are joined to the unit's folder unchecked, so either can leave it; and a tape types its commands into a real shell",
  pva_register_take: "`take` is checked only after a temporary copy of the audio was written at a path made from it, which can be outside the unit",
});

export interface OperatorTool {
  name: string;
  label: string;
  description: string;
  /** The tool's parameters, as JSON Schema: what the extension registered, as it is. */
  parameters: Record<string, unknown>;
  kind: ToolKind;
  readOnly: boolean;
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

/**
 * What `value` holds that the tool's schema does not name, at every depth of
 * its objects and lists: a schema that is not closed lets it through, and a
 * tool may write what it is given (a clip's note, whole, into the log).
 */
function unknownParams(schema: unknown, value: unknown, path: string, tool: string): ParamProblem[] {
  if (!schema || typeof schema !== "object" || !value || typeof value !== "object") return [];
  const { properties, additionalProperties, patternProperties, items } = schema as Record<string, unknown>;
  if (Array.isArray(value)) return items ? value.flatMap((item, index) => unknownParams(items, item, `${path}[${index}]`, tool)) : [];
  if (!properties || additionalProperties || patternProperties) return [];
  return Object.entries(value).flatMap(([name, item]) => has(properties, name)
    ? unknownParams((properties as Record<string, unknown>)[name], item, `${path}.${name}`, tool)
    : [{ path: `${path}.${name}`, message: `is not a parameter of ${tool}` }]);
}

/**
 * What the tool is called with, from what a person sent: the parameters that
 * name the unit are filled from `unit`, and refused when they name another;
 * the rest is held to the tool's schema, and a parameter the tool does not
 * have is refused rather than dropped, since a tool may spend.
 */
export function prepareParams(tool: Pick<OperatorTool, "name" | "parameters">, unit: RunUnit, sent: Record<string, unknown>): PreparedParams {
  const properties = (tool.parameters.properties ?? {}) as Record<string, unknown>;
  const key = `${unit.channel}/${unit.series}/${unit.episode}`;
  const names = unitNames(unit);
  const refused = (reason: "unit" | "params", problems: ParamProblem[]): PreparedParams => ({ ok: false, reason, problems });

  if (has(properties, "film")) {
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
    if (expected !== undefined && has(properties, name)) params[name] = expected;
    else delete params[name];
  }
  if (others.length > 0) return refused("unit", others);

  const problems = unknownParams({ ...tool.parameters, properties }, params, "$", tool.name);
  for (const error of Value.Errors(tool.parameters as never, params)) {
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
  log?(message: string, level: NoticeLevel): void;
}

export interface OperatorRunOptions {
  signal: AbortSignal;
  context: RunContext;
  /** Each update the tool streams: its words, and its details when it has some. */
  onUpdate(update: { text: string | null; details?: unknown }): void;
}

export interface OperatorTools {
  /** The tools a person may run that this engine registers, in the list's order. */
  list(): OperatorTool[];
  get(name: string): OperatorTool | null;
  /** Call the tool's `execute`. Never rejects: a tool that threw answers `isError`, its words in `content`. */
  run(name: string, params: Record<string, unknown>, options: OperatorRunOptions): Promise<HostedToolResult & { isError: boolean }>;
  /** Stop what the tools keep in this process (a rented machine is stopped and settled) and put the environment back. Idempotent. */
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
  for (const [name, { kind, readOnly }] of Object.entries(OPERATOR_TOOLS)) {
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
    });
  }

  let closed: Promise<void> | null = null;
  return {
    list: () => [...tools.values()],
    get: (name) => tools.get(name) ?? null,
    async run(name, params, { signal, context, onUpdate }) {
      if (!tools.has(name)) throw new Error(`${name} is not a tool a person runs`);
      return runHostedTool(host, name, params, {
        signal,
        context,
        toolCallId: context.correlationId,
        onUpdate: (update) => {
          const details = update && typeof update === "object" ? (update as { details?: unknown }).details : undefined;
          onUpdate({ text: updateText(update), ...(details !== undefined ? { details } : {}) });
        },
      });
    },
    close: () => (closed ??= (async () => {
      try {
        await host.emit("session_shutdown");
      } finally {
        restore();
        openOn = null;
      }
    })()),
  };
}
