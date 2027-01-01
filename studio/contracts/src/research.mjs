// ---------------------------------------------------------------------------
// Research: what informs a production and does not end up in it (ADR-0095)
// ---------------------------------------------------------------------------
// Two records, each a file of its own so that each has its own history:
//
//   <level>/research/sources/<id>.json       a source: a page, a book, a note…
//   <level>/references/<id>.reference.json   a reference picture, beside it
//
// The rule is one at every level: a channel, a series, an episode, a film, a
// scene, a shot. It never meets a channel's `sources/<name>/`, which is
// material that episodes pin (ADR-0035) and has nothing to do with these.
//
// A level sees its own records and those of the levels above it; of two with
// one id, the nearest. A text cites a source in Pandoc's notation,
// `[@id, p. 33]`: what is after the id is where in the source.
//
// A reference picture whose `use` is `reference-only` never becomes material.
// Whatever would make it so asks `referenceLook`, once for the whole of what
// it does: a file is such a picture when a record beside it names it, or when
// its bytes are those of one recorded anywhere in the project.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { closeSync, existsSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import * as fs from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/research.schema.json" with { type: "json" };
import { REFERENCES_DIR, REFERENCE_SUFFIX, REVISIONS_DIR } from "./engine-records.mjs";
import { readHeldSync, readHeldTextSync } from "./held-files.mjs";
import { openRegularFileSync, whyNotRead } from "./regular-file.mjs";
import { whereUnitIs } from "./unit-outputs.mjs";
import { CONTAINERS, SELF, episodesContainerPath, projectKind, seriesContainerPath, workspacePath } from "./layout.mjs";

export const RESEARCH_SOURCES_DIR = "research/sources";
export { REFERENCES_DIR, REFERENCE_SUFFIX };
export const SOURCE_TYPES = Object.freeze([...schema.$defs.SourceType.enum]);
export const REFERENCE_USES = Object.freeze([...schema.$defs.ReferenceUse.enum]);

const ID = new RegExp(schema.$defs.Id.pattern);
const PICTURE = /\.(png|jpe?g|webp|gif|tiff?|bmp|avif)$/i;

const ajv = new Ajv2020({ allErrors: true, strict: false, ownProperties: true });
addFormats(ajv);
ajv.addSchema(schema);

/** Problems of a document held to one definition of research.schema.json; none when it is one. */
export function validateResearch(name, doc) {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${name}`);
  if (!validate) throw new Error(`research.schema.json has no ${name}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => ({ code: "schema", path: `$${e.instancePath.replace(/\//g, ".")}`, message: e.message }));
}

export const isResearchId = (id) => typeof id === "string" && id.length <= schema.$defs.Id.maxLength && ID.test(id);

/** An id made from words: a title, a film and its year. */
export function researchIdFrom(...words) {
  const id = words.filter((word) => word !== undefined && word !== null).join(" ").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return id || "source";
}

export const sourceRecordPath = (id) => `${RESEARCH_SOURCES_DIR}/${id}.json`;
export const referenceRecordPath = (id) => `${REFERENCES_DIR}/${id}${REFERENCE_SUFFIX}`;

// ── Levels ──────────────────────────────────────────────────────────────────

/** A level by its names, `_` read as the level itself: what a record's `at` says, with the folder. */
export function researchLevel(root, { channel, series, episode }) {
  const film = projectKind(root, channel) === "film";
  const inner = series === undefined || series === SELF ? undefined : series;
  const last = episode === undefined || episode === SELF ? undefined : episode;
  if (last !== undefined && inner === undefined) throw new RangeError(film ? "a shot is inside a scene: name the scene" : "an episode is in a series: name the series");
  const names = { channel, ...(inner !== undefined ? { series: inner } : {}), ...(last !== undefined ? { episode: last } : {}) };
  const depth = Object.keys(names).length - 1;
  return { at: { level: (film ? ["film", "scene", "shot"] : ["channel", "series", "episode"])[depth], ...names }, dir: workspacePath(root, names) };
}

/** The levels whose records a level sees, the nearest first: itself, then those above it. */
export function levelsSeen(root, ref) {
  const own = researchLevel(root, ref);
  const { channel, series, episode } = own.at;
  return [own, ...(episode !== undefined ? [researchLevel(root, { channel, series })] : []), ...(series !== undefined ? [researchLevel(root, { channel })] : [])];
}

const foldersIn = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.startsWith("_")).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
};

/** A level and every one under it: what may cite its sources, and what a project is. */
export function levelsUnder(root, ref) {
  const own = researchLevel(root, ref);
  const { channel, series, episode } = own.at;
  if (episode !== undefined) return [own];
  const inSeries = (name) => foldersIn(episodesContainerPath(root, channel, name)).map((unit) => researchLevel(root, { channel, series: name, episode: unit }));
  if (series !== undefined) return [own, ...inSeries(series)];
  return [own, ...foldersIn(seriesContainerPath(root, channel)).flatMap((name) => [researchLevel(root, { channel, series: name }), ...inSeries(name)])];
}

// ── Records ─────────────────────────────────────────────────────────────────

const revisionOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The records of one folder of a level: those that hold, and what is wrong with the others. */
function recordsIn(level, folder, suffix, definition) {
  const dir = join(level.dir, ...folder.split("/"));
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(suffix) && !name.startsWith(".")).sort();
  } catch {
    return { found: [], problems: [] };
  }
  const found = [];
  const problems = [];
  for (const name of names) {
    const path = `${folder}/${name}`;
    const wrong = (message) => problems.push({ at: level.at, path, message });
    let text;
    let record;
    try {
      text = readHeldTextSync("record", join(dir, name));
      record = JSON.parse(text);
    } catch (error) {
      wrong(`cannot be read: ${error instanceof SyntaxError ? "it is not JSON" : whyNotRead(error)}`);
      continue;
    }
    const shape = validateResearch(definition, record);
    if (shape.length > 0) wrong(`is not a ${definition}: ${shape.slice(0, 4).map((p) => `${p.path} ${p.message}`).join("; ")}`);
    else if (`${record.id}${suffix}` !== name) wrong(`says its id is ${record.id}: the file is named by the id`);
    else found.push({ at: level.at, path, revision: revisionOf(text), record });
  }
  return { found, problems };
}

/** The records a level sees of one kind, the nearest of each id. */
function seen(root, ref, folder, suffix, definition) {
  const nearest = new Map();
  const problems = [];
  for (const level of levelsSeen(root, ref)) {
    const own = recordsIn(level, folder, suffix, definition);
    problems.push(...own.problems);
    for (const one of own.found) {
      const nearer = nearest.get(one.record.id);
      if (nearer) problems.push({ at: one.at, path: one.path, message: `is not seen from here: a nearer one, of the ${nearer.at.level}, has the id ${one.record.id}` });
      else nearest.set(one.record.id, { ...one, dir: level.dir });
    }
  }
  return { found: [...nearest.values()], problems };
}

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The sources a level sees: ResearchSources. */
export function researchSources(root, ref) {
  const { found, problems } = seen(root, ref, RESEARCH_SOURCES_DIR, ".json", "ResearchSource");
  return {
    sources: found.map(({ at, path, revision, record, dir }) => ({ at, path, revision, source: record, ...(record.file ? { fileThere: isFile(join(dir, record.file)) } : {}) })),
    problems,
  };
}

const stemOf = (name) => name.slice(0, name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length);

/** The pictures of a level's `references/` that a record names; and, by its own name, each record that cannot be read: its picture has one all the same. */
function picturesNamed(level) {
  const { found, problems } = recordsIn(level, REFERENCES_DIR, REFERENCE_SUFFIX, "ReferencePicture");
  const here = found.filter(({ record }) => dirname(record.file.path) === REFERENCES_DIR);
  return {
    named: new Map(here.map(({ record }) => [basename(record.file.path), record])),
    broken: new Set(problems.map(({ path }) => basename(path).slice(0, -REFERENCE_SUFFIX.length))),
  };
}

/** The reference pictures a level sees: ResearchReferences. */
export function researchReferences(root, ref) {
  const { found, problems } = seen(root, ref, REFERENCES_DIR, REFERENCE_SUFFIX, "ReferencePicture");
  const unrecorded = levelsSeen(root, ref).flatMap(({ at, dir }) => {
    let entries;
    try {
      entries = readdirSync(join(dir, REFERENCES_DIR)).sort();
    } catch {
      return [];
    }
    const { named, broken } = picturesNamed({ at, dir });
    return entries.filter((name) => PICTURE.test(name) && !name.startsWith(".") && !named.has(name) && !broken.has(stemOf(name)))
      .map((name) => ({ at, path: `${REFERENCES_DIR}/${name}` }));
  });
  return {
    references: found.map(({ at, path, revision, record, dir }) => ({ at, path, revision, reference: record, pictureThere: isFile(join(dir, record.file.path)) })),
    unrecorded, problems,
  };
}

/** Every reference picture recorded in a project, at whatever level: ReferenceFound without what is asked of the disk. */
export function projectReferences(root, project) {
  return levelsUnder(root, { channel: project }).flatMap((level) => recordsIn(level, REFERENCES_DIR, REFERENCE_SUFFIX, "ReferencePicture").found)
    .map(({ at, path, revision, record }) => ({ at, path, revision, reference: record }));
}

/**
 * The reference picture a level sees under an id, the nearest: with its file,
 * and the folder of the level that has it, to read the file by. Throws a
 * RangeError when there is none, when its record cannot be read (one farther
 * is never taken for it), or when its picture is not there.
 */
export function referenceById(root, ref, id) {
  const from = researchLevel(root, ref).at;
  const here = Object.values(from).slice(1).join("/");
  for (const level of levelsSeen(root, ref)) {
    const { found, problems } = recordsIn(level, REFERENCES_DIR, REFERENCE_SUFFIX, "ReferencePicture");
    const one = found.find(({ record }) => record.id === id);
    if (one) {
      const file = join(level.dir, one.record.file.path);
      if (!isFile(file)) throw new RangeError(`the picture of the reference ${id}, ${one.record.file.path} of the ${level.at.level}, is not there`);
      return { at: level.at, dir: level.dir, file, reference: one.record };
    }
    const broken = problems.find(({ path }) => path === referenceRecordPath(id));
    if (broken) throw new RangeError(`the record of the reference ${id}, of the ${level.at.level}, ${broken.message}`);
  }
  throw new RangeError(`there is no reference picture ${id} seen from ${here}: pva_reference_pictures lists them`);
}

// ── Citations ───────────────────────────────────────────────────────────────

/** Texts that can cite: Markdown, plain text and screenplays, where a citation in a note (`[[@id]]`) is not printed. */
const TEXT = /\.(md|markdown|qmd|txt|fountain)$/i;
/** Never read for citations: what runs leave, what is made, and the engine's own. */
const NOT_TEXTS = new Set(["node_modules", "journal", "attempts", "output", "assets", "footage", "research"]);
export const CITING_LIMITS = Object.freeze({ texts: 5000, bytes: 2 * 1024 * 1024 });

const blank = (text) => text.replace(/[^\n]/g, " ");

/** A text with what holds no citation blanked, each character in its place: its front matter, code, comments. */
function prose(text) {
  let out = text.replace(/^\uFEFF/, " ").replace(/^---\r?\n[\s\S]*?\n(?:---|\.\.\.)(?=\r?\n|$)/, blank);
  let fence = null;
  out = out.split("\n").map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && mark[2].trim() === "") fence = null;
      return blank(line);
    }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
      return blank(line);
    }
    return line;
  }).join("\n");
  // The end of each is looked for once: a text of openings with no end costs no more than its length.
  const strip = (from, open, closeOf) => {
    let result = "";
    let at = 0;
    for (const start of from.matchAll(open)) {
      if (start.index < at) continue;
      const end = closeOf(from, start.index + start[0].length, start[0]);
      if (end < 0) continue;
      result += from.slice(at, start.index) + blank(from.slice(start.index, end));
      at = end;
    }
    return result + from.slice(at);
  };
  let closes = true;
  out = strip(out, /<!--/g, (all, after) => {
    const end = closes ? all.indexOf("-->", after) : -1;
    closes = end >= 0;
    return closes ? end + 3 : -1;
  });
  const noEnd = new Set();
  return strip(out, /`+/g, (all, after, ticks) => {
    if (noEnd.has(ticks.length)) return -1;
    const run = /`+/g;
    run.lastIndex = after;
    for (let next = run.exec(all); next; next = run.exec(all)) if (next[0].length === ticks.length) return next.index + ticks.length;
    noEnd.add(ticks.length);
    return -1;
  });
}

/** Pandoc's citation key: a letter, a digit or `_`, with single marks inside it; or anything in braces. */
const KEY = "@(?:\\{([^{}\\s]+)\\}|([\\p{L}\\p{N}_]+(?:[:.#$%&\\-+?<>~/][\\p{L}\\p{N}_]+)*))";
const CITED = new RegExp(`(?<![\\p{L}\\p{N}_@\\\\/.])-?${KEY}`, "gu");
const GROUP = /(?<!\\)\[([^[\]]*)\](?!\()/g;

const whereOf = (rest) => {
  const said = rest.replace(/^\s*,?\s*/, "").replace(/\s+/g, " ").trim();
  // Braces force what is in them to be the place (Pandoc's way to say one it would not see).
  return said.startsWith("{") && said.endsWith("}") ? said.slice(1, -1).trim() : said;
};

/**
 * What a text cites, in the order it does: `{ id, where?, line }`. In
 * brackets, `[@id, p. 33; @other]`, each is a citation, whether or not there
 * is such a source. Bare in a sentence, `@id [p. 33]`, only one that `known`
 * says is a source's: a screenplay's `@NAME` and an account's `@name` are not.
 */
export function readCitations(text, known = () => false) {
  const read = prose(text);
  const starts = [0];
  for (let at = read.indexOf("\n"); at >= 0; at = read.indexOf("\n", at + 1)) starts.push(at + 1);
  const lineOf = (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  const found = [];
  const bracketed = [];
  for (const group of read.matchAll(GROUP)) {
    if (!group[1].includes("@") || /\n[ \t]*\r?\n/.test(group[1])) continue;
    let offset = group.index + 1;
    let any = false;
    for (const part of group[1].split(";")) {
      const inPart = [...part.matchAll(CITED)];
      inPart.forEach((cited, i) => {
        const where = whereOf(part.slice(cited.index + cited[0].length, inPart[i + 1]?.index));
        found.push({ offset: offset + cited.index, id: cited[1] ?? cited[2], ...(where ? { where } : {}) });
        any = true;
      });
      offset += part.length + 1;
    }
    if (any) bracketed.push([group.index, group.index + group[0].length]);
  }
  let next = 0;
  for (const cited of read.matchAll(CITED)) {
    while (next < bracketed.length && bracketed[next][1] <= cited.index) next += 1;
    if (next < bracketed.length && bracketed[next][0] <= cited.index) continue;
    const id = cited[1] ?? cited[2];
    if (!known(id)) continue;
    const after = /^[ \t]?\[([^[\]@]*)\](?!\()/.exec(read.slice(cited.index + cited[0].length, cited.index + cited[0].length + 400));
    const where = after ? whereOf(after[1]) : "";
    found.push({ offset: cited.index, id, ...(where ? { where } : {}) });
  }
  return found.sort((a, b) => a.offset - b.offset).map(({ offset, ...citation }) => ({ ...citation, line: lineOf(offset) }));
}

/** The texts of a level, by their path in it; not those of the levels under it. */
async function textsOf(level, room) {
  const under = new Set(Object.values(CONTAINERS).flat());
  const texts = [];
  const walk = async (dir, top) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (texts.length > room) return;
      if (entry.name.startsWith(".") || (entry.isDirectory() && (NOT_TEXTS.has(entry.name) || (top && under.has(entry.name))))) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) await walk(file, false);
      else if (entry.isFile() && TEXT.test(entry.name)) texts.push(relative(level.dir, file).split(sep).join("/"));
    }
  };
  await walk(level.dir, true);
  return texts;
}

/** A level's sources by their id. */
const sourcesById = (root, ref) => new Map(researchSources(root, ref).sources.map((found) => [found.source.id, found]));

/**
 * What texts cite: CitationsRead. With `path`, one text of the level; with
 * `id`, every text that cites the source the level sees under that id, at the
 * level that has it and under it; with neither, every text of the level.
 * A text cites the source its own level sees: of two with one id, the nearest.
 */
export async function citationsRead(root, ref, { path, id } = {}) {
  const own = researchLevel(root, ref);
  const answer = { texts: [], missing: new Set(), looked: 0, truncated: false };
  const read = async (level, at, sources, keep) => {
    const file = join(level.dir, ...at.split("/"));
    const { size } = await fs.stat(file);
    if (size > CITING_LIMITS.bytes) return false;
    answer.looked += 1;
    const citations = readCitations(await fs.readFile(file, "utf-8"), (cited) => sources.has(cited)).filter(keep).map((citation) => {
      const source = sources.get(citation.id);
      return { ...citation, there: source !== undefined, ...(source ? { title: source.source.title } : {}) };
    });
    for (const citation of citations) if (!citation.there) answer.missing.add(citation.id);
    if (citations.length > 0 || path !== undefined) answer.texts.push({ at: level.at, path: at, citations });
    return true;
  };
  let source;
  if (path !== undefined) {
    if (!TEXT.test(path)) throw new RangeError(`${path} is not a text that cites: Markdown (.md, .qmd), .txt or .fountain`);
    if (!(await read(own, path, sourcesById(root, ref), () => true))) throw new RangeError(`${path} is over ${CITING_LIMITS.bytes / 1024 / 1024} MB: it is not read for citations`);
  } else {
    let levels = [own];
    if (id !== undefined) {
      source = sourcesById(root, ref).get(id);
      if (!source) throw new RangeError(`there is no source ${id} seen from here`);
      levels = levelsUnder(root, source.at);
    }
    for (const level of levels) {
      const sources = sourcesById(root, level.at);
      const asked = sources.get(id);
      // A nearer source took the id: what this level cites by it is that one.
      if (source && (asked?.path !== source.path || JSON.stringify(asked.at) !== JSON.stringify(source.at))) continue;
      const texts = await textsOf(level, CITING_LIMITS.texts - answer.looked);
      for (const at of texts) {
        if (answer.looked >= CITING_LIMITS.texts || !(await read(level, at, sources, (citation) => id === undefined || citation.id === id).catch(() => false))) answer.truncated = true;
      }
    }
  }
  return { ...(source ? { source } : {}), texts: answer.texts, missing: [...answer.missing], looked: answer.looked, truncated: answer.truncated };
}

// ── What is never material ──────────────────────────────────────────────────

/** What a record says a picture is, in a few words. */
export function describeReference(record) {
  const { from } = record;
  if (from.kind === "own-file") return "a picture of the person's own";
  const by = [from.director, from.year].filter(Boolean).join(", ");
  return `a frame of «${from.title}»${by ? ` (${by})` : ""}`;
}

/** The record a text is, by the schema alone, whatever its file is called; or why it is none. */
function pictureRecord(text) {
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return { why: "cannot be read: it is not JSON" };
  }
  const shape = validateResearch("ReferencePicture", record);
  return shape.length > 0 ? { why: `is not a ReferencePicture: ${shape.slice(0, 2).map((p) => `${p.path} ${p.message}`).join("; ")}` } : { record };
}

/** Every picture record of a level, each read or said broken: what a refusal goes by, stricter than the reads, which also want a record named by its id. */
function pictureRecords(level) {
  const dir = join(level.dir, REFERENCES_DIR);
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(REFERENCE_SUFFIX) && !name.startsWith(".")).sort();
  } catch (error) {
    return error.code === "ENOENT" || error.code === "ENOTDIR" ? [] : [{ at: level.at, path: `${REFERENCES_DIR}/`, why: `cannot be read: ${error.code}` }];
  }
  return names.map((name) => {
    const path = `${REFERENCES_DIR}/${name}`;
    let text;
    try {
      text = readHeldTextSync("record", join(dir, name));
    } catch (error) {
      return { at: level.at, path, why: `cannot be read: ${whyNotRead(error)}` };
    }
    return { at: level.at, path, ...pictureRecord(text) };
  });
}

/** The records a level's picture records were before, by what its store of earlier contents keeps of them, those of a record deleted since included. */
function earlierRecords(level) {
  const store = join(level.dir, REVISIONS_DIR, REFERENCES_DIR);
  const list = (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  return list(store).filter((name) => name.toLowerCase().endsWith(REFERENCE_SUFFIX)).flatMap((name) => list(join(store, name)).filter((id) => !id.endsWith(".meta.json")).flatMap((id) => {
    try {
      const { record } = pictureRecord(readHeldTextSync("record", join(store, name, id)));
      return record ? [{ at: level.at, record }] : [];
    } catch {
      return [];
    }
  }));
}

/**
 * The stills a provider of references ever gave a project, by their bytes:
 * from its records as they are, and as they were. A still stays what it is
 * whatever its record says later, replaced or gone.
 */
export function stillsOfProviders(root, project) {
  const found = new Map();
  for (const level of levelsUnder(root, { channel: project })) {
    for (const { at, record } of [...pictureRecords(level), ...earlierRecords(level)]) {
      if (record?.from.provider !== undefined && !found.has(record.file.hash)) found.set(record.file.hash, { at, id: record.id, hash: record.file.hash, bytes: record.file.bytes, reference: record });
    }
  }
  return [...found.values()];
}

const MAGIC = [["89504e47", 0], ["ffd8ff", 0], ["47494638", 0], ["424d", 0], ["49492a00", 0], ["4d4d002a", 0], ["57454250", 8], ["6674797061766966", 4], ["6674797068656963", 4], ["667479706d696631", 4]];

/** Whether a file is a picture: by its name, or by how it begins, whatever it is called. */
function isPicture(file) {
  if (PICTURE.test(file)) return true;
  const head = Buffer.alloc(16);
  let fd;
  try {
    fd = openRegularFileSync(file);
    readSync(fd, head, 0, head.length, 0);
  } catch {
    return true; // nothing can be said of it
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const hex = head.toString("hex");
  return MAGIC.some(([mark, at]) => hex.startsWith(mark, at * 2));
}

const labelOfLevel = ({ level: _level, ...names }) => Object.values(names).join("/");

/**
 * Look for reference-only pictures among the files one piece of work would
 * use. Made once for the whole of it: the project's records are read at the
 * first file asked about, and never again. `project` is the channel or film.
 *
 * A file is one when any record beside it says so, whatever another says;
 * when its bytes are those of one recorded anywhere in the project; or when
 * they are a provider's still, whatever its record says now. While any record
 * of the project cannot be read, no picture passes but one a person's record
 * says is free: nothing says it is not the one that record is of.
 */
export function referenceLook(root, project) {
  /** Of the project: its reference-only pictures by size, so that a file is read only when one has its size; the free ones; the broken records; and each level by its folder. */
  let known = null;
  const folders = new Map();
  const files = new Map();
  const load = () => {
    known = { kept: new Map(), free: new Set(), broken: [], levels: new Map() };
    if (project === undefined) return known;
    const keep = (at, record) => known.kept.set(record.file.bytes, [...(known.kept.get(record.file.bytes) ?? []), { at, record }]);
    for (const level of levelsUnder(root, { channel: project })) {
      const records = pictureRecords(level);
      if (records.length > 0) known.levels.set(realpathSync(join(level.dir, REFERENCES_DIR)), level.at);
      for (const one of records) {
        if (!one.record) known.broken.push(one);
        else if (one.record.use === "reference-only") keep(one.at, one.record);
        else known.free.add(one.record.file.hash);
      }
      for (const { at, record } of earlierRecords(level)) if (record.from.provider !== undefined) keep(at, record);
    }
    return known;
  };
  /** The records of a folder of references, wherever it is: a picture edited since, or of another project, is named there still. */
  const besideOf = (dir) => {
    if (!folders.has(dir)) folders.set(dir, basename(dir) === REFERENCES_DIR ? pictureRecords({ at: null, dir: dirname(dir) }) : []);
    return folders.get(dir);
  };
  const look = (file) => {
    let real;
    let size;
    try {
      real = realpathSync(file);
      const stat = statSync(real);
      if (!stat.isFile()) return null;
      size = stat.size;
    } catch {
      return null; // not there: whoever asked says so
    }
    const { kept, free, broken, levels } = known ?? load();
    const beside = besideOf(dirname(real));
    const naming = beside.filter(({ record }) => record?.file.path === `${REFERENCES_DIR}/${basename(real)}`).map(({ record }) => record);
    const strict = naming.find((record) => record.use === "reference-only");
    if (strict) return { what: describeReference(strict), id: strict.id, at: levels.get(dirname(real)) };
    let hash;
    const hashOf = () => (hash ??= `sha256:${createHash("sha256").update(readHeldSync("media", real)).digest("hex")}`);
    const same = kept.get(size)?.find(({ record }) => record.file.hash === hashOf());
    if (same) return { what: describeReference(same.record), id: same.record.id, at: same.at };
    const wrong = [...beside.filter((one) => one.why && !levels.has(dirname(real))), ...broken][0];
    if (!wrong || naming.length > 0 || !isPicture(real) || free.has(hashOf())) return null;
    return { unclear: `the record ${wrong.at ? `${labelOfLevel(wrong.at)}/` : ""}${wrong.path} ${wrong.why}, so nothing says whether this picture is one kept as a reference only. Mend that record first` };
  };
  const found = (file) => {
    if (!files.has(file)) files.set(file, look(file));
    return files.get(file);
  };
  return {
    /** Whether the project keeps any: a reference-only picture, one a provider gave, or a record that cannot be read. */
    keeps() {
      const { kept, broken } = known ?? load();
      return kept.size > 0 || broken.length > 0;
    },
    /** Which reference-only picture of the project a file is, and the level that has it, for a record of what it guided; null when it is none, or that cannot be said. */
    reference(file) {
      const one = found(file);
      return one?.at ? { id: one.id, use: "reference-only", at: one.at } : null;
    },
    /** Why a file is not to be used, in a sentence that names it `named`; null when nothing says so. */
    refusal(file, named = basename(file)) {
      const one = found(file);
      if (one === null) return null;
      return one.unclear ? `${named} cannot be used: ${one.unclear}` : `${named} is kept as a reference only: it is ${one.what}. It is there to be looked at, and never becomes part of a production`;
    },
  };
}

/** The project a folder of work is in, and its library: null when it is in none. For whoever is handed a folder alone. */
export function projectOf(dir) {
  const { root, unit } = whereUnitIs(dir);
  if (unit) return { root, project: unit.channel };
  const [project] = relative(root, dir).split(sep);
  return project && project !== ".." && existsSync(join(root, project)) ? { root, project } : null;
}
