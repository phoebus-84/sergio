// ---------------------------------------------------------------------------
// What a completion owes the stage's manifest
// ---------------------------------------------------------------------------
// A manifest says what a stage makes (`outputs: [{contract: cut.json}]`); a
// completion says which files it wrote. `complete` checked the second list —
// the files exist, hold bytes, stay inside the episode — and never held it to
// the first: a stage declaring `cut.json` completed on `artifacts/notes.md`,
// and whatever bytes sat in a `.json` were recorded as its output.
//
// A declared label is a name, not a path. Performers keep `layout-sheet.json`
// at `artifacts/layout-sheet/sheet.json`, `output.mp4` at
// `output/<render>.mp4`, `illustrations/` under `artifacts/frames/`: no table
// maps one to the other, and a manifest a series writes for itself would not
// be in it. So a declaration is answered by KIND — a `.json` for a `.json`, a
// video for a video, a file kept in a directory for a directory — one file
// per declaration. That is weaker than "the file called cut.json" and it is
// what holds for every performer there is; where a file IS named as declared
// and its contract has a validator, the validator runs.
// ---------------------------------------------------------------------------

import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateCutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { validateEditTimeline } from "@studio/contracts/src/edit-timeline.mjs";
import { validateNarrationTakes } from "@studio/contracts/src/narration-takes.mjs";
import { contractToKind } from "../artifacts/kinds.js";
import type { ArtifactRef } from "../pipeline/types.js";

interface Problem { path?: string; message: string; severity?: string }

/**
 * The contracts a document can be held to from its bytes alone, by the name
 * the manifest declares. A contract that needs more than the file (an episode
 * spec needs its series' templates) is checked where that is known, not here.
 */
const VALIDATORS: Record<string, (doc: unknown) => Problem[]> = {
  "cut.json": validateCutTimeline as (doc: unknown) => Problem[],
  "edit-timeline.json": validateEditTimeline as (doc: unknown) => Problem[],
  "takes.json": validateNarrationTakes as (doc: unknown) => Problem[],
};

const posix = (file: string): string => file.split(path.sep).join("/");
const base = (file: string): string => posix(file).split("/").pop() ?? "";
const inDirectory = (file: string): boolean => posix(file).includes("/");

/**
 * The declarations no output answers.
 *
 * `outputs` are paths relative to the episode. Each output answers one
 * declaration at most; a file named exactly as declared goes to its own
 * declaration before anything is matched by kind, so declaring two `.json`
 * files in either order comes out the same.
 */
export function undelivered(produces: ArtifactRef[], outputs: string[]): ArtifactRef[] {
  const free = new Set(outputs);
  const take = (match: (file: string) => boolean): boolean => {
    for (const file of free) {
      if (match(file)) { free.delete(file); return true; }
    }
    return false;
  };

  const open: { ref: ArtifactRef; kind: string }[] = [];
  for (const ref of produces) {
    const kind = contractToKind(ref.label);
    if (kind === "unknown") continue;
    if (kind !== "directory" && take((file) => base(file) === ref.label)) continue;
    open.push({ ref, kind });
  }
  // Files before directories: a directory takes any file kept in one, and
  // must not take the file a sibling declaration is the only match for.
  const missing: ArtifactRef[] = [];
  for (const { ref, kind } of open.filter((o) => o.kind !== "directory")) {
    if (!take((file) => contractToKind(base(file)) === kind)) missing.push(ref);
  }
  for (const { ref } of open.filter((o) => o.kind === "directory")) {
    if (!take(inDirectory)) missing.push(ref);
  }
  return produces.filter((ref) => missing.includes(ref));
}

/**
 * Why these outputs are not what the stage declares, or null.
 *
 * Called once every file is known to exist, hold bytes and lie inside the
 * episode. `outputs` are relative to `episodeDir`.
 */
export async function declaredOutputsProblem(
  episodeDir: string,
  stageId: string,
  produces: ArtifactRef[],
  outputs: string[],
): Promise<string | null> {
  const missing = undelivered(produces, outputs);
  if (missing.length > 0) {
    const first = missing[0]!;
    const kind = contractToKind(first.label);
    const wanted = kind === "directory" ? "no file kept in a directory" : `no ${kind} file`;
    return `"${stageId}" declares "${first.label}" and the completion names ${wanted} for it: ${outputs.map(posix).join(", ")}`;
  }

  const declared = new Set(produces.map((ref) => ref.label));
  for (const file of outputs) {
    if (contractToKind(base(file)) !== "json") continue;
    let doc: unknown;
    try {
      doc = JSON.parse(await readFile(path.resolve(episodeDir, file), "utf-8"));
    } catch {
      return `declared output "${posix(file)}" is not JSON`;
    }
    const validate = declared.has(base(file)) ? VALIDATORS[base(file)] : undefined;
    if (!validate) continue;
    const errors = validate(doc).filter((problem) => (problem.severity ?? "error") === "error");
    if (errors.length > 0) {
      const { path: where, message } = errors[0]!;
      return `declared output "${posix(file)}" does not meet its contract: ${where ? `${where}: ` : ""}${message}` +
        (errors.length > 1 ? ` (and ${errors.length - 1} more)` : "");
    }
  }
  return null;
}
