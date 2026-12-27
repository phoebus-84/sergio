// ---------------------------------------------------------------------------
// How a unit is meant to be made (ADR-0082): said, read and changed
// ---------------------------------------------------------------------------
// A film says it on its own tools (pva_film, pva_update_unit). A series and
// its episodes, which no film tool reaches, say it on these two: what holds
// for an episode, part by part, with whether the episode or its series says
// it; and a change of either. The reading, the merge and the refusals are the
// contracts' and @studio/episode's, as the gateway's routes'.
//
// What could not be read is said to be so. An agent told nothing would make
// the episode as if nobody had said how.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { statSync } from "node:fs";
import {
  AMBIENCE_SOURCES, EFFECTS_SOURCES, MUSIC_SOURCES, PICTURE_SOURCES, SOUND_FIELDS, VOICE_SOURCES, validateApproach, writtenApproach,
  type ApproachInForce, type EpisodeApproachInForce,
} from "@studio/contracts/src/film.mjs";
import { journalChange } from "@studio/contracts/src/file-history.mjs";
import { episodePath, isLevelName, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import {
  changeEpisodeManifest, changeSeriesManifest, readEpisodeManifest, readSeriesManifest, type EpisodeManifestAnswer, type SeriesManifestAnswer,
} from "@studio/episode";
import { resolveConfig } from "./config.js";
import { runBy } from "./run-context.js";

/** One of some words: the schema StringEnum makes, by a type that can be exported. */
const oneOf = <T extends string>(words: readonly T[], description?: string) => Type.Unsafe<T>(StringEnum([...words], description === undefined ? undefined : { description }));

/**
 * How a film, a scene, a series or an episode is meant to be made, for the
 * most part (#300, ADR-0082): one shape for every creation tool, every part
 * optional, in the contracts' words.
 */
export const approachParam = (description: string) => Type.Optional(Type.Object({
  picture: Type.Optional(Type.Object({
    sources: Type.Optional(Type.Array(oneOf(PICTURE_SOURCES), { description: "Where the pictures come from, as a shot's source says it" })),
    mostly: Type.Optional(oneOf(PICTURE_SOURCES, "The source used most: one of sources, when both are given")),
  })),
  sound: Type.Optional(Type.Object({
    voice: Type.Optional(oneOf(VOICE_SOURCES, "none; synthetic (a preset speaker); cloned (a person's voice, with consent); recorded by a person")),
    music: Type.Optional(oneOf(MUSIC_SOURCES, "none; code (Strudel); generated (a ComfyUI workflow); stock (an archive, licensed); own (the person's)")),
    effects: Type.Optional(oneOf(EFFECTS_SOURCES, "none; code (procedural sound); generated (a model); stock (an archive); own (the person's recordings)")),
    ambience: Type.Optional(oneOf(AMBIENCE_SOURCES, "The place's continuous sound: none; code (procedural sound); generated (a model); stock (an archive); own (the person's recordings)")),
  })),
  direction: Type.Optional(Type.String({ description: "Directing notes, in the person's own words" })),
}, { description }));

/** An approach a unit is created with, as it is written; one that does not hold throws, saying where. */
export function approachMade(approach: unknown): unknown {
  const written = writtenApproach(approach);
  const { problems, left } = written === undefined ? { problems: [], left: 0 } : validateApproach(written);
  if (problems.length > 0) throw new Error(`the approach does not hold: ${problems.map((p) => `${p.code} at ${p.path}: ${p.message}`).join("; ")}${left > 0 ? `; and ${left} more` : ""}`);
  return written;
}

/** The parts of an approach in force, in a few words: all of them, or those that `from` says. */
export function approachWords<From extends string>(approach: ApproachInForce<From>, from?: From): string[] {
  const words: string[] = [];
  const { picture, sound, direction } = approach;
  if (picture && (!from || picture.from === from)) {
    const { sources, mostly } = picture.value;
    words.push(mostly ? `pictures mostly ${mostly}${sources ? ` (${sources.join(", ")})` : ""}` : `pictures from ${sources!.join(", ")}`);
  }
  // The sound is said field by field: each the unit's own, else the level's above.
  const fields = sound ? SOUND_FIELDS.filter((field) => sound[field] && (!from || sound[field]!.from === from)) : [];
  if (fields.length > 0) words.push(fields.map((field) => `${field} ${sound![field]!.value}`).join(", "));
  if (direction && (!from || direction.from === from)) words.push(`direction: ${direction.value}`);
  return words;
}

type Answer = { approach: EpisodeApproachInForce; approachUnread: ("episode" | "series")[]; problems: readonly { file: string; code: string; message: string }[]; problemsLeft: number };

/** How many of a record's problems the agent is told: it has the count of the others. */
const FLAWS_TOLD = 3;

/** An episode's approach, or its series', as lines: who says what, and what could not be read. None when nobody says any and all was read. */
export function approachLines({ approach, approachUnread, problems, problemsLeft }: Answer): string[] {
  const own = approachWords(approach, "episode");
  const series = approachWords(approach, "series");
  const flaws = problems.filter(({ file, code }) => code === "invalid" || (code === "unreadable" && (file === "series.json" || file === "episode.json")));
  const more = flaws.length - Math.min(flaws.length, FLAWS_TOLD) + problemsLeft;
  return [
    ...(own.length > 0 ? [`the episode's own: ${own.join(" · ")}`] : []),
    ...(series.length > 0 ? [`the series': ${series.join(" · ")}`] : []),
    ...flaws.slice(0, FLAWS_TOLD).map(({ message }) => `⚠️ ${message}`),
    ...(more > 0 ? [`⚠️ and ${more} more that do not hold in it`] : []),
    ...(approachUnread.length > 0 ? [`⚠️ What the ${approachUnread.join(" and the ")} says of it is not known: do not take it as unsaid. Tell the person which file cannot be read.`] : []),
  ];
}

type ToolResult = { content: { type: "text"; text: string }[]; details: Record<string, unknown>; isError?: boolean };

function fail(error: unknown): ToolResult {
  const e = error as { message?: string; code?: string; problems?: readonly { code: string; message: string; path?: string }[] };
  const problems = (e.problems ?? []).slice(0, 30).map((p) => `  - ${p.code}${p.path ? ` at ${p.path}` : ""}: ${p.message}`);
  return {
    content: [{ type: "text", text: [`❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(error)}`, ...problems].join("\n") }],
    details: { code: e.code ?? null, problems: e.problems ?? [] },
    isError: true as unknown as boolean,
  };
}

const refused = (code: string, message: string) => Object.assign(new Error(message), { code });

const FILMS = (film: string) => `${film} is a film: pva_film says how it and its scenes are meant to be made, and pva_update_unit changes it`;

interface Level { channel: string; series: string; episode?: string }

const isFolder = (dir: string): boolean => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** The series, or the episode, a call names: there, and a channel's. */
function levelOf(root: string, params: Level): Level {
  const { channel, series } = params;
  const { episode } = params;
  if (projectKind(root, channel) === "film") throw refused("bad-unit", FILMS(channel));
  // Taken as left out, a name that is none would have the whole series changed for one episode.
  for (const [what, name] of [["a series", series], ["an episode", episode]] as [string, string | undefined][]) {
    if (name !== undefined && !isLevelName(name as string)) throw refused("bad-unit", `${JSON.stringify(String(name).slice(0, 80))} is no name of ${what}: give its own, or, for the series itself, leave \`episode\` out`);
  }
  if (!isFolder(seriesPath(root, channel, series))) throw refused("no-unit", `there is no series ${channel}/${series}`);
  if (episode && !isFolder(episodePath(root, channel, series, episode))) throw refused("no-unit", `there is no episode ${channel}/${series}/${episode}`);
  return { channel, series, ...(episode ? { episode } : {}) };
}

const labelOf = ({ channel, series, episode }: Level): string => [channel, series, episode].filter(Boolean).join("/");

const read = (root: string, { channel, series, episode }: Level): Promise<EpisodeManifestAnswer | SeriesManifestAnswer> =>
  episode ? readEpisodeManifest(root, { channel, series, episode }) : readSeriesManifest(root, { channel, series });

function said(level: Level, answer: Answer): string {
  const lines = approachLines(answer);
  const nobody = level.episode ? "Neither the episode nor its series says how it is meant to be made" : "The series does not say how its episodes are meant to be made";
  return lines.length > 0 ? `How ${labelOf(level)} is meant to be made, for the most part:\n${lines.map((line) => `  ${line}`).join("\n")}` : `${nobody}. That is fine: ask, or follow the brief.`;
}

const detailsOf = ({ approach, approachUnread }: Answer) => ({ approach, approachUnread });

const PLACE = {
  channel: Type.String({ description: "The channel" }),
  series: Type.String({ description: "A series of the channel" }),
};

export function registerApproachTools(pi: ExtensionAPI): void {
  const root = async (): Promise<string> => (await resolveConfig()).libraryRoot;

  pi.registerTool({
    name: "pva_approach",
    label: "How It Is Made",
    description:
      "How an episode is meant to be made, for the most part: where its pictures come from, where its voice, music, effects and ambience come from, " +
      "and the person's directing notes. Each part is the episode's own, else its series', and the answer says which. Without `episode`, the series'. " +
      "Read it before writing a brief, a script, an art direction or a spec, and before choosing a voice or music. It is a preference, not a rule: " +
      "say every departure from it, with its reason. A film and its scenes say theirs in pva_film.",
    parameters: Type.Object({ ...PLACE, episode: Type.Optional(Type.String({ description: "An episode of the series. Omitted: the series itself" })) }),
    async execute(_id, params) {
      try {
        const library = await root();
        const level = levelOf(library, params);
        const answer = await read(library, level);
        return { content: [{ type: "text", text: said(level, answer) }], details: detailsOf(answer) };
      } catch (error) {
        return fail(error);
      }
    },
  });

  pi.registerTool({
    name: "pva_set_approach",
    label: "Change How It Is Made",
    description:
      "Change how a series' episodes are meant to be made or, with `episode`, how one episode is made otherwise. `approach` is merged part by part " +
      "(picture, sound, direction), and inside picture and sound field by field: what is given replaces what it names (`sources` given replaces the sources), " +
      "null removes it, what is not named stays, and `approach: null` removes it all. What an episode does not say, or takes back, is its series'. " +
      "Only when the person said so or agreed to it. For a film or a scene, pva_update_unit.",
    parameters: Type.Object({
      ...PLACE,
      episode: Type.Optional(Type.String({ description: "The one episode that is made otherwise. Omitted: the series, for all its episodes" })),
      approach: Type.Union([Type.Record(Type.String(), Type.Any()), Type.Null()], {
        description: "{ picture: { sources, mostly }, sound: { voice, music, effects, ambience }, direction }, each part and field optional; null takes one back. " +
          `Pictures: ${PICTURE_SOURCES.join(", ")}. Voice: ${VOICE_SOURCES.join(", ")}. Music, effects, ambience: ${MUSIC_SOURCES.join(", ")}`,
      }),
    }),
    async execute(_id, params) {
      try {
        const library = await root();
        const level = levelOf(library, params);
        const { channel, series, episode } = level;
        const by = runBy();
        const set = { approach: params.approach };
        if (!episode) {
          const { answer, written } = await changeSeriesManifest({ root: library, origin: by.origin, writer: by.writer, correlationId: by.correlationId }, { channel, series }, set);
          return { content: [{ type: "text", text: `${written ? "✅ changed" : "● nothing to change"}\n${said(level, answer)}` }], details: detailsOf(answer) };
        }
        const ref = { channel, series, episode };
        const { answer, keys } = await changeEpisodeManifest(library, ref, set);
        if (keys.length > 0) {
          await journalChange(library, ref, { type: "manifest-changed", data: { document: "manifest", keys, origin: by.origin } }, { writer: by.writer, correlationId: by.correlationId });
        }
        return { content: [{ type: "text", text: `${keys.length > 0 ? "✅ changed" : "● nothing to change"}\n${said(level, answer)}` }], details: detailsOf(answer) };
      } catch (error) {
        return fail(error);
      }
    },
  });
}
