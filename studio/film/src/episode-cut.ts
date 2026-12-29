// ---------------------------------------------------------------------------
// What an episode's cut takes from its series, and what it may be cut from
// ---------------------------------------------------------------------------
// A film says its format and its loudness in film.yaml, and every file of the
// film may be cut from. A series' episode has neither said in one place of its
// own: its series' profile ends in the timeline compiled for it. And beside it
// in its channel are other series and other episodes, whose files are not its
// to use by name: what an episode takes of another is said by its pin
// (ADR-0035, ADR-0116). Everything else of a cut is one code for both.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import cutSchema from "@studio/contracts/schemas/v1alpha1/cut-timeline.schema.json" with { type: "json" };
import type { CutFormat } from "@studio/contracts/src/cut-timeline.mjs";
import { guardedName } from "@studio/contracts/src/engine-records.mjs";
import { EPISODES_CONTAINER, EPISODE_SPEC_PATH, SERIES_CONTAINER, channelPath, filmPath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { OUTPUT_PROFILES } from "@studio/contracts/src/output-profiles.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { check } from "@studio/contracts/src/schema-lite.mjs";
import { PINS_DIR, sourceDir, sourceLink } from "@studio/contracts/src/source-pins.mjs";
import { realPathOfSync } from "@studio/contracts/src/write-place.mjs";
import { leadsOut } from "./footage.js";
import { FilmError, cutLevelOf, cutUnitDir, unitLabel, type UnitRef } from "./units.js";

/** Where an episode's compiled timeline is, relative to it (@studio/episode). */
const TIMELINE = "artifacts/edit-timeline.json";
/** What an episode with no spec is built in when nothing says otherwise: @studio/episode's DEFAULT_PROFILE and TIMELINE_FPS, which a test holds these to. */
export const EPISODE_DEFAULTS = Object.freeze({ profile: "youtube-1920x1080", fps: 30 });

const defaultProfile = () => OUTPUT_PROFILES.find(({ id }) => id === EPISODE_DEFAULTS.profile)!;

interface Timeline {
  fps?: unknown;
  resolution?: { width?: unknown; height?: unknown };
  profile?: { id?: unknown; loudness?: { integrated?: unknown; truePeak?: unknown } };
}

/** The episode's compiled timeline as its file holds it; null when it has none, undefined when what is there cannot be read as one of the episode's. */
function timelineOf(root: string, ref: UnitRef): Timeline | null | undefined {
  const dir = cutUnitDir(root, ref);
  const file = join(dir, TIMELINE);
  if (!existsSync(file)) return null;
  try {
    if (leadsOut(root, ref, dir, TIMELINE)) return undefined;
    const doc: unknown = JSON.parse(readRegularFileSync(file).toString("utf-8"));
    return doc !== null && typeof doc === "object" && !Array.isArray(doc) ? (doc as Timeline) : undefined;
  } catch {
    return undefined;
  }
}

/** The format an episode's cut is made in: its compiled timeline's; with neither a timeline nor a spec, the one its timeline would be built in. */
export function episodeFormat(root: string, ref: UnitRef): CutFormat {
  const timeline = timelineOf(root, ref);
  const refuse = (why: string): never => { throw new FilmError(`${unitLabel(ref)} has no format to cut in: ${why}`, "no-format"); };
  if (timeline === null) {
    if (existsSync(join(cutUnitDir(root, ref), EPISODE_SPEC_PATH))) return refuse(`its spec is not compiled yet, and its series' format is in the timeline that makes (${TIMELINE}). Build the timeline first`);
    const { id, width, height } = defaultProfile();
    return { id, width, height, fps: EPISODE_DEFAULTS.fps };
  }
  if (timeline === undefined) return refuse(`${TIMELINE} cannot be read. Build the timeline again`);
  return formatOfTimeline(ref, timeline);
}

/** The format of a cut laid from a timeline of the episode: refused, `no-format`, when it is one a cut cannot be in. */
export function formatOfTimeline(ref: UnitRef, timeline: Pick<Timeline, "fps" | "resolution" | "profile">): CutFormat {
  const { id } = timeline.profile ?? {};
  const said = { width: timeline.resolution?.width, height: timeline.resolution?.height, fps: timeline.fps };
  const holds = (format: unknown) => check(cutSchema, cutSchema.$defs.Format, format).length === 0;
  if (!holds(said)) throw new FilmError(`${unitLabel(ref)} has no format to cut in: its timeline is ${String(said.width)}×${String(said.height)} at ${String(said.fps)} frames a second, which a cut cannot be`, "no-format");
  return (holds({ id, ...said }) ? { id, ...said } : said) as CutFormat;
}

/** The loudness an episode is delivered at: its compiled timeline's profile's, else the default one's. */
export function episodeLoudness(root: string, ref: UnitRef): { integrated: number; truePeak: number } {
  const said = timelineOf(root, ref)?.profile?.loudness;
  const { integrated, truePeak } = typeof said?.integrated === "number" && typeof said.truePeak === "number" ? said as { integrated: number; truePeak: number } : defaultProfile().loudness;
  return { integrated, truePeak };
}

// ── The files of its project ────────────────────────────────────────────────

/** Where a file of the project named by a cut is, and why it is not the unit's to use, null when it is. */
export interface ProjectFile {
  file: string;
  refused: string | null;
}

/** What the project is called to a person: the film, or the channel. */
export const projectWord = (root: string, ref: UnitRef): "film" | "channel" => (cutLevelOf(root, ref) === "episode" ? "channel" : "film");

/** The names of `file` below `folder`, both real; null when it is not inside. */
function below(folder: string, file: string): string[] | null {
  const at = relative(folder, file);
  return at === "" || at === ".." || at.startsWith(`..${sep}`) || isAbsolute(at) ? null : at.split(sep);
}

const HASH = /^sha256:[0-9a-f]{64}$/;

/** The hash that a pin of the episode lists `file` with, of a channel's source or of another episode, which is a folder of the channel's own; null when none does. */
function pinnedAs(root: string, ref: UnitRef, asked: string[]): string | null {
  const [first, second, , fourth] = asked;
  // By the containers' own names, to the letter: another spelling is another folder where the disk tells them apart.
  if (first !== "sources" && (first !== SERIES_CONTAINER || asked[2] !== EPISODES_CONTAINER)) return null;
  const rest = asked.slice(first === "sources" ? 2 : 4).join("/");
  const isAsked = (source: { kind?: unknown; name?: unknown; series?: unknown; episode?: unknown } | undefined): boolean =>
    (first === "sources" ? source?.kind === "channel-source" && source.name === second : source?.kind === "episode" && source.series === second && source.episode === fourth);
  const pins = join(cutUnitDir(root, ref), ...PINS_DIR.split("/"));
  let names: string[];
  try {
    names = readdirSync(pins).filter((name) => name.endsWith(".json") && !name.startsWith("."));
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const pin = JSON.parse(readRegularFileSync(join(pins, name)).toString("utf-8")) as { kind?: unknown; source?: { kind: string; name?: string; series?: string; episode?: string }; files?: Record<string, { hash?: unknown } | null> };
      if (pin.kind !== "SourcePin" || !isAsked(pin.source) || !pin.files || !Object.hasOwn(pin.files, rest) || sourceLink(root, ref.channel, pin.source as never) !== null) continue;
      // What says no hash was made from no file.
      const hash = pin.files[rest]?.hash;
      if (typeof hash !== "string" || !HASH.test(hash)) continue;
      const dir = realPathOfSync(sourceDir(root, ref.channel, pin.source as never));
      // Through no link: a pin lists the files of its source alone.
      if (realPathOfSync(join(dir, rest)) === join(dir, rest)) return hash;
    } catch { /* no pin that can be read */ }
  }
  return null;
}

/** The hash a file of the project was pinned with, when it is by a pin that an episode is cut from it; null for any other. */
export const pinnedHash = (root: string, ref: UnitRef, asked: string): string | null => (projectWord(root, ref) === "film" ? null : pinnedAs(root, ref, asked.split("/")));

/**
 * A file of the project (`project` of a clip's source), where it is, and
 * whether the unit may be cut from it. Any file of a film may; of a channel,
 * an episode has what is shared: the channel's own folders and its series',
 * and of its sources and its other episodes what it pins. Told by the name it
 * is asked by and by where it really is.
 */
export function projectFile(root: string, ref: UnitRef, asked: string): ProjectFile {
  if (projectWord(root, ref) === "film") {
    const base = filmPath(root, ref.channel);
    return { file: join(base, asked), refused: leadsOut(root, ref.channel, base, asked) ? "outside the film: a link, or its path, leads out of it" : null };
  }
  const base = channelPath(root, ref.channel);
  const file = join(base, asked);
  const refused = (why: string): ProjectFile => ({ file, refused: why });
  const parts = asked.split("/");
  const others = "not shared with this episode: of another series or episode, and of the channel's sources, a cut uses the files that the episode pins (source/pins), and its own by `path`";
  const [first, second, third] = parts;
  const [outer, inner] = [guardedName(first ?? ""), guardedName(third ?? "")];
  if (outer === "sources" || (outer === SERIES_CONTAINER && inner === EPISODES_CONTAINER)) return pinnedAs(root, ref, parts) !== null ? { file, refused: null } : refused(others);
  if (outer === SERIES_CONTAINER && (first !== SERIES_CONTAINER || second !== ref.series || parts.length < 4)) return refused(others);
  const real = realPathOfSync(file);
  // Its series' folder may be a link its owner made (ADR-0097).
  const inSeries = below(realPathOfSync(seriesPath(root, ref.channel, ref.series)), real);
  const inChannel = below(realPathOfSync(base), real);
  const names = inSeries ?? inChannel;
  if (!names || names.some((name) => name.startsWith("."))) return refused("outside the channel: a link, or its path, leads out of it");
  const held = guardedName(names[0]!);
  return (inSeries ? held === EPISODES_CONTAINER : held === SERIES_CONTAINER || held === "sources") ? refused(others) : { file, refused: null };
}
