// ---------------------------------------------------------------------------
// What a person or the agent changes through the gateway, journaled (ADR-0070)
// ---------------------------------------------------------------------------
// The journal said which stages ran, what was approved and which take was
// chosen, and nothing of what was edited: a cut written or assembled, a file
// written, made, moved, restored or deleted, a manifest or a control changed
// (#229). Each of those, made through the gateway, now appends one line to
// the journal of the unit it changed: `cut-changed`, `file-changed`,
// `manifest-changed`, with whose credential asked (`origin`).
//
// The line is appended after the change, never before and never instead of
// it: a line that cannot be appended (a full disk, a journal that is not a
// file) leaves the change as it was made and its answer as it would have
// been, and is said in the gateway's log. A malformed line is the gateway's
// bug, and is said the same way: the change it is about was made.
// ---------------------------------------------------------------------------

import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { appendJournalEvent, type JournalEventType } from "@studio/contracts/src/journal.mjs";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import type { CutChangedData, FileChangedData, ManifestChangedData, Origin, ToolRunData } from "@studio/contracts/bindings/ts/journal-event.ts";
import { join, relative, sep } from "node:path";
import { unitFolder, type UnitRef } from "../agent/session-record.js";
import { unitContaining } from "../events/production-watch.js";

export type { CutChangedData, FileChangedData, ManifestChangedData, Origin };

/** Who asked, from the request's credential: the operator's key is `human`, the gateway's token `agent`. */
export function originOf(request: Pick<FastifyRequest, "principal">): Origin {
  return request.principal === "operator" ? "human" : "agent";
}

/** The level of the file routes a unit is: an episode, a film, a scene, a shot. */
export type FileLevel = "channel" | "series" | "episode";

/**
 * The unit whose folder a level of the file routes is, when it is one and is
 * in the library: an episode, and a film's unit however its routes spell it
 * (`/api/channels/<film>` is the film, `…/series/<scene>` the scene). Null for
 * a channel's and a series' own folders, which keep no journal: a change of
 * their files is said by the event stream's `file-changed` alone.
 */
export function unitOfLevel(root: string, level: FileLevel, params: { channel: string; series?: string; episode?: string }): UnitRef | null {
  let ref: UnitRef;
  if (level === "episode") {
    ref = { channel: params.channel, series: params.series ?? "", episode: params.episode ?? "" };
  } else {
    try {
      if (projectKind(root, params.channel) !== "film") return null;
    } catch {
      return null;
    }
    ref = level === "channel" || params.series === "_"
      ? { channel: params.channel, series: "_", episode: "_" }
      : { channel: params.channel, series: params.series ?? "", episode: "_" };
  }
  return unitFolder(root, ref) ? ref : null;
}

type EditLine =
  | { type: "cut-changed"; data: CutChangedData }
  | { type: "file-changed"; data: FileChangedData }
  | { type: "manifest-changed"; data: ManifestChangedData }
  /** Not an edit: a tool the operator ran, once it ended (ADR-0085). */
  | { type: "tool-run"; data: ToolRunData };

/**
 * Append one line about an edit to the unit's journal. Resolves whether it
 * was written; never throws, and the caller answers as it would have either
 * way.
 */
export async function journalEdit(root: string, ref: UnitRef, line: EditLine, log?: Pick<FastifyBaseLogger, "warn">): Promise<boolean> {
  const dir = unitFolder(root, ref);
  // A unit's journal folder changed through the file routes says nothing of
  // itself: a line about it would be written into the journal it replaced,
  // and offered an undo that could never hold.
  if (dir && line.type === "file-changed" && [line.data.path, line.data.to].some((path) => path !== undefined && inAJournal(root, join(dir, path)))) {
    return false;
  }
  const what = `${line.type} of ${ref.channel}/${ref.series}/${ref.episode}`;
  if (!dir) {
    log?.warn(`the ${what} was not journaled: the unit's folder is gone`);
    return false;
  }
  try {
    const written = await appendJournalEvent(dir, {
      type: line.type as JournalEventType,
      actor: line.data.origin === "human" ? "human" : "gateway",
      episode: ref,
      data: { ...line.data },
    });
    if (!written) log?.warn(`the ${what} could not be appended to its journal: the change stands, and the journal does not say it`);
    return written !== null;
  } catch (error) {
    log?.warn(`the ${what} was not journaled, the line was refused: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Whether a path of the library is in a unit's journal folder (`<unit>/journal/…`), or is that folder. */
export function inAJournal(root: string, absolute: string): boolean {
  const rel = relative(root, absolute);
  if (rel.startsWith("..")) return false;
  const unit = unitContaining(root, rel);
  const folder = unit ? unitFolder(root, unit) : null;
  if (!folder) return false;
  const inside = relative(folder, absolute).split(sep);
  return inside[0] === "journal";
}
