// ---------------------------------------------------------------------------
// A series' own record, and how its episodes are meant to be made (ADR-0082)
// ---------------------------------------------------------------------------
// series.json, read whole, with its `approach` as an episode of it reads it;
// and that approach changed, part by part, by the rule a film's is.
//
// A series is no unit and keeps no journal. Its files are changed through the
// history function (contracts file-history.mjs), as the file routes change
// them: under the file's lock against every process, what is replaced kept.
// So is this one. A change is made on the state it was read in: one that finds
// the file moved on is made again on what is there, so that of two at once,
// each of another part, both hold. With `expectedHash`, it is refused instead.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { join } from "node:path";
import { changedApproach, episodeApproachInForce, validateApproach, type EpisodeApproachInForce, type ManifestProblem } from "@studio/contracts/src/film.mjs";
import { revisionOf, writeFiles, type FileHistory, type FileRefusal } from "@studio/contracts/src/file-history.mjs";
import { seriesPath } from "@studio/contracts/src/layout.mjs";
import { realPlaceWithin } from "@studio/contracts/src/path-guard.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { approachFlaws, jsonText, readBytes, readFile, said, type Mapping, type ReadFile } from "./manifest-file.js";

export interface SeriesRef {
  channel: string;
  series: string;
}

const FILE = "series.json";

/** What is wrong with a series' record: contracts' SeriesManifestProblem. */
export interface SeriesManifestProblem {
  file: typeof FILE;
  code: "missing" | "unreadable" | "invalid";
  message: string;
  path?: string;
}

/** A series' record: contracts' SeriesManifestAnswer (series-answers.schema.json), to which the gateway holds it. */
export interface SeriesManifestAnswer {
  unit: SeriesRef;
  level: "series";
  title: string | null;
  description: string | null;
  manifest: Mapping | null;
  approach: EpisodeApproachInForce;
  approachUnread: ("episode" | "series")[];
  problems: SeriesManifestProblem[];
  hash: string | null;
}

export class SeriesManifestError extends Error {
  /**
   * `refusal`, with `not-written`: what the history function refused the write
   * for. `problems`, with `bad-manifest`: where the approach would not hold.
   */
  constructor(
    message: string, readonly code: "bad-manifest" | "revision-conflict" | "not-written",
    readonly details?: Record<string, unknown>, readonly problems: readonly ManifestProblem[] = [], readonly refusal?: FileRefusal,
  ) {
    super(message);
    this.name = "SeriesManifestError";
  }
}

/** Whether series.json is in its series by where it really is. The series itself may be a link its owner made (ADR-0097). */
export async function seriesFileInside(root: string, ref: SeriesRef): Promise<boolean> {
  return (await realPlaceWithin(seriesPath(root, ref.channel, ref.series), FILE)).inside;
}

/** A series' series.json, read at once; `inside` is what `seriesFileInside` said of it. */
export function readSeriesFile(root: string, ref: SeriesRef, inside: boolean): ReadFile {
  if (!inside) return { bytes: null, text: null, value: null, why: "it leads out of the series" };
  return readFile(join(seriesPath(root, ref.channel, ref.series), FILE), "json");
}

/** What a series' series.json is wrong in, as far as an episode takes its approach from it: one that is not there says nothing. */
export function seriesFileProblems(file: ReadFile): SeriesManifestProblem[] {
  return file.why === undefined ? approachFlaws(FILE, file) : [{ file: FILE, code: "unreadable", message: `${FILE}: ${file.why}` }];
}

const stateOf = ({ bytes }: ReadFile): string | null => (bytes === null ? null : createHash("sha256").update(bytes).digest("hex"));

function answerOf({ channel, series }: SeriesRef, file: ReadFile): SeriesManifestAnswer {
  const { value, why } = file;
  return {
    unit: { channel, series }, level: "series",
    title: unitTitle(value), description: said(value?.description), manifest: value,
    approach: episodeApproachInForce(value, null),
    approachUnread: why === undefined ? [] : ["series"],
    problems: value || why !== undefined ? seriesFileProblems(file) : [{ file: FILE, code: "missing", message: `there is no ${FILE}` }],
    hash: stateOf(file),
  };
}

/** A series' record as its file holds it, with what is wrong with it. The series' folder is there. */
export async function readSeriesManifest(root: string, ref: SeriesRef): Promise<SeriesManifestAnswer> {
  return answerOf(ref, readSeriesFile(root, ref, await seriesFileInside(root, ref)));
}

/**
 * A manifest with its approach changed, or as it is when nothing of it is;
 * where it would not hold, its problems. Every other field stays, in its place.
 */
export function withApproach(manifest: Mapping | null, change: unknown): { next: Mapping; changed: boolean } | { problems: ManifestProblem[] } {
  const current = manifest?.approach;
  const written = change === null ? undefined : changedApproach(current, change);
  const next: Mapping = { ...manifest };
  if (written === undefined) delete next.approach;
  else {
    const problems = validateApproach(written);
    if (problems.length > 0) return { problems };
    next.approach = written;
  }
  return { next, changed: JSON.stringify(current) !== JSON.stringify(written) };
}

/** How an approach refused is said, the same for a series and an episode. */
export const doesNotHold = (unit: string, problems: readonly ManifestProblem[]): string =>
  `${unit}: the change does not hold: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`;

/** How many times a change is made again on a file that moved on: each time, another's change was made. */
const TRIES = 20;

/** What to change of a series' record. */
export interface SeriesManifestSet {
  approach?: unknown;
}

/**
 * Change how a series is meant to be made. `history`: who asks, for whom what
 * is replaced is kept; its level is the series. `written`: whether the file was.
 */
export async function changeSeriesManifest(
  history: Omit<FileHistory, "unit" | "levelDir">, ref: SeriesRef, set: SeriesManifestSet, options: { expectedHash?: string | null | undefined } = {},
): Promise<{ answer: SeriesManifestAnswer; written: boolean }> {
  const { root } = history;
  const { expectedHash } = options;
  const unit = `${ref.channel}/${ref.series}`;
  for (let left = TRIES; ; left -= 1) {
    const file = readSeriesFile(root, ref, await seriesFileInside(root, ref));
    const before = answerOf(ref, file);
    if (expectedHash !== undefined && expectedHash !== before.hash) {
      throw new SeriesManifestError(
        `the record of ${unit} changed since it was read: read it again and repeat the change`, "revision-conflict", { expectedHash, hash: before.hash },
      );
    }
    if (!("approach" in set)) return { answer: before, written: false };
    if (file.why !== undefined) throw new SeriesManifestError(`${FILE} cannot be changed: ${file.why}`, "bad-manifest", { file: FILE });
    const made = withApproach(file.value ?? { version: 1, channel: ref.channel, slug: ref.series }, set.approach);
    if ("problems" in made) throw new SeriesManifestError(doesNotHold(unit, made.problems), "bad-manifest", undefined, made.problems);
    if (!made.changed) return { answer: before, written: false };
    const content = Buffer.from(jsonText(made.next), "utf-8");
    const result = await writeFiles({ ...history, unit: null, levelDir: seriesPath(root, ref.channel, ref.series) }, [
      { path: FILE, content, ...(file.bytes === null ? { create: true } : { expected: revisionOf(file.bytes) }) },
    ]);
    if (result.outcome === "written") return { answer: answerOf(ref, readBytes(content, "json")), written: true };
    // Another's change came between: it is read again, and this one made on it, or refused where a state was named.
    if ((result.outcome === "stale" || result.outcome === "exists") && left > 1) continue;
    throw new SeriesManifestError(`${FILE} of ${unit} was not written: ${result.outcome}`, "not-written", undefined, [],
      result.outcome === "stale" || result.outcome === "exists" || result.outcome === "too-large" || result.outcome === "refused"
        ? { outcome: "busy", path: FILE } : result);
  }
}
