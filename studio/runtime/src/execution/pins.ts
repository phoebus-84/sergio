// ---------------------------------------------------------------------------
// Source pins in the runtime (avg-7zp.5, ADR-0035)
// ---------------------------------------------------------------------------
// An episode pins shared material — a channel source or another episode —
// in source/pins/<id>.json. Status re-checks every pin cheaply (stat first,
// hash only what moved) and reports the stages that read a changed source,
// and everything downstream of them, as stale. Status writes nothing.
//
// Accepting the new version is renewal: the inventory is rewritten and a
// `staleness-marked` event (trigger "pin:<id>") keeps those stages stale
// until they run again — the mechanism the runtime already has. Renewal hides
// nothing, so any actor may do it; the journal records who.
//
// A pin removed marks the stages that read it stale the same way (ADR-0099):
// they were made from a source the episode no longer names. Asked for by
// someone (`by`), a pin is written and removed through the unit's file history
// (contracts unit-outputs.mjs): the journal says it, and it can be put back.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PINS_DIR,
  checkSourcePin,
  describeChanges,
  inventory,
  linkedSource,
  lookAtPin,
  sourceDir,
  sourceLink,
  sourceState,
  verifyPin,
} from "@studio/contracts/src/source-pins.mjs";
import type { PinChange, SourcePin, SourceRef } from "@studio/contracts/src/source-pins.mjs";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { STYLE_PIN_ID } from "@studio/contracts/src/style.mjs";
import { OutputRefused, placeOutputs, whereUnitIs } from "@studio/contracts/src/unit-outputs.mjs";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { propagate } from "../staleness/index.js";
import type { ResolvedPipeline } from "../pipeline/types.js";
import type { EpisodeRef } from "./types.js";

export type PinActor = "human" | "pi";

/**
 * What a change of a pin is asked with, beside the pin: who asked, for the
 * history, and what they were shown. Without `by` (the CLI, a style's
 * renewal) the pin is written in place as before, and no line says it.
 */
export interface PinGuards {
  by?: ChangeBy;
  /** The pin file's SHA-256 as `describePins` gave it. */
  expectedHash?: string;
  /** The source's state as `describePins` or a listing of sources gave it (`sourceState`). */
  expectedSource?: string;
}

/** What `addPin`, `renewPin` and `removePin` refuse, by name. */
export type PinRefusal =
  | { code: "unknown-source"; message: string }
  /** The source is a link: what it holds is not the channel's own. */
  | { code: "linked-source"; message: string }
  | { code: "unknown-stage"; message: string }
  | { code: "self-pin"; message: string }
  | { code: "pin-exists"; message: string }
  | { code: "unknown-pin"; message: string }
  | { code: "invalid-pin"; message: string }
  | { code: "journal-unwritable"; message: string }
  /** The source, or the pin, is not as whoever asked was shown it. */
  | { code: "source-changed"; message: string }
  | { code: "pin-changed"; message: string }
  /** Another process is changing the pin: the same may pass later. */
  | { code: "pin-busy"; message: string }
  /** The place of the pin is a link that leads out of the unit, a folder, or the like. */
  | { code: "pin-unwritable"; message: string }
  /** The pin on the style a unit reads is kept by the style (ADR-0054). */
  | { code: "style-pin"; message: string };

/** A pin id is a plain name: it becomes a file name under source/pins/, so nothing else may reach the filesystem. */
const PIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const slugOf = (ref: EpisodeRef) => `${ref.channel}/${ref.series}/${ref.episode}`;

export function sourceLabel(source: SourceRef): string {
  if (source.kind === "channel-source") return `source "${source.name}"`;
  if (source.kind === "style") return source.series ? `the style of "${source.series}"` : "the project's style";
  return `episode "${source.series}/${source.episode}"`;
}

/** The stages a set of readers makes stale: the readers themselves and everything downstream. */
function affectedBy(pipeline: ResolvedPipeline, usedBy: string[], ref: EpisodeRef): string[] {
  const known = new Set(pipeline.stages.map((s) => s.definition.id));
  const readers = usedBy.filter((id) => known.has(id));
  if (readers.length === 0) return [];
  const report = propagate(pipeline, readers, slugOf(ref));
  const stale = new Set([...readers, ...report.stages.filter((s) => s.stale).map((s) => s.stageId)]);
  return pipeline.stages.map((s) => s.definition.id).filter((id) => stale.has(id));
}

/** Write a pin with no history to go through, asked for like any file of the unit. */
const writeAtomically = (episodeDir: string, file: string, content: string): Promise<void> =>
  atTheDoors(whereUnitIs(episodeDir).root, () => putFile(join(episodeDir, file), content));

interface PinFile { file: string; raw: unknown; hash: string | null; error?: string }

const hashOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

async function readPinFiles(episodeDir: string): Promise<PinFile[]> {
  const dir = join(episodeDir, PINS_DIR);
  if (!existsSync(dir)) return [];
  const out: PinFile[] = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json")).sort()) {
    let hash: string | null = null;
    try {
      const bytes = await readFile(join(dir, name));
      hash = hashOf(bytes);
      // A pin of a hundred thousand files is some 17 MB: read, hashed and parsed each in its turn.
      await new Promise((resolve) => setImmediate(resolve));
      out.push({ file: name, raw: JSON.parse(bytes.toString("utf-8")), hash });
    } catch (e) {
      out.push({ file: name, raw: null, hash, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/**
 * How long a pin another process holds is waited for. The history's own wait
 * is longer than a lock left by a crash lasts (35 s): for a file a run made
 * and must not lose. A person waits for this one, and can ask again.
 */
const PIN_WAIT_MS = 3_000;
const patient = (by: ChangeBy): ChangeBy => ({ ...by, waitMs: by.waitMs ?? PIN_WAIT_MS });

/** What the history refuses, as a pin's refusal. */
function historyRefusal(id: string, outcome: string): PinRefusal {
  if (outcome === "busy") return { code: "pin-busy", message: `pin "${id}" is being changed by another request or process: try again` };
  if (outcome === "stale" || outcome === "missing") return { code: "pin-changed", message: `pin "${id}" changed since it was read: look at it again` };
  return { code: "pin-unwritable", message: `pin "${id}" cannot be changed where it is: ${PINS_DIR}/${id}.json is not a file of the unit's own (${outcome})` };
}

/** Put a pin's document in place: through the history for who asked, else in place. `read` is the pin it replaces; null for a new one. */
async function putPin(
  episodeDir: string, id: string, pin: SourcePin, read: Buffer | null, by: ChangeBy | undefined,
): Promise<PinRefusal | null> {
  const content = `${JSON.stringify(pin, null, 2)}\n`;
  if (!by) {
    await writeAtomically(episodeDir, join(PINS_DIR, `${id}.json`), content);
    return null;
  }
  try {
    // The history's revision of a file is the first 16 digits of its hash.
    await placeOutputs(episodeDir, [{ path: `${PINS_DIR}/${id}.json`, content, expected: read ? hashOf(read).slice(0, 16) : null }], patient(by));
    return null;
  } catch (e) {
    if (!(e instanceof OutputRefused) || e.refusal.outcome === "failed") throw e;
    if (e.refusal.outcome === "stale" && !read) return { code: "pin-exists", message: `pin "${id}" already exists: renew it instead` };
    return historyRefusal(id, e.refusal.outcome);
  }
}

/** Why a source is not the one that was shown; null when it is, or nobody said what was. */
async function sourceMoved(dir: string, source: SourceRef, expected: string | undefined): Promise<PinRefusal | null> {
  if (expected === undefined || (await sourceState(dir)).hash === expected) return null;
  return { code: "source-changed", message: `${sourceLabel(source)} changed since it was shown: look at it again` };
}

/**
 * Stage id → why a pin makes it stale. Read-only: nothing is written.
 * A pin that cannot be read or checked makes its readers stale too — never
 * silently ignored; when its readers are unknown, every stage is affected.
 */
export async function pinStaleness(
  libraryRoot: string, ref: EpisodeRef, episodeDir: string, pipeline: ResolvedPipeline,
): Promise<Map<string, string>> {
  const reasons = new Map<string, string>();
  const allStages = pipeline.stages.map((s) => s.definition.id);
  const mark = (pinName: string, usedBy: string[], reason: string) => {
    let affected = affectedBy(pipeline, usedBy, ref);
    if (affected.length === 0) {
      // Readers the pipeline no longer has must not hide a problem: report it everywhere.
      affected = allStages;
      reason = `pin "${pinName}" names no stage of this pipeline (${usedBy.join(", ")}); ${reason}`;
    }
    for (const id of affected) if (!reasons.has(id)) reasons.set(id, reason);
  };
  for (const { file, raw, error } of await readPinFiles(episodeDir)) {
    const readers = Array.isArray((raw as { usedBy?: unknown })?.usedBy)
      ? ((raw as { usedBy: unknown[] }).usedBy.filter((x) => typeof x === "string") as string[])
      : allStages;
    if (error) {
      mark(file, readers, `pin "${file}" cannot be read: ${error}`);
      continue;
    }
    const problems = await checkSourcePin(raw);
    if (problems.length > 0) {
      mark(file, readers, `pin "${file}" is not valid: ${problems[0]!.path} ${problems[0]!.message}`);
      continue;
    }
    const pin = raw as SourcePin;
    const dir = sourceDir(libraryRoot, ref.channel, pin.source);
    const link = sourceLink(libraryRoot, ref.channel, pin.source);
    if (link) {
      mark(pin.id, pin.usedBy, `pin "${pin.id}" cannot be checked: ${linkedSource(link)}`);
      continue;
    }
    if (!existsSync(dir)) {
      mark(pin.id, pin.usedBy, `${sourceLabel(pin.source)} pinned as "${pin.id}" no longer exists`);
      continue;
    }
    let changed;
    try {
      ({ changed } = await verifyPin(pin, dir));
    } catch (e) {
      // One unreadable source must not take the whole status down: it is this pin's problem.
      mark(pin.id, pin.usedBy, `pin "${pin.id}" cannot be checked: ${message(e)}`);
      continue;
    }
    if (changed.length > 0) {
      mark(pin.id, pin.usedBy, `${sourceLabel(pin.source)} changed since it was pinned: ${describeChanges(changed)} — renew the pin to accept the new version`);
    }
  }
  return reasons;
}

/** A pin as it is on disk, and its source as it is now. */
export interface PinReport {
  id: string;
  /** The pin file's SHA-256, in hexadecimal: the state a change of it names. Null when it cannot be read. */
  hash: string | null;
  /** What the pin says; absent when it cannot be read or is not valid. */
  pin?: SourcePin;
  /** The source's state now (`sourceState`); null when it is not there or cannot be read. */
  sourceHash: string | null;
  /** What changed in the source since it was pinned. */
  changed: PinChange[];
  /** Why the pin cannot be held to its source. */
  problem?: string;
}

/** Every pin of the episode, what it pinned, and whether its source moved since. Read-only. */
export async function describePins(libraryRoot: string, ref: EpisodeRef, episodeDir: string): Promise<PinReport[]> {
  const out: PinReport[] = [];
  for (const { file, raw, hash, error } of await readPinFiles(episodeDir)) {
    const id = file.replace(/\.json$/, "");
    const problems = error ? [] : await checkSourcePin(raw);
    if (error || problems.length > 0) {
      out.push({ id, hash, sourceHash: null, changed: [], problem: error ?? `${problems[0]!.path} ${problems[0]!.message}` });
      continue;
    }
    const pin = raw as SourcePin;
    const dir = sourceDir(libraryRoot, ref.channel, pin.source);
    const link = sourceLink(libraryRoot, ref.channel, pin.source);
    if (link) {
      out.push({ id, hash, pin, sourceHash: null, changed: [], problem: linkedSource(link) });
      continue;
    }
    if (!existsSync(dir)) {
      out.push({ id, hash, pin, sourceHash: null, changed: [], problem: `${sourceLabel(pin.source)} no longer exists` });
      continue;
    }
    try {
      const { state, changed } = await lookAtPin(pin, dir);
      out.push({ id, hash, pin, sourceHash: state.hash, changed });
    } catch (e) {
      out.push({ id, hash, pin, sourceHash: null, changed: [], problem: `cannot be checked: ${message(e)}` });
    }
  }
  return out;
}

/** Every pin of the episode and what changed in its source. Read-only. */
export async function verifyPins(
  libraryRoot: string, ref: EpisodeRef, episodeDir: string,
): Promise<{ id: string; source?: SourceRef; changed: PinChange[]; problem?: string }[]> {
  return (await describePins(libraryRoot, ref, episodeDir)).map(({ id, pin, changed, problem }) => ({
    id, ...(pin ? { source: pin.source } : {}), changed, ...(problem !== undefined ? { problem } : {}),
  }));
}

/** Inventory a source and write a new pin. */
export async function addPin(
  libraryRoot: string, ref: EpisodeRef, episodeDir: string, pipeline: ResolvedPipeline,
  input: { id: string; source: SourceRef; usedBy: string[]; paths?: string[]; now: Date } & Pick<PinGuards, "by" | "expectedSource">,
): Promise<{ ok: true; pin: SourcePin } | { ok: false; refusal: PinRefusal }> {
  if (!PIN_ID.test(input.id)) {
    return { ok: false, refusal: { code: "invalid-pin", message: `pin id "${input.id}" is not a plain name` } };
  }
  if (input.source.kind === "episode" && input.source.series === ref.series && input.source.episode === ref.episode) {
    return { ok: false, refusal: { code: "self-pin", message: `an episode cannot pin itself` } };
  }
  const known = new Set(pipeline.stages.map((s) => s.definition.id));
  const unknown = input.usedBy.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    return { ok: false, refusal: { code: "unknown-stage", message: `not stages of this pipeline: ${unknown.join(", ")}` } };
  }
  const dir = sourceDir(libraryRoot, ref.channel, input.source);
  const link = sourceLink(libraryRoot, ref.channel, input.source);
  if (link) return { ok: false, refusal: { code: "linked-source", message: linkedSource(link) } };
  if (!existsSync(dir)) {
    return { ok: false, refusal: { code: "unknown-source", message: `${sourceLabel(input.source)} does not exist at ${dir}` } };
  }
  const file = join(episodeDir, PINS_DIR, `${input.id}.json`);
  if (existsSync(file)) {
    return { ok: false, refusal: { code: "pin-exists", message: `pin "${input.id}" already exists: renew it instead` } };
  }
  const absent = (input.paths ?? []).find((path) => !existsSync(join(dir, path)));
  if (absent !== undefined) {
    return { ok: false, refusal: { code: "invalid-pin", message: `${sourceLabel(input.source)} holds no "${absent}"` } };
  }
  const moved = await sourceMoved(dir, input.source, input.expectedSource);
  if (moved) return { ok: false, refusal: moved };
  let files;
  try {
    files = await inventory(dir, input.paths);
  } catch (e) {
    return { ok: false, refusal: { code: "invalid-pin", message: `${sourceLabel(input.source)} cannot be inventoried: ${message(e)}` } };
  }
  const pin = {
    apiVersion: "studio.video/v1alpha1", kind: "SourcePin", id: input.id, source: input.source,
    ...(input.paths && input.paths.length > 0 ? { paths: input.paths } : {}),
    usedBy: input.usedBy, pinnedAt: input.now.toISOString(), files,
  } as SourcePin;
  const problems = await checkSourcePin(pin);
  if (problems.length > 0) {
    return { ok: false, refusal: { code: "invalid-pin", message: `${problems[0]!.path} ${problems[0]!.message}` } };
  }
  // Hashing a source takes a while: what is pinned is what was shown, or nothing.
  const since = await sourceMoved(dir, input.source, input.expectedSource);
  if (since) return { ok: false, refusal: since };
  const refusal = await putPin(episodeDir, input.id, pin, null, input.by);
  return refusal ? { ok: false, refusal } : { ok: true, pin };
}

/** Accept a source's current version: rewrite the inventory and record which stages must be redone. */
export async function renewPin(
  libraryRoot: string, ref: EpisodeRef, episodeDir: string, pipeline: ResolvedPipeline,
  input: { id: string; actor: PinActor; now: Date } & PinGuards,
): Promise<{ ok: true; changed: PinChange[]; affected: string[] } | { ok: false; refusal: PinRefusal }> {
  if (!PIN_ID.test(input.id)) {
    return { ok: false, refusal: { code: "invalid-pin", message: `pin id "${input.id}" is not a plain name` } };
  }
  const file = join(episodeDir, PINS_DIR, `${input.id}.json`);
  if (!existsSync(file)) return { ok: false, refusal: { code: "unknown-pin", message: `no pin "${input.id}"` } };
  let raw: unknown;
  let read: Buffer;
  try {
    read = await readFile(file);
    if (input.expectedHash !== undefined && hashOf(read) !== input.expectedHash) return { ok: false, refusal: historyRefusal(input.id, "stale") };
    raw = JSON.parse(read.toString("utf-8"));
  } catch (e) {
    return { ok: false, refusal: { code: "invalid-pin", message: e instanceof Error ? e.message : String(e) } };
  }
  const problems = await checkSourcePin(raw);
  if (problems.length > 0) {
    return { ok: false, refusal: { code: "invalid-pin", message: `${problems[0]!.path} ${problems[0]!.message}` } };
  }
  const pin = raw as SourcePin;
  const dir = sourceDir(libraryRoot, ref.channel, pin.source);
  const link = sourceLink(libraryRoot, ref.channel, pin.source);
  if (link) return { ok: false, refusal: { code: "linked-source", message: linkedSource(link) } };
  if (!existsSync(dir)) {
    return { ok: false, refusal: { code: "unknown-source", message: `${sourceLabel(pin.source)} does not exist at ${dir}` } };
  }
  const moved = await sourceMoved(dir, pin.source, input.expectedSource);
  if (moved) return { ok: false, refusal: moved };
  let changed;
  let files;
  try {
    ({ changed } = await verifyPin(pin, dir));
    files = await inventory(dir, pin.paths);
  } catch (e) {
    return { ok: false, refusal: { code: "invalid-pin", message: `${sourceLabel(pin.source)} cannot be inventoried: ${message(e)}` } };
  }
  const since = await sourceMoved(dir, pin.source, input.expectedSource);
  if (since) return { ok: false, refusal: since };
  // Nothing to accept: rewriting the pin would only move pinnedAt, and a moved
  // pin reads as a changed input to everything compiled from it (avg-d5h).
  if (changed.length === 0) return { ok: true, changed, affected: [] };
  const affected = affectedBy(pipeline, pin.usedBy, ref);
  const refusal = await putPin(episodeDir, input.id, { ...pin, pinnedAt: input.now.toISOString(), files }, read, input.by);
  if (refusal) return { ok: false, refusal };
  // Only once it is done: a renewal refused leaves the stages as they were. If the record cannot land, the pin gets
  // its old inventory back and the change stays visible: none is accepted that nobody is told to redo.
  if (!(await markReaders(episodeDir, ref, input, affected, { changed }))) {
    await putBack(episodeDir, input.id, read, input.by);
    return { ok: false, refusal: { code: "journal-unwritable", message: `the journal cannot be written: pin "${pin.id}" was not renewed` } };
  }
  return { ok: true, changed, affected };
}

/** Say in the journal which stages a pin's change leaves to be done again. Whether it was said; nothing to say is said. */
async function markReaders(
  episodeDir: string, ref: EpisodeRef, { id, actor, by }: { id: string; actor: PinActor; by?: ChangeBy }, affected: string[], what: { changed: PinChange[] } | { removed: true },
): Promise<boolean> {
  if (affected.length === 0) return true;
  const trigger = `pin:${id}`;
  return (await appendJournalEvent(episodeDir, {
    type: "staleness-marked", actor, episode: ref,
    data: { stageId: trigger, trigger, affected: affected.map((stageId) => ({ stageId, path: [trigger, stageId] })), ...what },
    ...(by?.correlationId !== undefined ? { correlationId: by.correlationId } : {}),
  })) !== null;
}

/** Give a pin back the file it had, after a change of it that could not be said. */
async function putBack(episodeDir: string, id: string, read: Buffer, by: ChangeBy | undefined): Promise<void> {
  const path = `${PINS_DIR}/${id}.json`;
  if (by) await placeOutputs(episodeDir, [{ path, content: read }], patient(by));
  else await writeAtomically(episodeDir, path, read.toString("utf-8"));
}

/**
 * Take a pin away (ADR-0099). The stages that read the source are to be done
 * again, as when its new version is accepted: what they were made from is no
 * longer the episode's, and a pin on a source that moved must not end as if
 * nothing had. A pin that cannot be read says no reader: every stage is.
 */
export async function removePin(
  ref: EpisodeRef, episodeDir: string, pipeline: ResolvedPipeline,
  input: { id: string; actor: PinActor; by: ChangeBy } & Pick<PinGuards, "expectedHash">,
): Promise<{ ok: true; affected: string[] } | { ok: false; refusal: PinRefusal }> {
  if (!PIN_ID.test(input.id)) {
    return { ok: false, refusal: { code: "invalid-pin", message: `pin id "${input.id}" is not a plain name` } };
  }
  const path = `${PINS_DIR}/${input.id}.json`;
  let read: Buffer;
  try {
    read = await readFile(join(episodeDir, path));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, refusal: { code: "unknown-pin", message: `no pin "${input.id}"` } };
    return { ok: false, refusal: historyRefusal(input.id, "not-a-file") };
  }
  if (input.expectedHash !== undefined && hashOf(read) !== input.expectedHash) return { ok: false, refusal: historyRefusal(input.id, "stale") };
  let pin: SourcePin | null = null;
  try {
    const raw: unknown = JSON.parse(read.toString("utf-8"));
    if ((await checkSourcePin(raw)).length === 0) pin = raw as SourcePin;
  } catch { /* its readers are not known: every stage is one */ }
  if (input.id === STYLE_PIN_ID || pin?.source.kind === "style") {
    return { ok: false, refusal: { code: "style-pin", message: `pin "${input.id}" is on the style the unit reads: it is kept by the style, and goes with it` } };
  }
  const affected = pin ? affectedBy(pipeline, pin.usedBy, ref) : pipeline.stages.map((s) => s.definition.id);
  try {
    // Only the pin that was read: one renewed since, whoever waited for the file, is another.
    await placeOutputs(episodeDir, [], patient(input.by), { remove: [{ path, expected: hashOf(read).slice(0, 16) }] });
  } catch (e) {
    if (!(e instanceof OutputRefused) || e.refusal.outcome === "failed") throw e;
    return { ok: false, refusal: historyRefusal(input.id, e.refusal.outcome) };
  }
  // Once it is gone, as for a renewal; and it does not go without the stages that read it being told.
  if (!(await markReaders(episodeDir, ref, input, affected, { removed: true }))) {
    await putBack(episodeDir, input.id, read, input.by);
    return { ok: false, refusal: { code: "journal-unwritable", message: `the journal cannot be written: pin "${input.id}" was not removed` } };
  }
  return { ok: true, affected };
}
