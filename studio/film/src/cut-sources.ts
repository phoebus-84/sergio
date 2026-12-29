// ---------------------------------------------------------------------------
// What the files of an assembled cut were when it was laid
// ---------------------------------------------------------------------------
// A clip names its file, and the file at that name may come to be another: a
// take recorded again, a section rendered again. An assembly of an episode's
// cut keeps each file's hash in the cut itself (`metadata.assembled`), so that
// a step taken back takes it back too, and the check says which file is no
// longer the one that was laid. By the source, and not by the clip: a clip cut
// in two, or moved, is told as before. A person's or another client's document
// may hold anything there: what is not a hash says nothing.
// ---------------------------------------------------------------------------

import type { CutProblem, CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { FilmError, unitLabel, type UnitRef } from "./units.js";

/** The hash (`sha256:…`) of each file a cut was laid from, by how a clip's source names it. */
export interface CutSources {
  path: Record<string, string>;
  project: Record<string, string>;
}

/** The most files, and the most bytes, an assembly keeps in a cut. */
export const MOST_CUT_SOURCES = 4000;
export const MOST_CUT_SOURCES_BYTES = 1024 * 1024;

const HASH = /^sha256:[0-9a-f]{64}$/;
const isMapping = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const KINDS = ["path", "project"] as const;

/** The hash the cut says a source had when it was laid; null when it says none. */
export function laidHash(cut: CutTimeline, kind: keyof CutSources, name: string): string | null {
  const kept = (cut.metadata as { assembled?: unknown } | undefined)?.assembled;
  const of = isMapping(kept) && isMapping(kept.sources) ? kept.sources[kind] : undefined;
  const hash = isMapping(of) && Object.hasOwn(of, name) ? of[name] : undefined;
  return typeof hash === "string" && HASH.test(hash) ? hash : null;
}

/** Each file the clips of a cut name, once, with where its first clip is. */
export function citedSources(cut: CutTimeline, { off = true }: { off?: boolean } = {}): { kind: keyof CutSources; name: string; at: string }[] {
  const found = new Map<string, { kind: keyof CutSources; name: string; at: string }>();
  cut.tracks.forEach((track, t) => track.clips.forEach((clip, c) => {
    if (!off && clip.enabled === false) return;
    for (const kind of KINDS) {
      const name = clip.source[kind];
      if (typeof name === "string" && !found.has(`${kind}:${name}`)) found.set(`${kind}:${name}`, { kind, name, at: `$.tracks[${t}].clips[${c}].source` });
    }
  }));
  return [...found.values()];
}

/**
 * Keep in `cut` the hashes of the files it was just laid from, and those kept
 * before of the files that its other clips name. Refused, `too-many-sources`,
 * when they are more than a cut keeps.
 */
export function keepSources(ref: UnitRef, cut: CutTimeline, laid: CutSources): void {
  const sources: CutSources = { path: {}, project: {} };
  for (const { kind, name } of citedSources(cut)) {
    const hash = Object.hasOwn(laid[kind], name) ? laid[kind][name]! : laidHash(cut, kind, name);
    // As a field of its own, whatever the file is called.
    if (hash !== null) Object.defineProperty(sources[kind], name, { value: hash, enumerable: true, configurable: true, writable: true });
  }
  const count = Object.keys(sources.path).length + Object.keys(sources.project).length;
  if (count > MOST_CUT_SOURCES || Buffer.byteLength(JSON.stringify(sources)) > MOST_CUT_SOURCES_BYTES) {
    throw new FilmError(`the cut of ${unitLabel(ref)} was not written: it would be laid from ${count} files, and what is kept of them in the cut has room for ${MOST_CUT_SOURCES}, and for ${MOST_CUT_SOURCES_BYTES} bytes`, "too-many-sources");
  }
  cut.metadata = { ...(cut.metadata ?? {}), assembled: { sources } };
}

/** The files a cut plays that are not the ones it was laid from, as warnings that name them. `hashOf` answers null for one that cannot be read. */
export async function changedSources(cut: CutTimeline, hashOf: (kind: keyof CutSources, name: string) => Promise<string | null>, projectWord: string): Promise<CutProblem[]> {
  const found: CutProblem[] = [];
  for (const { kind, name, at } of citedSources(cut, { off: false })) {
    const laid = laidHash(cut, kind, name);
    if (laid === null || (await hashOf(kind, name)) === laid) continue;
    found.push({
      code: "source-changed", path: at, severity: "warning",
      message: `${kind === "path" ? name : `the ${projectWord}'s ${name}`} is not the file the cut was laid from: it was made again, or replaced, since. The cut plays it as it is now, at the length and place it had: assemble the cut again, or look at its clips`,
    });
  }
  return found;
}
