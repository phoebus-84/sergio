// ---------------------------------------------------------------------------
// A film unit's cut written through the gateway's file routes keeps its record
// ---------------------------------------------------------------------------
// Every write through the film's cut store leaves the cut's record
// (artifacts/cut-record.json), so a cut changed without it is noticed
// (ADR-0073). The gateway's file routes write any text of a unit, its
// `artifacts/cut.json` among them: a text written, made, uploaded, moved in
// or restored (the journal's undo of a `file-changed` is a restore). Those
// writes did not go through the store, so the record read them as a change
// made outside the tools, and in guarded mode held a person's edit of a
// locked clip until a person kept it.
//
// After such a write, the credential that asked is told to the film package
// (`noteCutWritten`): a person's write is kept; the agent's is recorded as
// the agent's, unless it went against a lock in guarded mode, where it is
// held as any change against a lock made outside the cut's tools is.
// ---------------------------------------------------------------------------

import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { relative, resolve, sep } from "node:path";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import { CUT_TIMELINE_PATH } from "@studio/contracts/src/cut-timeline.mjs";
import { noteTurns, settleTurns } from "@studio/contracts/src/turn-files.mjs";
import { cutPath, noteCutWritten, recordPath, type UnitRef } from "@studio/film";
import { unitAt } from "../events/production-watch.js";
import { originOf } from "./edits.js";

/** The film unit whose cut file `absolute` is, or null. */
export function cutUnitAt(root: string, absolute: string): UnitRef | null {
  const rel = relative(resolve(root), resolve(absolute)).split(sep).join("/");
  if (rel.startsWith("..") || !rel.endsWith(`/${CUT_TIMELINE_PATH}`)) return null;
  const folder = rel.slice(0, -CUT_TIMELINE_PATH.length - 1);
  try {
    const ref = unitAt(root, folder);
    if (!ref || projectKind(root, ref.channel) !== "film") return null;
    return resolve(cutPath(root, ref)) === resolve(absolute) ? ref : null;
  } catch {
    return null;
  }
}

/**
 * Tell the film package that a file route wrote these paths, by the
 * request's credential. Never throws: the write stands either way, and a
 * cut that cannot be read is said by its own status.
 */
export async function noteCutWrites(
  root: string, request: Pick<FastifyRequest, "principal">, absolutes: readonly string[], log?: Pick<FastifyBaseLogger, "warn">,
): Promise<void> {
  for (const absolute of absolutes) {
    const ref = cutUnitAt(root, absolute);
    if (!ref) continue;
    try {
      // The record is the gateway's to write, for whoever asked: a person's is not the agent's work (ADR-0090).
      const person = originOf(request) === "human";
      if (person) await settleTurns(root, [recordPath(root, ref)]);
      noteCutWritten(root, ref, person ? "person" : "agent");
      if (person) await noteTurns(root, [recordPath(root, ref)]);
    } catch (error) {
      log?.warn(`the record of the cut at ${absolute} was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
