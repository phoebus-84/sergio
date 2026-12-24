// ---------------------------------------------------------------------------
// Finding a unit's media by what they show (ADR-0087): the index, by
// description, like this one, the most different of a list
// ---------------------------------------------------------------------------
// Local and free: the model runs on this machine and nothing is sent
// anywhere. It is installed by a person (`sergio meaning install`), never
// fetched from here; until then these tools say what is missing. The search
// by words (pva_footage, pva_search_local_media) needs none of it.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { fileInput } from "@av/media-input";
import { MODEL_NAME, MediaIndexError, installedModel, siglipEmbedder, type Embedder, type SiglipEmbedder } from "@av/media-index";
import { ArchiveError } from "@av/archive-media";
import type { MediaFound, MediaPlace, MeaningRefusal } from "@studio/contracts/bindings/ts/media-meaning.js";
import { FOOTAGE_ORIGINS, type FootageOrigin } from "@studio/film";
import { SELF } from "@studio/contracts/src/layout.mjs";
import { archiveSettings } from "./archive-tools.js";
import { resolveConfig } from "./config.js";
import { NotIndexed, findByMeaning, findSimilar, pickDifferent, refreshMeaning, type MediaFilters, type MediaScope, type MediaUnit } from "./media-meaning.js";
import { workspaceOf } from "./workspace-target.js";

/** How much a file's own words count when the caller does not say. */
const WORDS_WEIGHT = 0.25;

export const MODEL_MISSING =
  `Searching by meaning needs a picture and text model that is not installed on this machine (${MODEL_NAME}). ` +
  "To install it, once, run `sergio meaning install` in a terminal (about 800 MB; nothing leaves this machine when it searches). " +
  "The search by words works without it: pva_footage and pva_search_local_media.";

/** The unit asked from, by the names every unit has: a film, or an episode of a series. */
const UNIT_PARAMS = {
  channel: Type.String({ description: "The channel of the episode; or a film's slug" }),
  series: Type.Optional(Type.String({ description: "The episode's series, with episode. In a film leave both out, or name the scene" })),
  episode: Type.Optional(Type.String({ description: "The episode, with series; in a film, the shot, or _ for the scene itself" })),
};
const CLOSED = { additionalProperties: false };
type UnitParams = { channel: string; series?: string; episode?: string };
/** `channel` and `series` and `episode`, checked as every tool checks a unit's names. */
function unitOf(root: string, { channel, series, episode }: UnitParams): MediaUnit {
  if (series === undefined && episode === undefined) {
    // Its name held to the same rule, with a unit's place filled in.
    workspaceOf(root, { channel, series: SELF, episode: SELF });
    return { channel };
  }
  workspaceOf(root, { channel, ...(series === undefined ? {} : { series }), ...(episode === undefined ? {} : { episode }) });
  return { channel, series: series!, episode: episode! };
}
const FILTER_PARAMS = {
  scope: Type.Optional(StringEnum(["footage", "held", "both"], { description: "Where to look: footage (a film's footage log; an episode has none), held (pictures and videos fetched from archives, with a record of their licence: the unit's own and those of the rest of its channel or film), or both. Default both" })),
  kind: Type.Optional(StringEnum(["video", "image"], { description: "Only videos, or only still pictures. Default both" })),
  origin: Type.Optional(StringEnum([...FOOTAGE_ORIGINS], { description: "Only material of this origin, as the footage log says it. Held media count as stock" })),
  // Not `scene`: that names the unit asked from, to every tool and to the gateway, which fills it in.
  forScene: Type.Optional(Type.String({ description: "In a film, only footage shot for this scene and media held in the scene's folder: the scene's slug" })),
  onlyAllowed: Type.Optional(Type.Boolean({ description: "Leave out what the licence policy of the series, the channel or the film does not admit, or whose licence cannot be told (default false: each answer says whether it is admitted, and why not)" })),
  without: Type.Optional(Type.Array(Type.String(), { maxItems: 500, description: "Ids to leave out: what was seen already" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "How many answers at most. Default 10" })),
};

type FilterParams = { scope?: string; kind?: string; origin?: string; forScene?: string; onlyAllowed?: boolean; without?: string[]; limit?: number };
const filtersOf = (p: FilterParams): MediaFilters & { limit?: number } => ({
  ...(p.scope ? { scope: p.scope as MediaScope } : {}), ...(p.kind ? { kind: p.kind as "video" | "image" } : {}), ...(p.origin ? { origin: p.origin as FootageOrigin } : {}),
  ...(p.forScene ? { scene: p.forScene } : {}), ...(p.onlyAllowed ? { onlyAllowed: true } : {}), ...(p.without ? { without: p.without } : {}), ...(p.limit ? { limit: p.limit } : {}),
});

function refusalOf(error: unknown): MeaningRefusal {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof NotIndexed) return { code: error.code, message };
  if (!(error instanceof MediaIndexError)) return { code: "failed", message: error instanceof ArchiveError ? `${error.code}: ${message}` : message };
  switch (error.code) {
    case "model-missing": return { code: error.code, message: MODEL_MISSING };
    case "other-model": case "damaged": return { code: error.code, message: `${message}. pva_index_media_meaning does it` };
    case "cancelled": return { code: error.code, message: "Stopped. What was indexed is kept: run it again to go on from there" };
    case "runtime-missing": return { code: error.code, message: `${message}. If its files were damaged, \`sergio meaning install\` fetches them again` };
    case "runtime-failed": return { code: error.code, message: `${message}. Try again; if it says the same, start Sergio (and its gateway) again. The search by words works without it: pva_footage and pva_search_local_media` };
    case "unreadable-picture": case "install-failed": case "in-the-way": return { code: "failed", message };
    default: return { code: error.code, message };
  }
}

const fail = (error: unknown) => {
  const refusal = refusalOf(error);
  return {
    content: [{ type: "text" as const, text: `❌ ${refusal.message}` }],
    details: { ...refusal } as Record<string, unknown>,
    isError: true as unknown as boolean,
  };
};

const placeLines = (project: string, media: MediaPlace): string[] => {
  const file = [media.workspace, media.path].filter(Boolean).join("/");
  const facts = [
    media.source === "footage" ? `footage, ${media.origin}` : `held, from ${media.provider}`, media.kind,
    ...(media.inUnit ? [] : media.recordPath ? [`not in this unit: pva_reuse_local_media with sourceRecordPath ${media.recordPath}`] : []),
    ...(media.scene ? [`${media.scene}${media.shot ? `/${media.shot}` : ""}`] : []), ...(media.licence ? [media.licence] : []),
  ];
  return [
    `   ${facts.join(" · ")}${media.allowed ? "" : ` · not admitted by the licence policy: ${media.refusal}`}`,
    `   file ${project}/${file}${media.sheet ?? media.preview ? ` · look at ${project}/${media.sheet ?? media.preview}` : ""}${media.alsoAt.length ? ` · also ${media.alsoAt.join(", ")}` : ""}`,
  ];
};

function foundText(found: MediaFound, what: string): string {
  const behind = found.notIndexed > 0 ? [`⚠️ ${found.notIndexed} of the files ${found.notIndexed === 1 ? "is" : "are"} new or changed and not in the index as now: pva_index_media_meaning brings it up to date`] : [];
  if (found.hits.length === 0) return [`Nothing to answer ${what}: the filters leave no file.`, ...behind].join("\n");
  return [
    `${found.hits.length} of ${found.searched} files ${what}, best first. The scores order this answer only; look before using one.`,
    ...found.hits.flatMap(({ media, at, score }) => [
      `- ${media.id}: «${media.title}»${at === null ? "" : ` at ${at} s`} — ${score.toFixed(3)}`, ...placeLines(found.project, media),
    ]),
    ...behind,
  ].join("\n");
}

export function registerMeaningTools(pi: ExtensionAPI, options: { embedder?: () => Embedder } = {}): void {
  let installed: SiglipEmbedder | undefined;
  // Looked for at each call: installing it, or another in its place, needs no restart.
  const embedder = options.embedder ?? (() => {
    if (!installed || installedModel()?.id !== installed.model) {
      void installed?.release();
      installed = siglipEmbedder({ input: fileInput });
    }
    return installed;
  });
  // With the session, the MCP server or the gateway that hosts these tools.
  pi.on("session_shutdown", async () => { await installed?.close(); });
  const setting = async (params: UnitParams) => {
    // The model first: nothing else about the unit matters without it.
    const model = embedder();
    const { libraryRoot } = await resolveConfig();
    const unit = unitOf(libraryRoot, params);
    // An episode is held to its series' settings over the channel's, as when it fetches.
    return { model, root: libraryRoot, unit, policy: archiveSettings(libraryRoot, unit.channel, unit.series).policy };
  };

  // A name a tool does not take is refused: dropped, a caller would read an answer to another question.
  const register: ExtensionAPI["registerTool"] = (tool) => {
    const taken = Object.keys((tool.parameters as unknown as { properties: object }).properties);
    pi.registerTool({
      ...tool,
      async execute(...call) {
        const unknown = Object.keys(call[1] as object).filter((name) => !taken.includes(name));
        if (unknown.length > 0) {
          return fail(new MediaIndexError(`${tool.name} takes no ${unknown.map((name) => `"${name}"`).join(", ")}: it takes ${taken.join(", ")}`, "bad-input")) as never;
        }
        return tool.execute(...call);
      },
    });
  };

  register({
    name: "pva_index_media_meaning",
    label: "Index Media by Meaning",
    description:
      "Build or refresh the index of what a film's or a channel's media show, so that they can be found by description (pva_find_by_meaning): the pictures and " +
      "videos it holds from archives, in any of its episodes or shots, and a film's footage. One index serves every episode of the channel. A clip is indexed by several instants. A file whose size or time changed is hashed, and read again only when its bytes are others; it can be stopped and run again to go on. " +
      "Run it after bringing material in. Local, $0: about a fifth of a second a picture on a CPU, a dozen pictures or more for a clip. Needs the model `sergio meaning install` puts on this machine.",
    parameters: Type.Object({ ...UNIT_PARAMS }, CLOSED),
    async execute(_id, params, signal, onUpdate) {
      try {
        const { model, root, unit, policy } = await setting(params);
        const done = await refreshMeaning(root, unit, model, {
          policy, ...(signal ? { signal } : {}),
          onProgress: ({ done: count, total, title }) => onUpdate?.({ content: [{ type: "text" as const, text: `${count} of ${total}: ${title}` }], details: { done: count, total, title } }),
        });
        const text = [
          `✅ ${done.project}: ${done.items} files${done.unit && done.inUnit < done.items ? `, ${done.inUnit} of them ${done.unit}'s own,` : ""} indexed by ${done.moments} pictures (${done.embedded} read now, ${done.kept} unchanged` +
            `${done.copied ? `, ${done.copied} copies of one indexed` : ""}${done.removed ? `, ${done.removed} gone` : ""}), ${done.seconds} s`,
          ...(done.rebuilt ? [`The index was made again from the files: ${done.rebuilt}`] : []),
          ...done.problems.map(({ title, message }) => `⚠️ ${title}: ${message}`),
        ].join("\n");
        return { content: [{ type: "text" as const, text }], details: { ...done } as Record<string, unknown> };
      } catch (error) {
        return fail(error);
      }
    },
  });

  register({
    name: "pva_find_by_meaning",
    label: "Find Media by Meaning",
    description:
      "Find pictures and videos for an episode or a film by what they show, among those it and its channel hold and a film's footage, from a description in plain words, in English, Italian or another language " +
      "(\"a lone figure walking home in the rain\"), tagged or not. Each file once, with the instant of a clip that matches best and a sheet or still to look at. " +
      "It ranks, it does not judge: the first is the nearest there is, not necessarily a match. For a name, a tag or a note, search by words: pva_footage, pva_search_local_media. $0, local.",
    parameters: Type.Object({
      ...UNIT_PARAMS,
      description: Type.String({ minLength: 1, maxLength: 500, description: "What the picture shows, as one would describe it to a person: who or what, doing what, where, the light, the framing" }),
      ...FILTER_PARAMS,
      wordsWeight: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: `How much a file's own words (name, tags, notes, title) count beside its picture: 0 the picture alone, 1 the words alone. Default ${WORDS_WEIGHT}` })),
    }, CLOSED),
    async execute(_id, params, signal) {
      try {
        const { model, root, unit, policy } = await setting(params);
        const found = await findByMeaning(root, unit, model, params.description, {
          ...filtersOf(params), policy, wordsWeight: params.wordsWeight ?? WORDS_WEIGHT, ...(signal ? { signal } : {}),
        });
        return { content: [{ type: "text" as const, text: foundText(found, `for "${params.description}"`) }], details: { ...found } as Record<string, unknown> };
      } catch (error) {
        return fail(error);
      }
    },
  });

  register({
    name: "pva_find_similar_media",
    label: "Find Similar Media",
    description:
      "Find media that look like one of those an episode or a film can use (an id pva_find_by_meaning answered), without the near-copies of each other a plain search would give: " +
      "alternatives to a clip, material that goes with it. $0, local.",
    parameters: Type.Object({
      ...UNIT_PARAMS,
      id: Type.String({ description: "The file to start from: its id, as pva_find_by_meaning gives it" }),
      at: Type.Optional(Type.Number({ minimum: 0, description: "For a clip, the instant to start from, seconds. Without it, the clip as a whole" })),
      diversity: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "How different from each other the answers must be: 0 simply the nearest, copies and all; 1 as unlike each other as can be. Default 0.5" })),
      ...FILTER_PARAMS,
    }, CLOSED),
    async execute(_id, params, signal) {
      try {
        const { model, root, unit, policy } = await setting(params);
        const found = await findSimilar(root, unit, model, params.id, {
          ...filtersOf(params), policy, ...(params.at === undefined ? {} : { at: params.at }), ...(params.diversity === undefined ? {} : { diversity: params.diversity }), ...(signal ? { signal } : {}),
        });
        return { content: [{ type: "text" as const, text: foundText(found, `like ${params.id}`) }], details: { ...found } as Record<string, unknown> };
      } catch (error) {
        return fail(error);
      }
    },
  });

  register({
    name: "pva_pick_different_media",
    label: "Pick Different Media",
    description:
      "Of a list of media (ids pva_find_by_meaning answered), keep the ones most unlike each other: a varied handful out of many takes of the same thing. $0, local.",
    parameters: Type.Object({
      ...UNIT_PARAMS,
      ids: Type.Array(Type.String(), { minItems: 1, maxItems: 500, description: "The files to choose among: their ids, as pva_find_by_meaning gives them" }),
      keep: Type.Integer({ minimum: 1, maximum: 50, description: "How many to keep" }),
    }, CLOSED),
    async execute(_id, params, signal) {
      try {
        const { model, root, unit, policy } = await setting(params);
        const picked = await pickDifferent(root, unit, model, params.ids, params.keep, { policy, ...(signal ? { signal } : {}) });
        const text = [
          `${picked.picks.length} of ${params.ids.length}, the most unlike each other:`,
          ...picked.picks.flatMap(({ media }) => [`- ${media.id}: «${media.title}»`, ...placeLines(picked.project, media)]),
          ...(picked.notIndexed.length ? [`⚠️ not in the index, left out: ${picked.notIndexed.join(", ")}`] : []),
        ].join("\n");
        return { content: [{ type: "text" as const, text }], details: { ...picked } as Record<string, unknown> };
      } catch (error) {
        return fail(error);
      }
    },
  });
}
