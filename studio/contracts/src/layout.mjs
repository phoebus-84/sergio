/**
 * Canonical workspace layout — the single source of truth for where things live.
 *
 * Every consumer computes paths through this module rather than joining strings
 * itself. That is the whole point: the previous layout put series directly
 * inside the channel directory, mixed in with the channel's own files, so
 * nothing could tell a series apart from a support folder by looking. The
 * gateway coped with a hardcoded denylist of folder names that are *not*
 * series, which meant adding `characters/` to a channel invented a phantom
 * series.
 *
 * Layout 2 makes containment explicit:
 *
 *   [channel]/
 *     channel.md  settings.yaml  .workspace/
 *     brand/ characters/ references/ skills/ voices/     <- channel knowledge
 *     locations/[place]/location.yaml                    <- its places, once it has one (ADR-0133)
 *     series/
 *       [series]/
 *         series.md  settings.yaml  .workspace/
 *         visual-bible/ skills/ templates/ sources/ pipelines/  <- series knowledge
 *         locations/[place]/location.yaml                <- its own places
 *         episodes/
 *           [episode]/
 *             episode.yaml artifacts/ assets/ attempts/ …
 *
 * A directory inside `series/` is a series. A directory inside `episodes/` is
 * an episode. Nothing has to be guessed, and a channel can grow as many
 * knowledge folders as it likes without any of them being mistaken for content.
 *
 * A film (ADR-0050) is the other kind of project a library holds, beside its
 * channels: one self-contained work, short or feature length. It has the same
 * three levels under other names, and it is produced at each of them:
 *
 *   [film]/
 *     film.yaml  settings.yaml  .workspace/
 *     bible/ characters/ locations/ references/ footage/ music/ …  <- film knowledge
 *     artifacts/ assets/ journal/ output/ …                        <- the whole film's cut and renders
 *     scenes/
 *       [scene]/
 *         scene.yaml  references/ skills/ sources/                 <- scene knowledge
 *         artifacts/ assets/ journal/ output/ …                    <- the scene's cut and renders
 *         shots/
 *           [shot]/
 *             shot.yaml artifacts/ assets/ attempts/ output/ …     <- the shot's takes and renders
 *
 * A directory with a `film.yaml` is a film. Its levels are addressed with the
 * three positions a channel's are — `channel` is the film, `series` the scene,
 * `episode` the shot — so every tool, route and journal that names an episode
 * names a shot the same way. The scene's and the film's own production units
 * are `<film>/<scene>/_` and `<film>/_/_` (`SELF`).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

/* The container names are shared with the browser, which cannot import this
   module because of `node:path` above. They are defined once, next to the URL
   builder that needs them, and re-exported here so on-disk and in-URL layout
   cannot drift apart. */
import {
  SERIES_CONTAINER,
  EPISODES_CONTAINER,
  SCENES_CONTAINER,
  SHOTS_CONTAINER,
  SELF,
  CONTAINERS,
} from "./library-url.mjs";

export { SERIES_CONTAINER, EPISODES_CONTAINER, SCENES_CONTAINER, SHOTS_CONTAINER, SELF, CONTAINERS };

/** Current layout version, recorded in each workspace contract. */
export const LAYOUT_VERSION = 2;

/**
 * Knowledge folders created at the channel level.
 *
 * These describe the channel itself — who it is and what it knows — as opposed
 * to the series and episodes it contains.
 */
export const CHANNEL_KNOWLEDGE = Object.freeze([
  "brand",
  "characters",
  "references",
  "skills",
  "sources",
  "voices",
]);

/** Knowledge folders created at the series level. */
export const SERIES_KNOWLEDGE = Object.freeze([
  "visual-bible",
  "skills",
  "templates",
  "sources",
  "pipelines",
  "voice-profiles",
]);

/** The file that makes a directory of the library a film. */
export const FILM_MANIFEST = "film.yaml";
/** A scene's own description, in its directory. */
export const SCENE_MANIFEST = "scene.yaml";
/** A shot's own description, in its directory. */
export const SHOT_MANIFEST = "shot.yaml";

/** The folder of a channel, a series or a film that holds its places. In a film they have no record (ADR-0057). */
export const LOCATIONS_DIR = "locations";
/** The record of a place of a channel or a series, in the place's own folder (ADR-0133). */
export const PLACE_MANIFEST = "location.yaml";

/** Knowledge folders created at the film level. */
export const FILM_KNOWLEDGE = Object.freeze([
  "bible",
  "characters",
  "locations",
  "references",
  "skills",
  "sources",
  "voices",
  "footage",
  "music",
]);

/** Knowledge folders created at the scene level. */
export const SCENE_KNOWLEDGE = Object.freeze([
  "references",
  "skills",
  "sources",
]);

/**
 * What every production unit has, whatever its level: an episode, a shot, a
 * scene, a film. The execution service, the journal, the budget and the
 * renders all live in these.
 */
export const UNIT_DIRECTORIES = Object.freeze([
  "artifacts",
  "assets",
  "attempts",
  "journal",
  "output",
  "prompts",
  "reviews",
  "source",
]);

/**
 * A unit's record of its session with the agent (ADR-0064), relative to the
 * unit's folder: the gateway appends one entry a line, whichever agent ran.
 * It sits in `journal/` beside the runtime's `events.jsonl`, which is read by
 * its own name only: nothing reads every file of that folder.
 */
export const AGENT_SESSION_FILE = "agent-session.jsonl";
export const AGENT_SESSION_PATH = join("journal", AGENT_SESSION_FILE);

/** Marker directory identifying a directory as a workspace of some kind. */
export const WORKSPACE_DIR = ".workspace";

/** Editorial inputs for series compilers (ADR-0037). */
export const EPISODE_SPEC_PATH = "episode-spec.json";
export const SERIES_TEMPLATE_MANIFEST = "series-template.json";

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * A unit named in a way the layout cannot place: a caller's mistake, not a
 * fault. A RangeError still, so what caught one before catches this; `code`
 * says which mistake, for whoever answers the caller (the gateway: 400).
 */
export class UnitNameError extends RangeError {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "UnitNameError";
    this.code = code;
  }
}

/** The code of a name that is no unit's: a separator, `..`, a NUL, a leading `.` or `_`, nothing at all. */
export const UNIT_NAME = "UNIT_NAME";

/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export function isName(name) {
  return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[/\\\u0000]/.test(name);
}

/**
 * Whether a folder so named is a level of the library where levels are: a
 * project, a series, an episode, a scene, a shot. The one that says it
 * (ADR-0115): what guards a level's settings and its moves, what reads its
 * budget, what makes its path and the tools' check of a slug all ask this, so
 * that none takes for a unit what another does not hold as one. A name that
 * begins with `.` is the studio's own, and with `_` one set aside.
 */
export function isLevelName(name) {
  return isName(name) && !/^[._]/.test(name);
}

/** A name as a refusal says it: never a control character, never at length. */
const said = (name) => JSON.stringify(typeof name === "string" && name.length > 80 ? `${name.slice(0, 80)}…` : name);

/** Refuse (UnitNameError) a name that is no level's: of a folder set aside, with what makes a unit of it. For a unit somebody named; who walks a library passes over it (`isLevelName`). */
export function holdLevelName(name) {
  if (isName(name) && !isLevelName(name)) {
    throw new UnitNameError(UNIT_NAME, `${said(name)} is no name of a unit: a folder so called is set aside, as every one is that begins with \`${name[0]}\`. Give it another name first, and it is a unit again, with all that is in it`);
  }
  if (!isLevelName(name)) throw new UnitNameError(UNIT_NAME, `${said(name)} is no name of a unit: one folder's name, without a slash, a backslash or \`..\`, that does not begin with \`.\` or \`_\``);
}

// ── Project kinds ───────────────────────────────────────────────────────────

/**
 * What kind of project a directory of the library is: a film when it has a
 * `film.yaml`, a channel otherwise.
 *
 * Read from disk on every call, never cached: a film is created while the
 * gateway and the agent are running, and a stale answer would send its first
 * scene into `series/`. A missing directory is a channel, which is what every
 * path builder computed before films existed.
 */
export function projectKind(root, project) {
  return existsSync(join(root, project, FILM_MANIFEST)) ? "film" : "channel";
}

/**
 * The level a three-position reference names.
 *
 * In a channel that is always an episode. In a film it is the shot, the scene
 * (`episode: "_"`) or the film itself (`series: "_"`).
 */
export function unitLevel(root, ref) {
  return unitLevelAs(projectKind(root, ref.channel), ref);
}

/** The same in a project whose kind is told already: nothing is read. */
export function unitLevelAs(kind, { series, episode }) {
  if (kind !== "film") return "episode";
  if (series === SELF) return "film";
  if (episode === SELF) return "scene";
  return "shot";
}

/**
 * The units a film unit is made of, as references: a scene's shots are found
 * by its caller, this only says where a unit sits. The parent of a shot is its
 * scene's unit, the parent of a scene is the film's, and the film has none.
 */
export function parentUnit({ channel, series, episode }) {
  if (series === SELF) return null;
  if (episode === SELF) return { channel, series: SELF, episode: SELF };
  return { channel, series, episode: SELF };
}

// ── Path builders ───────────────────────────────────────────────────────────

/** `<root>/<channel>` */
export function channelPath(root, channel) {
  return join(root, channel);
}

/** `<root>/<channel>/series`, or `<root>/<film>/scenes`. */
export function seriesContainerPath(root, channel) {
  return join(root, channel, CONTAINERS[projectKind(root, channel)][0]);
}

/** `<root>/<channel>/series/<series>`, or `<root>/<film>/scenes/<scene>`; the film itself for `_`. */
export function seriesPath(root, channel, series) {
  if (series === SELF && projectKind(root, channel) === "film") return channelPath(root, channel);
  holdLevelName(series);
  return join(seriesContainerPath(root, channel), series);
}

/** `<root>/<channel>/series/<series>/episodes`, or `<root>/<film>/scenes/<scene>/shots`. */
export function episodesContainerPath(root, channel, series) {
  return join(seriesPath(root, channel, series), CONTAINERS[projectKind(root, channel)][1]);
}

/**
 * `<root>/<channel>/series/<series>/episodes/<episode>`, or
 * `<root>/<film>/scenes/<scene>/shots/<shot>`.
 *
 * In a film, `_` is the level itself: `(film, scene, "_")` is the scene's
 * directory and `(film, "_", "_")` the film's. A film has no shot outside a
 * scene, so `(film, "_", shot)` is refused rather than guessed at. In a channel
 * there is no such unit, and a name that is no level's is refused in both
 * (`isLevelName`).
 */
export function episodePath(root, channel, series, episode) {
  return episodePathAs(projectKind(root, channel), root, channel, series, episode);
}

/** The same in a project whose kind is told already: nothing is read. */
export function episodePathAs(kind, root, channel, series, episode) {
  const [outer, inner] = CONTAINERS[kind];
  holdLevelName(channel);
  if (kind === "film" && series === SELF) {
    if (episode !== SELF) throw new UnitNameError("SHOT_OUTSIDE_SCENE", `A film's shot is inside a scene: ${channel}/_/${episode} names none`);
    return channelPath(root, channel);
  }
  holdLevelName(series);
  const at = join(channelPath(root, channel), outer, series);
  if (kind === "film" && episode === SELF) return at;
  holdLevelName(episode);
  return join(at, inner, episode);
}

/**
 * Whether a reference names a channel itself (`<channel>/_/_`) or a series
 * itself (`<channel>/<series>/_`), in a project of this kind. Each keeps the
 * history of its own files, and nothing else a unit has: no stage, no session,
 * no ledger. So neither is a unit, `episodePath` refuses both, and only what
 * reads or writes that history asks `historyPath`.
 */
export const isLevelItself = (kind, { episode }) => kind !== "film" && episode === SELF;

/** The folder whose journal a reference names: a unit's, or a channel's or a series' own. */
export function historyPath(root, ref) {
  return historyPathAs(projectKind(root, ref.channel), root, ref);
}

/** The same in a project whose kind is told already: nothing is read. */
export function historyPathAs(kind, root, { channel, series, episode }) {
  if (!isLevelItself(kind, { episode })) return episodePathAs(kind, root, channel, series, episode);
  holdLevelName(channel);
  if (series === SELF) return channelPath(root, channel);
  holdLevelName(series);
  return join(channelPath(root, channel), SERIES_CONTAINER, series);
}

/** `<root>/<film>` */
export function filmPath(root, film) {
  return join(root, film);
}

/** `<root>/<film>/scenes/<scene>` */
export function scenePath(root, film, scene) {
  return join(root, film, SCENES_CONTAINER, scene);
}

/** `<root>/<film>/scenes/<scene>/shots/<shot>` */
export function shotPath(root, film, scene, shot) {
  return join(scenePath(root, film, scene), SHOTS_CONTAINER, shot);
}

/** Exact versioned series-template directory; never resolves "latest". */
export function seriesTemplatePath(root, channel, series, id, version) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new RangeError("Invalid template id");
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)) throw new RangeError("An exact template version is required");
  return join(seriesPath(root, channel, series), "templates", id, version);
}

/** References are append-only records alongside releases, never inside a frozen version. */
export function seriesReferencePath(root, channel, series, templateId, referenceId) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(templateId) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(referenceId)) {
    throw new RangeError("Invalid template or reference id");
  }
  return join(seriesPath(root, channel, series), "templates", templateId, "references", `${referenceId}.json`);
}

/** A reference's withdrawal: beside its descriptor, append-only like it (avg-jao.6). */
export function seriesReferenceWithdrawalPath(root, channel, series, templateId, referenceId) {
  return seriesReferencePath(root, channel, series, templateId, referenceId).replace(/\.json$/, ".withdrawal.json");
}

/**
 * The folder of a place of a channel (`series` left out) or of a series: its
 * record, its pictures, and its 3D sets in `sets/<set>/`, as a film's place
 * keeps them (ADR-0133). A film has no such place: refused.
 */
export function placePath(root, { channel, series }, id) {
  if (projectKind(root, channel) === "film") throw new UnitNameError("PLACE_OF_FILM", `${channel} is a film: its places have no record`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 64) throw new UnitNameError(UNIT_NAME, `${said(id)} is no name of a place: lowercase letters, digits and single hyphens, at most 64`);
  holdLevelName(channel);
  return join(series === undefined ? channelPath(root, channel) : seriesPath(root, channel, series), LOCATIONS_DIR, id);
}

/** What the name of a place's 3D set, or of a step of one, is made of: a film's too (ADR-0057). */
const SET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Whether a name is one a set can have, or a film's place. */
export const isSetName = (name) => typeof name === "string" && SET_NAME.test(name);
function holdSetName(set) {
  if (!isSetName(set)) throw new UnitNameError(UNIT_NAME, `${said(set)} is no name of a set: lowercase letters, digits, underscores and hyphens, at most 64`);
}

/** The folder of a 3D set of a place of a channel or of a series, laid out as a film's (ADR-0137). */
export function placeSetPath(root, level, id, set) {
  holdSetName(set);
  return join(placePath(root, level, id), "sets", set);
}

/** Where a channel or a series keeps the job each set of its places has at a provider: the engine's own (engine-records.mjs, `place-jobs`). */
export const PLACE_JOBS_DIR = ".place-jobs";

/** The note of the one job a set of such a place can have (ADR-0137): beside the places, and not in the set, whose files are anyone's. */
export function placeJobPath(root, level, id, set) {
  holdSetName(set);
  return join(placePath(root, level, id), "..", "..", PLACE_JOBS_DIR, id, `${set}.json`);
}

/** What a step of a set is called: its kind, and the name of what it makes. */
const SET_STEP = /^[a-z0-9][a-z0-9_-]{0,80}$/;
/** Whether a name is one a step of a set can have. */
export const isSetStep = (name) => typeof name === "string" && SET_STEP.test(name);
/** The note of the job a step of a film's set can have (ADR-0138): one for each step, since a film's may be made at once. */
export function filmSetJobPath(root, film, location, set, step) {
  if (projectKind(root, film) !== "film") throw new UnitNameError("PLACE_OF_FILM", `${film} is no film: the jobs of its places' sets are noted by their place`);
  for (const name of [location, set]) holdSetName(name);
  if (!isSetStep(step)) throw new UnitNameError(UNIT_NAME, `${said(step)} is no name of a set's step`);
  return join(channelPath(root, film), PLACE_JOBS_DIR, location, set, `${step}.json`);
}

/** Path to a channel source: shared material episodes pin, never copy (ADR-0035). */
export function sourcePath(root, channel, name) {
  return join(channelPath(root, channel), "sources", name);
}

/**
 * Path to a workspace of any level, from a partial reference.
 * Supplying only `channel` yields the channel path, and so on.
 */
export function workspacePath(root, { channel, series, episode }) {
  if (episode) {
    if (!channel || !series) throw new Error("episode path requires channel and series");
    return episodePath(root, channel, series, episode);
  }
  if (series) {
    if (!channel) throw new Error("series path requires channel");
    return seriesPath(root, channel, series);
  }
  if (!channel) throw new Error("a path requires at least a channel");
  return channelPath(root, channel);
}

// ── Layout detection ────────────────────────────────────────────────────────

/**
 * Names that layout 1 had to treat as "not a series" when scanning a channel
 * directory. Retained only so a migration can recognise a legacy tree; nothing
 * in layout 2 consults it.
 */
export const LEGACY_SERIES_SUPPORT_DIRECTORIES = Object.freeze([
  "assets",
  "pipelines",
  "rigs",
  "shared-assets",
  "skills",
  "sources",
  "templates",
  "voice-profiles",
]);

/**
 * Whether a channel directory listing looks like layout 2.
 *
 * @param entryNames directory names directly inside the channel
 */
export function isLayout2Channel(entryNames) {
  return entryNames.includes(SERIES_CONTAINER);
}

/**
 * Whether a series directory listing looks like layout 2.
 *
 * @param entryNames directory names directly inside the series
 */
export function isLayout2Series(entryNames) {
  return entryNames.includes(EPISODES_CONTAINER);
}
