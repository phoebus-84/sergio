// ---------------------------------------------------------------------------
// An episode's own record: what it is called and what it is about (ADR-0098)
// ---------------------------------------------------------------------------
// Three files hold it, each for a reader of its own: episode.json, whose title
// the listing shows; .workspace/metadata.json, whose title and description a
// style's brief is filled with; and episode.yaml, the episode's identity on
// disk. Nothing changed them together, so an episode renamed by hand in one
// kept its old name in the others.
//
// Here they are one record: read whole, a file missing or unreadable said and
// never an error; changed part by part, every file in step, on the state the
// change was made on. The state is one digest over the bytes of the three, and
// it is compared in the same step as the write, with nothing of this process
// between: as a film's manifest (@studio/film changeManifest), it guards from
// this process alone, not from another that writes the same files.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMap, parseDocument } from "yaml";
import { WORKSPACE_DIR, episodePath } from "@studio/contracts/src/layout.mjs";
import { realPlaceWithin } from "@studio/contracts/src/path-guard.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { reportWrite } from "@studio/contracts/src/write-ledger.mjs";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import { episodeYaml } from "./new-episode.js";

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

const FILES = ["episode.json", "episode.yaml", ".workspace/metadata.json"] as const;
type RecordFile = (typeof FILES)[number];
type Mapping = Record<string, unknown>;

/** What is wrong with a file of the record: contracts' EpisodeManifestProblem. */
export interface EpisodeManifestProblem {
  file: RecordFile;
  code: "missing" | "unreadable" | "differs";
  message: string;
}

/** An episode's record, whole: contracts' EpisodeManifestAnswer (series-answers.schema.json), to which the gateway holds it. */
export interface EpisodeManifestAnswer {
  unit: EpisodeRef;
  level: "episode";
  title: string | null;
  description: string | null;
  manifest: Mapping | null;
  identity: Mapping | null;
  problems: EpisodeManifestProblem[];
  hash: string | null;
}

export class EpisodeManifestError extends Error {
  constructor(message: string, readonly code: "bad-manifest" | "revision-conflict", readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "EpisodeManifestError";
  }
}

/** What to change: what is not named stays. */
export interface EpisodeManifestSet {
  title?: string;
  description?: string;
}

interface Read {
  bytes: Buffer | null;
  /** What it holds; null when it is not there or is no mapping that parses. */
  value: Mapping | null;
  /** Why it holds nothing, when it is there. */
  why?: string;
}
type Files = Record<RecordFile, Read>;

const placeOf = (dir: string, file: RecordFile): string => join(dir, ...file.split("/"));

function mapping(value: unknown): Mapping | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Mapping) : null;
}

function read(file: string, name: RecordFile): Read {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? { bytes: null, value: null } : { bytes: null, value: null, why: `it could not be read (${code ?? "error"})` };
  }
  const text = bytes.toString("utf-8");
  try {
    let value: Mapping | null;
    if (name === "episode.yaml") {
      const document = parseDocument(text);
      if (document.errors.length > 0) return { bytes, value: null, why: `it does not parse: ${document.errors[0]!.message.split("\n")[0]}` };
      value = mapping(document.toJS());
    } else value = mapping(JSON.parse(text));
    return value ? { bytes, value } : { bytes, value: null, why: "it holds no fields" };
  } catch (error) {
    return { bytes, value: null, why: `it does not parse: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

/** The three files, read at once. */
const readFiles = (dir: string): Files => Object.fromEntries(FILES.map((name) => [name, read(placeOf(dir, name), name)])) as Files;

/** One digest of what the three hold, each there or not; null when none is. */
function stateOf(files: Files): string | null {
  if (FILES.every((name) => files[name].bytes === null)) return null;
  const digest = createHash("sha256");
  for (const name of FILES) {
    const { bytes } = files[name];
    digest.update(bytes === null ? "none\n" : `${bytes.length}\n`);
    if (bytes) digest.update(bytes);
  }
  return digest.digest("hex");
}

const said = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function answerOf(ref: EpisodeRef, files: Files): EpisodeManifestAnswer {
  const manifest = files["episode.json"].value;
  const identity = files["episode.yaml"].value;
  const metadata = files[".workspace/metadata.json"].value;
  const title = unitTitle(manifest);
  const description = said(manifest?.description);
  const problems: EpisodeManifestProblem[] = [];
  for (const file of FILES) {
    const { value, why } = files[file];
    if (why !== undefined) problems.push({ file, code: "unreadable", message: `${file}: ${why}` });
    else if (!value) problems.push({ file, code: "missing", message: `there is no ${file}` });
  }
  const differs = (file: RecordFile, what: string) =>
    problems.push({ file, code: "differs", message: `${file} has another ${what} than episode.json` });
  if (manifest) {
    if (identity && unitTitle(identity) !== title) differs("episode.yaml", "title");
    if (metadata && unitTitle(metadata) !== title) differs(".workspace/metadata.json", "title");
    if (metadata && said(metadata.description) !== description) differs(".workspace/metadata.json", "description");
  }
  return { unit: { ...ref }, level: "episode", title, description, manifest, identity, problems, hash: stateOf(files) };
}

/**
 * Refuse a file of the record whose real place is outside the episode: neither
 * what it holds is served, nor is it written through. The episode itself may be
 * a link its owner made, to another disk (ADR-0097).
 */
async function refuseOutside(dir: string): Promise<void> {
  for (const file of FILES) {
    if (!(await realPlaceWithin(dir, placeOf(dir, file))).inside) {
      throw new EpisodeManifestError(`${file} leads out of the episode: it is neither read nor written`, "bad-manifest", { file });
    }
  }
}

const folderOf = (root: string, ref: EpisodeRef) => episodePath(root, ref.channel, ref.series, ref.episode);

/** An episode's record as its files hold it, with what is wrong with them. The episode's folder is there. */
export async function readEpisodeManifest(root: string, ref: EpisodeRef): Promise<EpisodeManifestAnswer> {
  const dir = folderOf(root, ref);
  await refuseOutside(dir);
  return answerOf(ref, readFiles(dir));
}

const text = (value: Mapping): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * episode.yaml with its title set, its comments and its other fields kept; or
 * null when it cannot be. A bare title, as an earlier version wrote it, may be
 * what keeps the file from being read (a colon, an alias of nothing: `*all`):
 * its line is written again, quoted.
 */
function yamlTitled(source: string, title: string): string | null {
  const document = parseDocument(source);
  if (document.errors.length === 0 && isMap(document.contents)) {
    try {
      document.set("title", title);
      return document.toString();
    } catch { /* what the title was is named elsewhere in the file: see below */ }
  }
  const mended = source.replace(/^title:.*$/m, () => `title: ${JSON.stringify(title)}`);
  const again = parseDocument(mended);
  if (again.errors.length > 0) return null;
  try {
    return mapping(again.toJS())?.title === title ? mended : null;
  } catch {
    return null;
  }
}

/**
 * What each file is to hold. Only what was asked is written: a file that is
 * not there is made when it has some of that to say, and says no more; one
 * that is as it should be, or that cannot be brought in step, is not among them.
 */
function nextFiles(ref: EpisodeRef, files: Files, set: EpisodeManifestSet): Map<RecordFile, string> {
  const now = new Date().toISOString();
  const next = new Map<RecordFile, string>();
  const differs = (value: Mapping) => Object.entries(set).some(([key, each]) => value[key] !== each);

  const manifest = files["episode.json"].value;
  if (!manifest) next.set("episode.json", text({ version: 1, channel: ref.channel, series: ref.series, slug: ref.episode, ...set }));
  else if (differs(manifest)) next.set("episode.json", text({ ...manifest, ...set }));

  const metadata = files[".workspace/metadata.json"];
  if (metadata.value) {
    if (differs(metadata.value)) next.set(".workspace/metadata.json", text({ ...metadata.value, ...set, updatedAt: now }));
  } else if (metadata.why === undefined) next.set(".workspace/metadata.json", text({ ...set, createdAt: now, updatedAt: now }));

  const identity = files["episode.yaml"];
  if (set.title !== undefined && identity.value?.title !== set.title) {
    if (identity.bytes) {
      const titled = yamlTitled(identity.bytes.toString("utf-8"), set.title);
      if (titled !== null) next.set("episode.yaml", titled);
    } else if (identity.why === undefined) next.set("episode.yaml", episodeYaml({ slug: ref.episode, title: set.title }, now));
  }
  return next;
}

/** Write every file, or none: each beside its place first, then all renamed, and those renamed put back when one cannot be. */
function writeAll(dir: string, files: Files, next: Map<RecordFile, string>): void {
  const made = [...next].map(([name, content]) => ({ name, content, target: placeOf(dir, name), temporary: temporaryFor(placeOf(dir, name)) }));
  try {
    for (const { target, temporary, content } of made) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(temporary, content, { encoding: "utf-8", flag: "wx" });
    }
    reportWrite(made.map(({ target }) => target), () => {
      const done: typeof made = [];
      try {
        for (const each of made) {
          renameSync(each.temporary, each.target);
          done.push(each);
        }
      } catch (error) {
        for (const { name, target } of done) {
          const { bytes } = files[name];
          if (bytes) writeFileSync(target, bytes);
          else rmSync(target, { force: true });
        }
        throw error;
      }
    });
  } finally {
    for (const { temporary } of made) rmSync(temporary, { force: true });
  }
}

/**
 * Change what an episode is called or what it is about, in every file that
 * says so. With `expectedHash`, only when the record is in that state still,
 * else `revision-conflict` and nothing written. A file of it that is missing
 * is made when it has some of what was asked to say; an episode.json that does not parse is left as it is and refused
 * (`bad-manifest`), and an episode.yaml or a metadata.json that does not is
 * left and said in the answer's problems. `keys`: what changed of the
 * record; `written`: whether a file was, if only to bring it in step.
 */
export async function changeEpisodeManifest(
  root: string, ref: EpisodeRef, set: EpisodeManifestSet, options: { expectedHash?: string | null | undefined } = {},
): Promise<{ answer: EpisodeManifestAnswer; keys: string[]; written: boolean }> {
  const dir = folderOf(root, ref);
  await refuseOutside(dir);
  // From here to the end nothing else of this process runs: the state compared is the one written over.
  const files = readFiles(dir);
  const { expectedHash } = options;
  const before = answerOf(ref, files);
  if (expectedHash !== undefined && expectedHash !== before.hash) {
    throw new EpisodeManifestError(
      `the record of ${ref.channel}/${ref.series}/${ref.episode} changed since it was read: read it again and repeat the change`,
      "revision-conflict",
      { expectedHash, hash: before.hash },
    );
  }
  if (Object.keys(set).length === 0) return { answer: before, keys: [], written: false };
  const { why } = files["episode.json"];
  if (why !== undefined) throw new EpisodeManifestError(`episode.json cannot be changed: ${why}`, "bad-manifest", { file: "episode.json" });
  const next = nextFiles(ref, files, set);
  if (next.size > 0) writeAll(dir, files, next);
  const answer = answerOf(ref, readFiles(dir));
  const keys = (["description", "title"] as const).filter((key) => before[key] !== answer[key]);
  return { answer, keys, written: next.size > 0 };
}
