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
//
// episode.json also says how the episode is meant to be made (`approach`,
// ADR-0082), as far as it corrects its series': what it does not say is read
// from the series' series.json, which is no file of this record.
//
// And it says which places the episode uses (`places`, ADR-0133), by the ids its
// series sees them by: what a place is used in is read from there.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { join } from "node:path";
import { isMap, parseDocument } from "yaml";
import { episodeApproachInForce, type EpisodeApproachInForce, type ManifestProblem } from "@studio/contracts/src/film.mjs";
import { WORKSPACE_DIR, episodePath } from "@studio/contracts/src/layout.mjs";
import { placesNamed } from "@studio/contracts/src/place.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { putFiles } from "@studio/contracts/src/guarded-write.mjs";
import { approachFlaws, doesNotHold, jsonText, leftOf, mapping, readFile, said, saidOf, type Mapping, type ReadFile } from "./manifest-file.js";
import { episodeYaml } from "./new-episode.js";
import { readSeriesFile, seriesFileProblems, withApproach } from "./series-manifest.js";

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

const FILES = ["episode.json", "episode.yaml", ".workspace/metadata.json"] as const;
type RecordFile = (typeof FILES)[number];

/** What is wrong with a file of the record, or with its series': contracts' EpisodeManifestProblem. */
export interface EpisodeManifestProblem {
  file: RecordFile | "series.json";
  code: "missing" | "unreadable" | "differs" | "invalid";
  message: string;
  path?: string;
}

/** An episode's record, whole: contracts' EpisodeManifestAnswer (series-answers.schema.json), to which the gateway holds it. */
export interface EpisodeManifestAnswer {
  unit: EpisodeRef;
  level: "episode";
  title: string | null;
  description: string | null;
  manifest: Mapping | null;
  identity: Mapping | null;
  approach: EpisodeApproachInForce;
  approachUnread: ("episode" | "series")[];
  problems: EpisodeManifestProblem[];
  problemsLeft: number;
  hash: string | null;
}

export class EpisodeManifestError extends Error {
  constructor(message: string, readonly code: "bad-manifest" | "revision-conflict", readonly details?: Record<string, unknown>, readonly problems: readonly ManifestProblem[] = []) {
    super(message);
    this.name = "EpisodeManifestError";
  }
}

/** What to change: what is not named stays. */
export interface EpisodeManifestSet {
  title?: string;
  description?: string;
  /** How it is meant to be made: merged part by part, null taking back what the episode says of it. */
  approach?: unknown;
  /** The places it uses, all of them, by their ids; null or none for no place. */
  places?: readonly string[] | null;
}

type Files = Record<RecordFile, ReadFile>;

const placeOf = (dir: string, file: RecordFile): string => join(dir, ...file.split("/"));

/** The three files, read at once. */
const readFiles = (dir: string): Files => Object.fromEntries(FILES.map((name) => [name, readFile(dir, name, name === "episode.yaml" ? "yaml" : "json")])) as Files;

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

function answerOf(ref: EpisodeRef, files: Files, series: ReadFile): EpisodeManifestAnswer {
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
  const [own, above] = [approachFlaws("episode.json", files["episode.json"]), seriesFileProblems(series)];
  return {
    unit: { ...ref }, level: "episode", title, description, manifest, identity,
    approach: episodeApproachInForce(series.value, manifest),
    approachUnread: [...(files["episode.json"].why === undefined ? [] : ["episode" as const]), ...(series.why === undefined ? [] : ["series" as const])],
    ...saidOf([...problems, ...own.problems, ...above.problems], own.left + above.left), hash: stateOf(files),
  };
}

/**
 * Refuse a file of the record that is outside the episode: neither what it
 * holds is served, nor is it written through. The episode itself may be a
 * link its owner made, to another disk (ADR-0097).
 */
function refuseOutside(files: Files): void {
  const file = FILES.find((name) => files[name].outside);
  if (file) throw new EpisodeManifestError(`${file} leads out of the episode: it is neither read nor written`, "bad-manifest", { file });
}

const folderOf = (root: string, ref: EpisodeRef) => episodePath(root, ref.channel, ref.series, ref.episode);

/** An episode's record as its files hold it, with what is wrong with them. The episode's folder is there. */
export async function readEpisodeManifest(root: string, ref: EpisodeRef): Promise<EpisodeManifestAnswer> {
  const files = readFiles(folderOf(root, ref));
  refuseOutside(files);
  return answerOf(ref, files, readSeriesFile(root, ref));
}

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
function nextFiles(ref: EpisodeRef, files: Files, asked: EpisodeManifestSet): Map<RecordFile, string> {
  const { approach, places, ...set } = asked;
  const now = new Date().toISOString();
  const next = new Map<RecordFile, string>();
  const differs = (value: Mapping) => Object.entries(set).some(([key, each]) => value[key] !== each);

  const manifest = files["episode.json"].value;
  const made = "approach" in asked ? withApproach(manifest, approach) : { next: { ...manifest }, changed: false };
  if ("problems" in made) throw new EpisodeManifestError(doesNotHold(`${ref.channel}/${ref.series}/${ref.episode}`, made), "bad-manifest", leftOf(made), made.problems);
  const isPlaced = places !== undefined && JSON.stringify(made.next.places ?? null) !== JSON.stringify(places?.length ? places : null);
  if (isPlaced) {
    if (places?.length) made.next.places = [...places];
    else delete made.next.places;
    const { problem } = placesNamed(made.next);
    if (problem) throw new EpisodeManifestError(`${ref.channel}/${ref.series}/${ref.episode} was not changed: ${problem}`, "bad-manifest");
  }
  if (made.changed || isPlaced || (manifest ? differs(manifest) : Object.keys(set).length > 0)) {
    next.set("episode.json", jsonText({ ...(manifest ? {} : { version: 1, channel: ref.channel, series: ref.series, slug: ref.episode }), ...made.next, ...set }));
  }
  // The approach and the places are episode.json's alone: the other files say what the episode is called, and are not made for it.
  if (Object.keys(set).length === 0) return next;

  const metadata = files[".workspace/metadata.json"];
  if (metadata.value) {
    if (differs(metadata.value)) next.set(".workspace/metadata.json", jsonText({ ...metadata.value, ...set, updatedAt: now }));
  } else if (metadata.why === undefined) next.set(".workspace/metadata.json", jsonText({ ...set, createdAt: now, updatedAt: now }));

  const identity = files["episode.yaml"];
  if (set.title !== undefined && identity.value?.title !== set.title) {
    if (identity.bytes) {
      const titled = identity.text === null ? null : yamlTitled(identity.text, set.title);
      if (titled !== null) next.set("episode.yaml", titled);
    } else if (identity.why === undefined) next.set("episode.yaml", episodeYaml({ slug: ref.episode, title: set.title }, now));
  }
  return next;
}

/** Write every file, or none. */
const writeAll = (dir: string, next: Map<RecordFile, string>): void => putFiles([...next].map(([name, content]) => ({ file: placeOf(dir, name), content })));

/**
 * Change what an episode is called or what it is about, in every file that
 * says so; or how it is meant to be made or which places it uses, in episode.json. With `expectedHash`, only when the record is in that state still,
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
  // From here to the end nothing else of this process runs: the state compared is the one written over.
  const files = readFiles(dir);
  refuseOutside(files);
  const series = readSeriesFile(root, ref);
  const { expectedHash } = options;
  const before = answerOf(ref, files, series);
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
  if (next.size > 0) writeAll(dir, next);
  const answer = answerOf(ref, readFiles(dir), series);
  const keys: string[] = (["description", "title"] as const).filter((key) => before[key] !== answer[key]);
  if (JSON.stringify(before.manifest?.approach) !== JSON.stringify(answer.manifest?.approach)) keys.unshift("approach");
  if (JSON.stringify(before.manifest?.places) !== JSON.stringify(answer.manifest?.places)) keys.push("places");
  keys.sort();
  return { answer, keys, written: next.size > 0 };
}
