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

import { cutRecords, cutsGone } from "./cut-writes.js";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { journalChange, type FileHistory } from "@studio/contracts/src/file-history.mjs";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import type { CutChangedData, FileChangedData, ManifestChangedData, Origin } from "@studio/contracts/bindings/ts/journal-event.ts";
import { correlationFor } from "../errors/index.js";
import { unitFolder, type UnitRef } from "../agent/session-record.js";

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
 * a channel's and a series' own folders, which are no unit: the history finds
 * by the file whose own it is, the channel's or the series', and says its
 * change in that journal (contracts file-history.mjs `say`).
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

type EditLine = Parameters<typeof journalChange>[2];

/**
 * Append one line about an edit to the unit's journal (contracts
 * file-history.mjs, which writes the lines of a file's change itself).
 * Resolves whether it was written; never throws, and the caller answers as
 * it would have either way.
 */
export function journalEdit(root: string, ref: UnitRef, line: EditLine, log?: Pick<FastifyBaseLogger, "warn">, correlationId?: string): Promise<boolean> {
  return journalChange(root, ref, line, { warn: (message) => log?.warn(message), correlationId });
}

/**
 * The step a request's lines are part of (ADR-0084): its correlation id, so
 * that the files of one upload, and the requests a client asks under one
 * `X-Correlation-Id`, are one.
 */
export function stepOf(request: FastifyRequest): string {
  return correlationFor(request);
}

/** Who asked, for what makes files for a request: the lines of its files are the request's step. */
export function byOf(request: FastifyRequest): ChangeBy {
  return { origin: originOf(request), writer: "gateway", correlationId: stepOf(request), warn: (message) => request.log.warn(message) };
}

/** The history a file route changes a level's files in: the unit the level is, if any, and whose credential asked. */
export function historyOf(root: string, levelDir: string, unit: UnitRef | null, request: FastifyRequest): FileHistory {
  const origin = originOf(request);
  return { root, levelDir, unit, asked: true, origin, recordOf: cutRecords(root, origin === "human" ? "person" : "agent", (message) => request.log.warn(message)), recordGone: cutsGone(root, origin === "human" ? "person" : "agent"), correlationId: stepOf(request), warn: (message) => request.log.warn(message) };
}
