// ---------------------------------------------------------------------------
// Research: what informs a film and does not end up in it (ADR-0095)
// ---------------------------------------------------------------------------
// Sources, the citations of them in a text, and reference pictures, at any
// level: a channel, a series, an episode, a film, a scene, a shot. The records,
// where they are and what a level sees are the contracts' (research.mjs); the
// stills of films are found by @av/reference-stills. Here they become tools.
//
// A level is named as every tool names a unit, with fewer names for one above:
// no episode is the series, no series the channel. `level` says it too, for
// whoever is held to one unit (a person's run is: its names are the unit's).
//
// Nothing here searches the web: the harness does, where it can, and what it
// finds is written down with pva_add_research_source.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { sizeOf } from "@av/archive-media";
import { createStills, stillExtension, type Still, type Stills } from "@av/reference-stills";
import {
  REFERENCES_DIR, REFERENCE_USES, SOURCE_TYPES, citationsRead, describeReference, isResearchId, projectReferences, referenceRecordPath, researchIdFrom,
  researchLevel, researchReferences, researchSources, sourceRecordPath, stillsOfProviders, validateResearch,
  type Level, type ReferencePicture, type ReferenceUse, type ResearchLevel, type ResearchSource, type SourceType,
} from "@studio/contracts/src/research.mjs";
import { SELF, projectKind } from "@studio/contracts/src/layout.mjs";
import { runBy } from "./run-context.js";
import { guardPath } from "./trust-guards.js";
import { jsonText, putInUnit, withStaging, type Output } from "./unit-writes.js";

const USER_AGENT = "sergio-reference-stills/0.1 (https://github.com/phoebus-84/sergio)";
/** A picture to look at: larger than this is something else. */
const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
/** How many are said in words: the details have every one. */
const SAID = 60;

const LEVEL_PARAMS = {
  channel: Type.String({ description: "Channel slug; or a film's slug" }),
  series: Type.Optional(Type.String({ description: "Series slug; in a film, the scene, or _ for the film itself. Left out: the channel, or the film" })),
  episode: Type.Optional(Type.String({ description: "Episode slug, with series; in a film, the shot, or _ for the scene itself. Left out: the series, or the scene" })),
};
const KEPT_AT = {
  ...LEVEL_PARAMS,
  level: Type.Optional(StringEnum(["own", "series", "channel"], {
    description: "Which level keeps it, so that others see it too: own (default), the one named; series, the series it is in (in a film, the scene), seen by all its episodes; channel, the channel (in a film, the film), seen by all of it",
  })),
};

interface LevelParams { channel: string; series?: string; episode?: string; level?: string }

const libraryRoot = (): string => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

/** The level the parameters name, which must be there. */
function levelOf(root: string, { channel, series, episode, level = "own" }: LevelParams): ResearchLevel {
  for (const name of [channel, series, episode]) {
    if (name !== undefined && (name === SELF ? name === channel : !SLUG.test(name) || name.includes(".."))) throw new Error(`"${name}" is not a slug`);
  }
  // Its values are the schema's, which the harness holds a call to.
  const found = researchLevel(root, { channel, ...(level === "channel" ? {} : { series, ...(level === "series" ? {} : { episode }) }) });
  if (level === "series" && found.at.series === undefined) throw new Error(`${channel} is named with no series or scene: leave level out, or name one`);
  if (!existsSync(found.dir) || !statSync(found.dir).isDirectory()) throw new Error(`there is no ${found.at.level} ${labelOf(found.at)}`);
  return found;
}

const labelOf = ({ channel, series, episode }: Level): string => [channel, series, episode].filter(Boolean).join("/");
const answer = (text: string, details: object) => ({ content: [{ type: "text" as const, text }], details: details as Record<string, unknown> });
const given = <T extends object>(fields: T): Partial<T> => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
const revisionOf = (text: Buffer): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The words of a query, each to be somewhere in what is said of a record. */
const matches = (query: string | undefined, said: readonly (string | number | undefined)[]): boolean => {
  const text = said.filter((one) => one !== undefined).join(" ").toLowerCase();
  return (query ?? "").toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
};

/** Put a record, and what comes with it, in its level: what was there is kept, and the file is held to what was read. */
async function keepRecord(root: string, level: ResearchLevel, definition: string, path: string, record: object, before: Buffer | null, files: Output[] = []): Promise<void> {
  const problems = validateResearch(definition, record);
  if (problems.length > 0) throw new Error(`it would not hold as a ${definition}: ${problems.slice(0, 5).map((p) => `${p.path} ${p.message}`).join("; ")}`);
  const at = (name: string) => join(level.dir, name);
  await putInUnit(root, level.dir, [...files.map((file) => ({ ...file, path: at(file.path) })), { path: at(path), content: jsonText(record), expected: before === null ? null : revisionOf(before), own: "reference-picture" }]);
}

/** The record a level has under an id, as it is on the disk; null when it has none. */
const recordAt = (level: ResearchLevel, path: string): Promise<Buffer | null> => readFile(join(level.dir, path)).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

/** An id nothing seen from the level has: the one asked, which must be free unless it is replaced, or one made from words. */
function idFor(asked: string | undefined, words: (string | number | undefined)[], taken: ReadonlyMap<string, Level>, level: ResearchLevel, replace: boolean, tool: string): string {
  if (asked !== undefined) {
    if (!isResearchId(asked)) throw new Error(`"${asked}" is not an id: lowercase letters and digits, words joined by single hyphens`);
    const at = taken.get(asked);
    if (replace && !at) throw new Error(`there is no ${asked} to replace`);
    if (at && labelOf(at) !== labelOf(level.at)) throw new Error(`the ${at.level} ${labelOf(at)} has ${asked} already${replace ? ": replace it there" : ", and it is seen from here: choose another id"}`);
    if (at && !replace) throw new Error(`${labelOf(level.at)} has ${asked} already: choose another id, or call ${tool} with replace`);
    return asked;
  }
  if (replace) throw new Error("say the id of what is replaced");
  const base = researchIdFrom(...words);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

const describeSource = ({ type, title, author, date, url }: ResearchSource): string => `«${title}»${author ? `, ${author}` : ""}${date ? ` (${date})` : ""} — ${type}${url ? `, ${url}` : ""}`;

/** The rest of a list the words leave out. */
const andMore = (count: number): string[] => (count > SAID ? [`… and ${count - SAID} more: narrow the query`] : []);

export function registerResearchTools(pi: ExtensionAPI, options: { stills?: Stills } = {}): void {
  let shared = options.stills;
  const stills = (): Stills => (shared ??= createStills({ userAgent: USER_AGENT, cacheDir: join(homedir(), ".cache", "sergio", "reference-stills") }));

  pi.registerTool({
    name: "pva_add_research_source",
    label: "Add Research Source",
    description:
      "Write down a source that informs a film or an episode: a web page's link, a document, a book, a film, an interview, a note of one's own. " +
      "Its record says what it is, who made it, when, where it is, its terms and the words of it that matter; a text then cites it as [@id, p. 33]. Nothing is fetched from its address: " +
      "read the page yourself and give the excerpt. It is not a channel's pinned material (that is pva_create_source). $0.",
    parameters: Type.Object({
      ...KEPT_AT,
      title: Type.String({ description: "Its title, as it has it; of a note, what it is about" }),
      type: Type.Optional(StringEnum([...SOURCE_TYPES], { description: "What it is. Left out: web-page with a url, document with a file, else note" })),
      author: Type.Optional(Type.String({ description: "Who wrote or made it; of an interview, who was interviewed" })),
      date: Type.Optional(Type.String({ description: "When it was made or published: 1884, 2024-05 or 2024-05-17" })),
      url: Type.Optional(Type.String({ description: "Its address on the web, http or https" })),
      file: Type.Optional(Type.String({ description: "The document itself, when the level holds it: its path there, such as sources/interview.md" })),
      excerpt: Type.Optional(Type.String({ description: "The words of it that matter, as it has them; of a note of one's own, the note" })),
      terms: Type.Optional(Type.String({ description: "Its licence or terms, as known" })),
      note: Type.Optional(Type.String({ description: "What it is for" })),
      id: Type.Optional(Type.String({ description: "The id texts cite it by, lowercase words joined by hyphens. Left out: made from the author, or the title, and the year" })),
      replace: Type.Optional(Type.Boolean({ description: "Change the source of that id: what is given takes the place of what it said, an empty text takes it away, the rest stays" })),
    }),
    async execute(_id, params) {
      const root = libraryRoot();
      const level = levelOf(root, params);
      const { sources } = researchSources(root, level.at);
      const replace = params.replace === true;
      const url = params.url?.trim();
      const same = url ? sources.find((found) => found.source.url === url && found.source.id !== params.id) : undefined;
      if (same) throw new Error(`that address is a source already: ${same.source.id}, of the ${same.at.level} ${labelOf(same.at)}. Cite it as [@${same.source.id}]`);
      const year = /^-?\d{1,4}/.exec(params.date ?? "")?.[0];
      const id = idFor(params.id, [params.author ?? params.title, year], new Map(sources.map((found) => [found.source.id, found.at])), level, replace, "pva_add_research_source");
      const path = sourceRecordPath(id);
      const before = await recordAt(level, path);
      const earlier = before && replace ? (JSON.parse(before.toString("utf-8")) as ResearchSource) : null;
      if (before && !replace) throw new Error(`${labelOf(level.at)}/${path} is there already and cannot be read as a source: mend it, or choose another id`);
      if (params.file) {
        const guard = await guardPath(level.dir, params.file, `the ${level.at.level}`);
        if (!guard.allowed) throw new Error(guard.reason ?? `${params.file} is outside the ${level.at.level}`);
        if (!existsSync(guard.resolved!) || !statSync(guard.resolved!).isFile()) throw new Error(`there is no file ${params.file} in ${labelOf(level.at)}`);
      }
      const { author, date, file, excerpt, terms, note } = params;
      const type = (params.type ?? earlier?.type ?? (url ? "web-page" : file ? "document" : "note")) as SourceType;
      const said = Object.fromEntries(Object.entries({
        ...earlier, ...given({ author, date, url, file, excerpt, terms, note }), title: params.title, type,
      }).filter(([, value]) => typeof value !== "string" || value.trim() !== ""));
      const record = {
        apiVersion: "studio.video/v1alpha1", kind: "ResearchSource", id, ...said,
        addedAt: earlier?.addedAt ?? new Date().toISOString(), addedBy: earlier?.addedBy ?? runBy().origin,
      } as unknown as ResearchSource;
      await keepRecord(root, level, "ResearchSource", path, record, before);
      return answer(`✅ ${labelOf(level.at)}/${path}: ${describeSource(record)}\nCite it as [@${id}], with where in it when known: [@${id}, p. 33]`, { at: level.at, path, source: record });
    },
  });

  pi.registerTool({
    name: "pva_research_sources",
    label: "Research Sources",
    description:
      "The sources a level sees: its own, then those of the levels above it (an episode sees its series' and its channel's, a shot its scene's and its film's). " +
      "Listed, or found by words; with `id`, one source whole. Not a channel's pinned material (pva_sources).",
    parameters: Type.Object({
      ...LEVEL_PARAMS,
      query: Type.Optional(Type.String({ description: "Words, each somewhere in the title, the author, the excerpt, the note, the address or the id. Left out: every source" })),
      type: Type.Optional(StringEnum([...SOURCE_TYPES], { description: "Only sources of this kind" })),
      id: Type.Optional(Type.String({ description: "One source, with its excerpt" })),
    }),
    async execute(_id, params) {
      const root = libraryRoot();
      const level = levelOf(root, params);
      const seen = researchSources(root, level.at);
      const sources = seen.sources.filter(({ source }) => (!params.id || source.id === params.id) && (!params.type || source.type === params.type) &&
        matches(params.query, [source.id, source.title, source.author, source.date, source.excerpt, source.note, source.url, source.terms]));
      if (params.id && sources.length === 0) throw new Error(`there is no source ${params.id} seen from ${labelOf(level.at)}`);
      const lines = sources.slice(0, SAID).flatMap(({ at, source, fileThere }) => [
        `- ${source.id}: ${describeSource(source)} [${at.level}]${source.file ? `, ${source.file}${fileThere ? "" : " ⚠️ which is not there"}` : ""}`,
        ...(params.id ? [source.terms ? `  terms: ${source.terms}` : "", source.note ? `  note: ${source.note}` : "", source.excerpt ? `  «${source.excerpt}»` : ""].filter(Boolean) : []),
      ]);
      return answer([
        sources.length === 0 ? `No source${params.query || params.type ? " matches" : ""} for ${labelOf(level.at)}.` : `${sources.length} source${sources.length === 1 ? "" : "s"} for ${labelOf(level.at)}:`,
        ...lines, ...andMore(sources.length), ...seen.problems.map((p) => `⚠️ ${labelOf(p.at)}/${p.path} ${p.message}`),
      ].join("\n"), { sources, problems: seen.problems });
    },
  });

  pi.registerTool({
    name: "pva_citations",
    label: "Citations",
    description:
      "What texts cite, in Pandoc's notation: [@id], [@id, p. 33], several as [@one, p. 3; @two]. With `path`, the citations of one text and whether each source is there. " +
      "With `id`, every text that cites that source. With neither, every text of the level that cites something, and what is cited that no source has. " +
      "Texts are .md, .qmd, .txt and .fountain; code and comments cite nothing. Reads only.",
    parameters: Type.Object({
      ...LEVEL_PARAMS,
      path: Type.Optional(Type.String({ description: "A text of the level, by its path there: artifacts/treatment.md" })),
      id: Type.Optional(Type.String({ description: "A source's id: which texts cite it, at the level that has it and under it" })),
    }),
    async execute(_id, params) {
      const root = libraryRoot();
      const level = levelOf(root, params);
      if (params.path !== undefined && params.id !== undefined) throw new Error("ask about a text (path) or about a source (id), not both");
      if (params.path !== undefined) {
        const guard = await guardPath(level.dir, params.path, `the ${level.at.level}`);
        if (!guard.allowed) throw new Error(guard.reason ?? `${params.path} is outside the ${level.at.level}`);
        if (!existsSync(guard.resolved!) || !statSync(guard.resolved!).isFile()) throw new Error(`there is no text ${params.path} in ${labelOf(level.at)}`);
      }
      const read = await citationsRead(root, level.at, given({ path: params.path, id: params.id }));
      const count = read.texts.reduce((sum, text) => sum + text.citations.length, 0);
      const lines = read.texts.flatMap((text) => text.citations.map((citation) =>
        `- ${labelOf(text.at)}/${text.path}:${citation.line} [@${citation.id}${citation.where ? `, ${citation.where}` : ""}] ${citation.there ? `«${citation.title}»` : "⚠️ no source has this id"}`));
      const said = params.id ? [`${params.id} is cited`, `No text cites ${params.id}`]
        : params.path ? [`${params.path} cites`, `${params.path} cites nothing`] : [`The texts of ${labelOf(level.at)} cite`, `No text of ${labelOf(level.at)} cites anything`];
      return answer([
        count === 0 ? said[1]! : `${said[0]} ${count} time${count === 1 ? "" : "s"}:`,
        ...lines.slice(0, SAID), ...(lines.length > SAID ? [`… and ${lines.length - SAID} more`] : []),
        ...(read.missing.length > 0 ? [`⚠️ No source has: ${read.missing.join(", ")}. Add each with pva_add_research_source, or mend the citation`] : []),
        ...(read.truncated ? [`⚠️ Not every text was read (${read.looked} were): there were too many, or one is too large`] : []),
      ].join("\n"), read);
    },
  });

  const describeStill = ({ film, caption }: Pick<Still, "film" | "caption">): string =>
    `«${film.title}»${[film.director, film.cinematographer && `ph. ${film.cinematographer}`, film.year].filter(Boolean).map((one) => `, ${one}`).join("")}${caption ? ` — ${caption}` : ""}`;

  pi.registerTool({
    name: "pva_search_reference_pictures",
    label: "Search Reference Pictures",
    description:
      "Search stills of films to look at, by words, a film's title, director, cinematographer, year or genre: each with a preview, its page and the film's credits. " +
      "They are other people's films: references only, never material. Save one with pva_save_reference_picture. Pictures that may be used are pva_search_media's. " +
      "Says which providers were asked, and of one that cannot be yet, what it waits for: then the person looks on its site and gives the file. $0.",
    parameters: Type.Object({
      words: Type.Optional(Type.String({ description: "What is seen, or its mood: night harbour, wet glass" })),
      // `film` names a unit in every tool, and a person's run fills it in: a title is `title`.
      title: Type.Optional(Type.String({ description: "The title of the film it is of" })),
      director: Type.Optional(Type.String({ description: "Who directed it" })),
      cinematographer: Type.Optional(Type.String({ description: "Who photographed it" })),
      year: Type.Optional(Type.Integer({ minimum: 1870, maximum: 2200, description: "The film's year" })),
      genre: Type.Optional(Type.String({ description: "The film's genre" })),
      providers: Type.Optional(Type.Array(Type.String(), { description: "Only these providers, by id. Left out: every one that is ready" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "The most from each provider; 12 by default" })),
    }),
    async execute(_id, params) {
      const { providers, limit, title, ...query } = params;
      const found = await stills().search({ ...query, ...given({ film: title }) }, { ...(providers ? { providers } : {}), ...(limit !== undefined ? { limit } : {}) });
      return answer([
        `${found.stills.length} still${found.stills.length === 1 ? "" : "s"}${found.asked.length > 0 ? ` from ${found.asked.map((one) => one.provider).join(", ")}` : ", and no provider was asked"}${found.stills.length > 0 ? " (references only: never material)" : ""}`,
        ...found.stills.map((still) => `- ${still.provider} ${JSON.stringify(still.id)}: ${describeStill(still)}\n  preview ${still.previewUrl ?? "none"} · page ${still.pageUrl}`),
        ...found.asked.filter((one) => one.ignored.length > 0).map((one) => `⚠️ ${one.provider} does not search by ${one.ignored.map((field) => (field === "film" ? "title" : field)).join(", ")}`),
        ...found.said.map((one) => `⚠️ ${one.provider}: ${one.message}`),
        ...found.notAsked.map((one) => `⚠️ ${one.provider} was not asked: ${one.why}`), ...found.errors.map((one) => `⚠️ ${one.provider} failed: ${one.message}`),
      ].join("\n"), { ...found, providers: stills().providers() });
    },
  });

  pi.registerTool({
    name: "pva_save_reference_picture",
    label: "Save Reference Picture",
    description:
      "Keep a picture to look at in the level's references/, with a record of where it comes from. Either a still pva_search_reference_pictures found (`provider` and `still`), " +
      "which is always reference-only; or a file (`file`), reference-only too, unless the person themselves, from the application, says it is theirs and free to use. " +
      "A frame of a film the person saved by hand is given with its film's title and credits. A reference-only picture is refused wherever it would become part of a production: footage, a cut, a timeline, a model's input. $0.",
    parameters: Type.Object({
      ...KEPT_AT,
      provider: Type.Optional(Type.String({ description: "The still's provider, as the search gave it" })),
      still: Type.Optional(Type.String({ description: "The still's id, exactly as the search gave it" })),
      file: Type.Optional(Type.String({ description: "Instead of a still: a picture, by its path in the level (one already in references/ stays where it is), or by its full path on this machine, from where it is copied" })),
      use: Type.Optional(StringEnum([...REFERENCE_USES], { description: "Of a file. reference-only: never material; what Sergio saves is always so. free: a picture of the person's own that may be used, which only the person says, from the application, and they say one of the two" })),
      title: Type.Optional(Type.String({ description: "Of a file that is a frame of a film: that film's title" })),
      director: Type.Optional(Type.String({ description: "With title: who directed it" })),
      cinematographer: Type.Optional(Type.String({ description: "With title: who photographed it" })),
      year: Type.Optional(Type.Integer({ minimum: 1870, maximum: 2200, description: "With title: the film's year" })),
      page: Type.Optional(Type.String({ description: "Of a file: the address of the page it was found on" })),
      note: Type.Optional(Type.String({ description: "What it is a reference for: the light, the framing" })),
      tags: Type.Optional(Type.Array(Type.String(), { description: "Words to find it by" })),
      terms: Type.Optional(Type.String({ description: "Of a file: whose it is, or its terms, as known" })),
      id: Type.Optional(Type.String({ description: "Its id, lowercase words joined by hyphens: also the picture's name. Left out: made from the film and its year, or the file's name" })),
      replace: Type.Optional(Type.Boolean({ description: "Change what the record of that id says, and never which picture it is of: what is given takes the place of what it said, an empty text takes it away, the rest stays. file is not needed. Only a person changes its use" })),
    }),
    async execute(_id, params) {
      const root = libraryRoot();
      const level = levelOf(root, params);
      const fromProvider = params.provider !== undefined || params.still !== undefined;
      const by = runBy().origin;
      if (by !== "human" && params.use === "free") throw new Error(PERSONS_WORD);
      if (params.replace === true) return changeRecord(root, level, params, by);
      if (fromProvider === (params.file !== undefined)) throw new Error("say what to save: a still (provider and still, as the search gave them), or a file");
      const { references } = researchReferences(root, level.at);
      const taken = new Map(references.map((found) => [found.reference.id, found.at]));
      const about = given({ note: params.note?.trim() || undefined, tags: params.tags?.length ? [...new Set(params.tags)] : undefined });

      /** The record, and the picture beside it, once it is known what it is. */
      const keep = async (id: string, picture: { bytes: number; hash: string; mime: string; width: number; height: number }, place: { path: string } & Partial<Output>, more: Pick<ReferencePicture, "use" | "useSetBy" | "from"> & { terms?: string }) => {
        const path = referenceRecordPath(id);
        if (await recordAt(level, path)) throw new Error(`${labelOf(level.at)}/${path} is there already and cannot be read as a reference: mend it, or choose another id`);
        const isNew = place.content !== undefined || place.temporary !== undefined;
        if (isNew && existsSync(join(level.dir, place.path))) throw new Error(`${labelOf(level.at)}/${place.path} is there already: choose another id`);
        const record: ReferencePicture = {
          apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id, use: more.use, useSetBy: more.useSetBy,
          file: { path: place.path, hash: picture.hash, bytes: picture.bytes, mime: picture.mime, width: picture.width, height: picture.height },
          from: more.from, ...(more.terms ? { terms: more.terms } : {}), ...about, addedAt: new Date().toISOString(), addedBy: by,
        };
        await keepRecord(root, level, "ReferencePicture", path, record, null, isNew ? [place as Output] : []);
        const shown = `${labelOf(level.at)}/${place.path}`;
        return answer(`✅ ${shown} (${picture.width}×${picture.height}): ${describeReference(record)}\n` +
          `${usedAs(record)}. Record ${path}`, { at: level.at, path, reference: record });
      };

      if (fromProvider) {
        if (params.provider === undefined || params.still === undefined) throw new Error("a still is named by its provider and its id, both as the search gave them");
        if (params.use === "free") throw new Error("a still of a provider is somebody's film: it is reference-only, whoever asks");
        const typed = (["title", "director", "cinematographer", "year", "page", "terms"] as const).filter((field) => params[field] !== undefined);
        if (typed.length > 0) throw new Error(`the provider says ${typed.join(", ")} of its still: leave ${typed.length === 1 ? "it" : "them"} out`);
        return withStaging(level.dir, async (staging) => {
          const saved = await stills().save(params.provider!, params.still!, { dir: staging, name: "still" });
          const { film, pageUrl, terms } = saved.still;
          const known = references.find((found) => found.reference.file.hash === saved.hash);
          if (known) throw new Error(`that still is kept already: ${known.reference.id}, of the ${known.at.level} ${labelOf(known.at)}`);
          const id = idFor(params.id, [film.title, film.year], taken, level, false, "pva_save_reference_picture");
          return keep(id, saved, { path: `${REFERENCES_DIR}/${id}${stillExtension(saved.mime)}`, temporary: saved.file }, {
            use: "reference-only", useSetBy: "engine", ...(terms ? { terms } : {}),
            from: { kind: "film", ...film, pageUrl, provider: saved.still.provider, itemId: saved.still.id },
          });
        });
      }

      const file = params.file!;
      if (by === "human" && params.use === undefined) throw new Error("say the file's use: reference-only (never material), or free (yours to use)");
      const use: ReferenceUse = by === "human" ? params.use! : "reference-only";
      if (!params.title && (params.director || params.cinematographer || params.year)) throw new Error("a director, a cinematographer or a year is a film's: say its title too");
      let full = file;
      if (!isAbsolute(file)) {
        const guard = await guardPath(level.dir, file, `the ${level.at.level}`);
        if (!guard.allowed) throw new Error(guard.reason ?? `${file} is outside the ${level.at.level}`);
        full = guard.resolved!;
      }
      const info = await stat(full).catch(() => null);
      if (!info?.isFile()) throw new Error(`there is no file ${file}`);
      if (info.size > MAX_PICTURE_BYTES) throw new Error(`${file} is over ${MAX_PICTURE_BYTES / 1024 / 1024} MB: a reference is a picture to look at`);
      const bytes = await readFile(full);
      const size = sizeOf(bytes);
      if (!size) throw new Error(`${file} is not a picture that can be read (PNG, JPEG, WebP, GIF, TIFF)`);
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      if (use === "free") refuseSetFree(root, level.at, hash, undefined);
      const known = references.find((found) => found.reference.file.hash === hash);
      if (known) throw new Error(`that picture is kept already: ${known.reference.id}, of the ${known.at.level} ${labelOf(known.at)}. Change its record with id and replace`);
      const originalName = basename(file);
      const id = idFor(params.id, params.title ? [params.title, params.year] : [originalName.slice(0, originalName.length - extname(originalName).length)], taken, level, false, "pva_save_reference_picture");
      // One already among the level's references stays under its own name; any other is copied there under the id.
      const inPlace = !isAbsolute(file) && dirname(join(level.dir, file)) === join(level.dir, REFERENCES_DIR);
      return keep(id, { bytes: bytes.length, hash, ...size }, inPlace ? { path: `${REFERENCES_DIR}/${originalName}` } : { path: `${REFERENCES_DIR}/${id}${stillExtension(size.mime)}`, content: bytes }, {
        use, useSetBy: by, ...(params.terms?.trim() ? { terms: params.terms.trim() } : {}),
        from: {
          ...(params.title ? { kind: "film" as const, title: params.title, ...given({ director: params.director, cinematographer: params.cinematographer, year: params.year }) } : { kind: "own-file" as const }),
          ...(params.page ? { pageUrl: params.page.trim() } : {}), originalName,
        },
      });
    },
  });

  pi.registerTool({
    name: "pva_reference_pictures",
    label: "Reference Pictures",
    description:
      "The reference pictures a level sees, its own and those of the levels above it: where each comes from, what it is a reference for, and its `use`: reference-only is never material, free may be used. " +
      "Listed, or found by words. Says too which pictures of references/ have no record. Open a picture to look at it. Not a series' golden references (vpr reference).",
    parameters: Type.Object({
      ...LEVEL_PARAMS,
      query: Type.Optional(Type.String({ description: "Words, each somewhere in the film, its credits, the note, the tags or the id. Left out: every picture" })),
      use: Type.Optional(StringEnum([...REFERENCE_USES], { description: "Only pictures of this use" })),
    }),
    async execute(_id, params) {
      const root = libraryRoot();
      const level = levelOf(root, params);
      const seen = researchReferences(root, level.at);
      const references = seen.references.filter(({ reference: { id, use, from, note, tags, terms } }) => (!params.use || use === params.use) &&
        matches(params.query, [id, from.title, from.director, from.cinematographer, from.year, from.originalName, note, terms, ...(tags ?? [])]));
      const film = projectKind(root, level.at.channel) === "film";
      return answer([
        references.length === 0 ? `No reference picture${params.query || params.use ? " matches" : ""} for ${labelOf(level.at)}.` : `${references.length} reference picture${references.length === 1 ? "" : "s"} for ${labelOf(level.at)}:`,
        ...references.slice(0, SAID).map(({ at, reference, pictureThere }) => {
          const { from, note, use } = reference;
          return `- ${reference.id} [${use}]: ${from.kind === "film" ? describeStill({ film: { ...from, title: from.title! } }) : `the person's own${from.originalName ? `, ${from.originalName}` : ""}`}${note ? ` — ${note}` : ""}\n  ${at.level} ${labelOf(at)}: ${reference.file.path}${pictureThere ? "" : " ⚠️ which is not there"}`;
        }),
        ...andMore(references.length),
        ...(seen.unrecorded.length > 0 ? [`⚠️ With no record, so where they come from is not known: ${seen.unrecorded.slice(0, 12).map((one) => `${labelOf(one.at)}/${one.path}`).join(", ")}${seen.unrecorded.length > 12 ? ` and ${seen.unrecorded.length - 12} more` : ""}. Ask the person, and record each with pva_save_reference_picture`] : []),
        ...seen.problems.map((p) => `⚠️ ${labelOf(p.at)}/${p.path} ${p.message}`),
      ].join("\n"), { references, unrecorded: seen.unrecorded, problems: seen.problems, project: film ? "film" : "channel" });
    },
  });
}

/**
 * A picture is not made free by being given again: a provider's still stays
 * what it is, whatever became of its record, and one a person kept as a
 * reference only is changed in its own record (`replacing`).
 */
function refuseSetFree(root: string, { channel, ...rest }: Level, hash: string, replacing: string | undefined): void {
  const still = stillsOfProviders(root, channel).find((one) => one.hash === hash);
  if (still) throw new Error(`that picture is a still saved from ${still.reference.from.provider} (${still.id}): it is reference-only, whoever asks and whatever its record says since`);
  for (const { at, reference } of projectReferences(root, channel)) {
    if (reference.file.hash === hash && reference.use === "reference-only" && !(reference.id === replacing && labelOf(at) === labelOf({ channel, ...rest }))) {
      throw new Error(`that picture is kept as reference-only already: ${reference.id}, of the ${at.level} ${labelOf(at)}. If it is the person's to use, they change that record, with its id and replace`);
    }
  }
}

interface RecordChange {
  id?: string; provider?: string; still?: string; file?: string; use?: ReferenceUse; title?: string; director?: string; cinematographer?: string; year?: number;
  page?: string; note?: string; tags?: string[]; terms?: string;
}

/** Change what a reference picture's record says: never which picture it is of, and its use only by a person. What is not given stays. */
async function changeRecord(root: string, level: ResearchLevel, params: RecordChange, by: "human" | "agent") {
  const { references } = researchReferences(root, level.at);
  const id = idFor(params.id, [], new Map(references.map((found) => [found.reference.id, found.at])), level, true, "pva_save_reference_picture");
  const { path, reference: old } = references.find((found) => found.reference.id === id)!;
  const another = `replace changes what the record of ${id} says, not which picture it is of: save another picture under an id of its own`;
  if (params.provider !== undefined || params.still !== undefined) throw new Error(another);
  if (params.file !== undefined) {
    const file = isAbsolute(params.file) ? params.file : (await guardPath(level.dir, params.file, `the ${level.at.level}`)).resolved;
    const bytes = file ? await readFile(file).catch(() => null) : null;
    if (!bytes) throw new Error(`there is no file ${params.file}`);
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== old.file.hash) throw new Error(another);
  }
  if (params.use !== undefined && params.use !== old.use) {
    if (by !== "human") throw new Error(PERSONS_WORD);
    if (params.use === "free") refuseSetFree(root, level.at, old.file.hash, id);
  }
  const credits = given({ title: params.title, director: params.director, cinematographer: params.cinematographer, year: params.year, pageUrl: params.page });
  if (old.from.provider !== undefined && (Object.keys(credits).length > 0 || params.terms !== undefined)) throw new Error("the provider said that still's credits, page and terms: they stay as it said them");
  /** What is given over what was there; an empty text takes it away. */
  const over = <T extends object>(before: T, change: object): T => Object.fromEntries(Object.entries({ ...before, ...change }).filter(([, value]) => value !== "" && !(Array.isArray(value) && value.length === 0))) as T;
  const from = over(old.from, credits);
  if (from.provider === undefined) from.kind = from.title ? "film" : "own-file";
  if (from.kind === "own-file" && (from.director || from.cinematographer || from.year)) throw new Error("a director, a cinematographer or a year is a film's: say its title too");
  const record: ReferencePicture = {
    ...over(old, given({ note: params.note?.trim(), terms: params.terms?.trim(), tags: params.tags && [...new Set(params.tags)] })), from,
    ...(params.use !== undefined && by === "human" && old.from.provider === undefined ? { use: params.use, useSetBy: by } : {}),
  };
  const before = await recordAt(level, path);
  if (!before) throw new Error(`${labelOf(level.at)}/${path} is gone: look again`);
  await keepRecord(root, level, "ReferencePicture", path, record, before);
  return answer(`✅ ${labelOf(level.at)}/${path}: ${describeReference(record)}. ${usedAs(record)}`, { at: level.at, path, reference: record });
}

/** What a picture's use means, for whoever reads the answer. */
const usedAs = ({ use }: ReferencePicture): string => (use === "reference-only" ? "Reference only: look at it, never use it as material" : "Free to use, as the person says");

/** Said to Sergio when it would say what only a person does. */
const PERSONS_WORD = "whether a picture may be used is a person's to say, from the application's window: what Sergio saves is always reference-only. Save it so, and tell them they can set it free";
