// ---------------------------------------------------------------------------
// The sections of an episode, each rendered to a file of its own (ADR-0117)
// ---------------------------------------------------------------------------
// An episode is to its cut what a scene is to its shots, and its sections are
// the shots. `output/sections/<id>.mp4` is a section's picture, a file of the
// episode as any other: in its history, and put there as what a tool makes is
// (ADR-0088). What it was made from is the engine's to record, in
// `.cut/sections/`. `readSections` says of each whether its file still is what
// would be drawn, and why not; `renderSections` draws those that are asked for
// and are not.
//
// Both read the timeline a render of the episode would use, and what holds
// that render holds this one (episode-render.ts). What draws is this machine:
// nothing here can start one that is paid for.
//
// A record is of bytes: `<id>~<their hash>.json`, written before the file they
// are is put in place. So the file that is there, whichever it is, has the
// record of what it was made from, or has none: a render stopped anywhere, or
// undone, leaves a file and a record that agree. What is being tried is written
// before it is (`<id>~attempt.json`), so that one cut short is told. An id has
// no `~`. Only the engine writes there (contracts engine-records.mjs), and
// through no link.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { drawingCodeHash, EditTimelineSchema, NoBrowserError, type EditTimeline } from "@av/remotion-composer";
import { isCacheMarked, markCache } from "@studio/contracts/src/cache-mark.mjs";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { citedInCut } from "@studio/contracts/src/cited-by-cut.mjs";
import { SECTION_RECORDS_DIR, SECTIONS_DIR, SECTIONS_HELD, sectionsHold } from "@studio/contracts/src/engine-records.mjs";
import { engineFolder, makeEngineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { FilesBusyError, isNameHeld, withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { requireNotSentBack } from "@studio/contracts/src/spec-hold.mjs";
import { newStepId, placeOutputs, whereUnitIs, withStaging, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import type { BuildOptions } from "./edit-timeline-builder.js";
import { decideEditTimeline, requireRenderable, TimelineBuildError, type EpisodeRenderOptions, type TimelineDecision } from "./episode-render.js";
import { MOST_MEDIA_BYTES } from "@studio/film";
import { hashAsItReads } from "./file-hash.js";
import { renderCacheOf, requireSameCache } from "./render-cache.js";
import { defaultRenderConcurrency, renderBrowsers, renderSegmentFrames } from "./render-concurrency.js";
import { isSpecDriven, loadEpisode, sharedRootsOf } from "./series-compile.js";
import { openStretchDrawer, wrongPicture, type DrawOptions } from "./section-draw.js";
import { madeFrom, MOST_NAME, ownSound, partsOf, whyStale, type MadeFrom, type MadeUnder, type Part, type PartInputs, type SectionReason } from "./section-parts.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export { partsOf, type Part, type SectionReason, type SectionReasonCode } from "./section-parts.js";

/** What a record is, and how what it says is compared: another is of another engine, and stands for nothing here. */
const API_VERSION = "studio.video/v1alpha1";
const FORMAT = 1;
const FOLDER = SECTIONS_DIR.split("/");
const RECORDS = SECTION_RECORDS_DIR.split("/");
/** A record is small: what is larger is none. */
const MOST_RECORD = 16 * 1024 * 1024;

const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const serialize = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
const said = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Why a render failed, as it is kept and answered: what the program said and not how it was called, and no place of this machine's. */
const saidOf = (error: unknown, places: readonly string[]) => {
  const plain = places.reduce((text, place) => text.replaceAll(`${place}${sep}`, "").replaceAll(place, "the episode"), said(error)).replace(/Command failed: [^\n]*(?:\n|$)/g, "").trim();
  return (plain || "a program it is drawn with ended with an error, and said nothing").slice(0, 1000);
};

type EpisodeRef = BuildOptions["episodeRef"];
interface By { origin: "human" | "agent"; run: string }

interface SectionRecord {
  apiVersion: typeof API_VERSION;
  kind: "SectionRender";
  format: typeof FORMAT;
  section: string;
  file: { path: string; bytes: number; hash: string };
  createdAt: string;
  by: By;
  /** Where the section was in the episode when it was drawn: said, and compared with nothing. */
  place: { from: number; duration: number; fps: number };
  /** The file it took the place of, and how many frames that had when a record said it; null for the first. What a cut cites by name is then this one, and may be as long no more. */
  replaces: { hash: string; frames: number | null } | null;
  madeFrom: MadeFrom;
  madeUnder: MadeUnder;
}

interface Attempt {
  apiVersion: typeof API_VERSION;
  kind: "SectionAttempt";
  section: string;
  startedAt: string;
  by: By;
  pid: number;
  host: string;
  /** What it was asked to make, as one hash. */
  makes: string;
  failed: { at: string; message: string } | null;
}

export type SectionState = "current" | "stale" | "failed" | "missing";

export interface SectionStatus {
  id: string;
  title: string | null;
  /** Its place in the episode now, in frames; null of one whose episode has no timeline now. */
  from: number | null;
  duration: number | null;
  state: SectionState;
  /** One is being made now: `state` is of the file that is there. */
  rendering: boolean;
  /** Why it is not `current`; none when it is. */
  reasons: SectionReason[];
  /** The file at its name, when it is a file: a cut cites `path`. `madeAt` and `by` are null when no record says them. */
  file: { path: string; bytes: number; hash: string; frames: number | null; madeAt: string | null; by: "human" | "agent" | null } | null;
  /** Whether a clip of the episode's cut cites its file, there or not; null when the cut is there and cannot be read. */
  citedByCut: boolean | null;
  /** The items whose kit plays a sound of its own: it is in no file, and on no track of the timeline. */
  ownSound: { item: string; kit: string }[];
}

export interface EpisodeSections {
  unit: string;
  fps: number | null;
  width: number | null;
  height: number | null;
  durationInFrames: number | null;
  sections: SectionStatus[];
  /** Files of sections the episode has no more: a person may free them. */
  leftOver: { path: string; bytes: number; citedByCut: boolean | null }[];
  /** Why the episode has no timeline now; none when it has one. */
  problems: { code: string; message: string; path: string | null }[];
}

const nameOf = (id: string) => `${SECTIONS_DIR}/${id}.mp4`;
/** The record of the bytes of `hash`, as a section's file. */
const recordName = (id: string, hash: string) => `${id}~${hash.slice("sha256:".length, "sha256:".length + 16)}.json`;
const attemptName = (id: string) => `${id}~attempt.json`;
const keyOf = ({ channel, series, episode }: EpisodeRef) => `${channel}/${series}/${episode}`;
/** The name by which one process at a time makes an episode's sections. */
const holdOf = (dir: string) => sectionsHold(realpathSync(dir));

// ── What there is ───────────────────────────────────────────────────────────

/** A JSON file of the folder, when it is a file of its own; undefined when nothing is there, null when it cannot be used. */
function readDoc(file: string): Record<string, unknown> | null | undefined {
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile() || stat.size > MOST_RECORD) return null;
    const doc: unknown = JSON.parse(readHeldTextSync("record", file));
    return typeof doc === "object" && doc !== null && !Array.isArray(doc) ? doc as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isHash = (value: unknown): value is string => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);

/** A record as this engine writes one, of `id`: anything short of it says nothing. */
function asRecord(doc: Record<string, unknown> | null | undefined, id: string): SectionRecord | null {
  if (!doc || doc.apiVersion !== API_VERSION || doc.kind !== "SectionRender" || doc.format !== FORMAT || doc.section !== id) return null;
  const { file, madeFrom: from, madeUnder: under, by, place } = doc;
  if (!isObject(file) || !isHash(file.hash) || !isObject(by) || !isObject(place) || typeof doc.createdAt !== "string" || !isObject(under) || !isObject(from)) return null;
  if (!isObject(from.format) || !isObject(from.kits) || typeof from.frames !== "number" || typeof from.engine !== "string") return null;
  if (![from.items, from.media, from.narration].every((list) => Array.isArray(list) && list.every(isObject))) return null;
  return doc as unknown as SectionRecord;
}

function asAttempt(doc: Record<string, unknown> | null | undefined, id: string): Attempt | null {
  if (!doc || doc.apiVersion !== API_VERSION || doc.kind !== "SectionAttempt" || doc.section !== id) return null;
  if (typeof doc.makes !== "string" || typeof doc.pid !== "number" || typeof doc.host !== "string" || typeof doc.startedAt !== "string") return null;
  return doc.failed === null || (isObject(doc.failed) && typeof doc.failed.message === "string") ? doc as unknown as Attempt : null;
}

interface Found {
  /** The file at the section's name: its bytes, or why it is none. */
  file: { bytes: number; hash: string } | { wrong: string } | null;
  /** The record that names those bytes. */
  record: SectionRecord | null;
  /** Whether the section was rendered to another file, which is not the one there. */
  otherRecord: boolean;
  attempt: Attempt | null;
}

const NOTHING: Found = { file: null, record: null, otherRecord: false, attempt: null };

const inGiB = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

/** Whether a record of the section says that its file has `bytes`. */
const isRecordedSize = (records: string | null, id: string, bytes: number): boolean => records !== null && readdirSync(records)
  .some((name) => name.startsWith(`${id}~`) && name !== attemptName(id) && asRecord(readDoc(join(records, name)), id)?.file.bytes === bytes);

/**
 * What there is of a section. A file is read to its end only when it has an end:
 * one over what is read of a media file is not, unless a record says that the
 * engine made one as long. `onlyMade`: for who asks nothing but whether it is
 * the one that was made, none of another length than a record's is read at all.
 */
async function look(folder: string | null, records: string | null, id: string, onlyMade = false): Promise<Found> {
  const attempt = records === null ? null : asAttempt(readDoc(join(records, attemptName(id))), id);
  const none = { record: null, otherRecord: false, attempt };
  const at = folder === null ? null : join(folder, `${id}.mp4`);
  const stat = at === null ? undefined : lstatSync(at, { throwIfNoEntry: false });
  const others = () => records !== null && readdirSync(records).some((name) => name.startsWith(`${id}~`) && name !== attemptName(id));
  if (at === null || !stat) return { file: null, ...none, otherRecord: others() };
  if (!stat.isFile()) return { file: { wrong: "what is at its name is a link, a folder or a device, and no file of its own" }, ...none };
  if ((onlyMade || stat.size > MOST_MEDIA_BYTES) && !isRecordedSize(records, id, stat.size)) {
    const otherRecord = others();
    return { file: { wrong: stat.size > MOST_MEDIA_BYTES ? `its file is not the one that was rendered: it is ${inGiB(stat.size)}, over the ${MOST_MEDIA_BYTES / 1024 ** 3} GiB that are read of one the engine did not make`
      : otherRecord ? "its file is not the one that was rendered: it was changed since" : "nothing that can be read says what its file was made from" }, ...none, otherRecord };
  }
  let hash: string;
  try {
    hash = await hashAsItReads(at, { maxBytes: Math.max(stat.size, MOST_MEDIA_BYTES) });
  } catch (error) {
    return { file: { wrong: `its file cannot be read (${(error as NodeJS.ErrnoException).code ?? "it was refused"})` }, ...none };
  }
  const found = records === null ? null : asRecord(readDoc(join(records, recordName(id, hash))), id);
  const record = found?.file.hash === hash ? found : null;
  return { file: { bytes: stat.size, hash }, record, otherRecord: !record && others(), attempt };
}

// ── What each would be made from now ────────────────────────────────────────

interface Now {
  decision: TimelineDecision;
  timeline: EditTimeline;
  parts: Part[];
  inputs: PartInputs;
  under: MadeUnder;
  library: { name: string; version: string; file: string; hash: string }[];
}

/** The episode as a render would take it now; throws what says why it cannot be. */
function nowOf(dir: string, options: BuildOptions): Now {
  const decision = decideEditTimeline(dir, options);
  const timeline = EditTimelineSchema.parse(decision.timeline);
  const parts = partsOf(timeline);
  const loaded = isSpecDriven(dir) ? loadEpisode(dir, options) : null;
  if (loaded && !loaded.ok) throw new TimelineBuildError(loaded.problems);
  const own = loaded?.input.kits ?? [];
  const { template } = loaded?.input ?? {};
  const theme = (template as { theme?: { id: string; version: string } } | undefined)?.theme;
  return {
    decision, timeline, parts,
    inputs: { kits: own.map(({ kit }) => kit as never), kitHashes: new Map(own.map((kit) => [`${kit.name}@${kit.version}`, kit.hash])), engine: drawingCodeHash() },
    under: { spec: timeline.derivedFrom?.spec.hash ?? null, template: template ? `${template.id}@${template.version}${theme ? ` with the theme ${theme.id}@${theme.version}` : ""}` : null },
    library: own.map(({ name, version, file, hash }) => ({ name, version, file, hash })),
  };
}

const problemsOf = (error: unknown, places: readonly string[]): EpisodeSections["problems"] => {
  if (error instanceof TimelineBuildError) return error.problems.map(({ code, message, path }) => ({ code, message, path: path ?? null }));
  return [{ code: "timeline", message: saidOf(error, places), path: null }];
};

/** What the files a part names are, on the disk, against what its timeline says: those that are other files, or none. `maxBytes`: one that is larger is not read, and is another. */
async function otherFiles(dir: string, from: MadeFrom, maxBytes = Infinity): Promise<SectionReason[]> {
  const roots = [dir, ...sharedRootsOf(dir)].map((root) => realpathSync(root));
  const isIt = async ({ path, hash }: { path: string; hash: string }) => {
    try {
      const real = realpathSync(resolve(dir, path));
      const inside = roots.some((root) => { const below = relative(root, real); return below !== "" && below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below); });
      return inside && statSync(real).isFile() && await hashAsItReads(real, { maxBytes }) === hash;
    } catch {
      return false;
    }
  };
  const reasons: SectionReason[] = [];
  for (const [code, files, what] of [["picture", from.media, "the picture or clip"], ["narration", from.narration, "the narration"]] as const) {
    for (const path of new Set(files.map((file) => file.path))) {
      if (!(await isIt(files.find((file) => file.path === path)!))) reasons.push({ code, message: `${what} ${path} is not the file the episode's timeline names, or is not there` });
    }
  }
  return reasons;
}

/** Whether a part is being made: begun, and the episode's sections are held. The same is asked before a render, so that one is refused only while this says so. */
const isUnderWay = (attempt: Attempt | null, held: boolean) => attempt !== null && attempt.failed === null && held;

function failureOf(attempt: Attempt): SectionReason {
  return attempt.failed
    ? { code: "error", message: `its last render failed: ${attempt.failed.message}` }
    : { code: "interrupted", message: `its last render, begun ${attempt.startedAt}, was cut short before its file was whole` };
}

/** Where a section stands, before its episode's cut is asked whether it has it. */
type Standing = Omit<SectionStatus, "citedByCut">;

function statusOf(id: string, found: Found, held: boolean, now: { part: Part; from: MadeFrom; under: MadeUnder; other: SectionReason[]; ownSound: SectionStatus["ownSound"] } | null): Standing {
  const { file, record, attempt } = found;
  const rendering = isUnderWay(attempt, held);
  const whole = file !== null && "hash" in file ? file : null;
  const base = {
    id, title: now?.part.title ?? null, from: now?.part.from ?? null, duration: now?.part.duration ?? null, rendering,
    file: whole && { path: nameOf(id), bytes: whole.bytes, hash: whole.hash, frames: record?.madeFrom.frames ?? null, madeAt: record?.createdAt ?? null, by: record?.by.origin ?? null },
    ownSound: now?.ownSound ?? [],
  };
  const reasons: SectionReason[] = [];
  if (file !== null && "wrong" in file) reasons.push({ code: "file", message: file.wrong });
  else if (whole && !record) {
    reasons.push(found.otherRecord
      ? { code: "file", message: "its file is not the one that was rendered: it was changed since" }
      : { code: "record", message: "nothing that can be read says what its file was made from" });
  }
  if (!now) {
    reasons.push({ code: "timeline", message: "the episode cannot be compiled as it is, so whether its file still is what would be drawn is not known" });
    return { ...base, state: file === null ? "missing" : "stale", reasons };
  }
  if (record) reasons.push(...whyStale(record.madeFrom, now.from, record.madeUnder, now.under));
  for (const reason of now.other) if (!reasons.some(({ code }) => code === reason.code)) reasons.push(reason);
  if (record && reasons.length === 0) return { ...base, state: "current", reasons };
  if (file === null) reasons.unshift({ code: "not-rendered", message: found.otherRecord ? "its file was freed, or taken away: it can be rendered again, for no money" : "it was not rendered yet" });
  // Said of what was tried only while the same would be tried again.
  if (attempt && !rendering && attempt.makes === digestOf(now.from)) return { ...base, state: "failed", reasons: [failureOf(attempt), ...reasons] };
  return { ...base, state: file === null ? "missing" : "stale", reasons };
}

const digestOf = (from: MadeFrom) => sha256(JSON.stringify(from));

/** The files at sections' names in the folder, by their sections. */
function idsIn(folder: string | null): string[] {
  if (folder === null) return [];
  return readdirSync(folder).filter((name) => name.endsWith(".mp4") && !name.startsWith(".")).map((name) => name.slice(0, -".mp4".length)).sort();
}

/** The sections of the episode at `dir` in order, each with where it stands. Reads only, and says of nothing it cannot tell that it is current. */
export async function readSections(dir: string, options: Pick<BuildOptions, "episodeRef">): Promise<EpisodeSections> {
  return (await standing(dir, options)).answer;
}

export interface StandingOptions extends Pick<BuildOptions, "episodeRef"> {
  /** Given the timeline before any file is looked at: what it throws is thrown. */
  told?: (timeline: EditTimeline) => void;
  /** Asks only which are current: no file is read that by its length is none the engine made, nor a media file over what is read of one. */
  onlyCurrent?: boolean;
}

/** The same, with the timeline they were told by: null when the episode has none now. `rebuilt`: why it is not the stored one; `warnings`: what was said as it was decided. */
export async function standing(dir: string, { told, onlyCurrent = false, ...options }: StandingOptions): Promise<{ answer: EpisodeSections; timeline: EditTimeline | null; rebuilt: string | null; warnings: string[] }> {
  const { root } = whereUnitIs(dir);
  const held = await isNameHeld(root, holdOf(dir), Date.now, SECTIONS_HELD);
  let now: Now | null = null;
  let problems: EpisodeSections["problems"] = [];
  try {
    now = nowOf(dir, options);
  } catch (error) {
    problems = problemsOf(error, [dir, realpathSync(dir), root]);
  }
  if (now) told?.(now.timeline);
  // Nothing is read through a link: whatever one leads to is no section's file, and no record.
  let linked: string | null = null;
  const own = (names: string[]) => engineFolder(dir, ...names).catch((error: unknown) => {
    linked = said(error);
    return null;
  });
  const [folder, kept] = [await own(FOLDER), await own(RECORDS)];
  // Records this engine may not have written say nothing: of each file it is then not known what it was made from.
  const records = kept !== null && await isCacheMarked(dir) ? kept : null;
  const refused: Found | null = linked === null ? null : { file: { wrong: linked }, record: null, otherRecord: false, attempt: null };
  const lookAt = async (id: string): Promise<Found> => refused ?? look(folder, records, id, onlyCurrent)
    .catch((error: NodeJS.ErrnoException) => ({ file: { wrong: `its file cannot be looked at (${error.code ?? "it was refused"})` }, record: null, otherRecord: false, attempt: null }));
  const there = idsIn(folder);
  const answer = { unit: keyOf(options.episodeRef), problems };
  const isCited = await citedInCut(dir);
  const cited = async <T>(one: T, path: string): Promise<T & { citedByCut: boolean | null }> => ({ ...one, citedByCut: isCited && await isCited(path) });
  const ofCut = (all: Standing[]): Promise<SectionStatus[]> => Promise.all(all.map((one) => cited(one, nameOf(one.id))));
  if (!now) {
    const found = await Promise.all(there.map(async (id) => ({ id, found: await lookAt(id) })));
    found.sort((a, b) => (a.found.record?.place.from ?? Infinity) - (b.found.record?.place.from ?? Infinity));
    return { timeline: null, rebuilt: null, warnings: [], answer: { ...answer, fps: null, width: null, height: null, durationInFrames: null, sections: await ofCut(found.map(({ id, found: one }) => statusOf(id, one, held, null))), leftOver: [] } };
  }
  const { timeline, parts, inputs, under } = now;
  const sections: Standing[] = [];
  for (const part of parts) {
    const place = { id: part.id, title: part.title, from: part.from, duration: part.duration };
    if (part.refused) {
      // What is at its name is said: a file may be there from before the two had one name.
      const { state, file, rendering } = statusOf(part.id, part.id.length > MOST_NAME ? NOTHING : await lookAt(part.id), held, null);
      sections.push({ ...place, state, file, rendering, ownSound: [], reasons: [{ code: "name", message: part.refused }] });
      continue;
    }
    let from: MadeFrom;
    try {
      from = madeFrom(timeline, part, inputs);
    } catch (error) {
      sections.push({ ...statusOf(part.id, await lookAt(part.id), held, null), ...place, reasons: [{ code: "timeline", message: `what it would be made from cannot be told: ${saidOf(error, [dir, realpathSync(dir), root])}` }] });
      continue;
    }
    sections.push(statusOf(part.id, await lookAt(part.id), held, { part, from, under, other: await otherFiles(dir, from, onlyCurrent ? MOST_MEDIA_BYTES : Infinity), ownSound: ownSound(timeline, part, inputs.kits) }));
  }
  const ids = new Set(parts.map((part) => part.id));
  return { timeline, rebuilt: now.decision.rebuilt, warnings: now.decision.warnings, answer: {
    ...answer, fps: timeline.fps, width: timeline.resolution.width, height: timeline.resolution.height, durationInFrames: timeline.durationInFrames, sections: await ofCut(sections),
    leftOver: await Promise.all(there.filter((id) => !ids.has(id)).map((id) => cited({ path: nameOf(id), bytes: lstatSync(join(folder!, `${id}.mp4`), { throwIfNoEntry: false })?.size ?? 0 }, nameOf(id)))),
  } };
}

/** What `of` answers, or null where it is refused: what is not to be read is as if it were not there. */
function readable<T>(of: () => T): T | null {
  try {
    return of();
  } catch {
    return null;
  }
}

// ── Making them ─────────────────────────────────────────────────────────────

/** Another process makes sections of the same episode: nothing was begun. */
export class SectionsBusy extends FilesBusyError {
  constructor(unit: string) {
    super(`sections of ${unit} are being rendered already: nothing was started. Ask again once that has ended`);
    this.name = "SectionsBusy";
  }
}

/** A section was asked for that the episode does not have: nothing was begun. */
export class NoSuchSection extends Error {
  readonly code = "no-such-section";
  constructor(readonly asked: string[], readonly has: string[]) {
    super(`the episode has no section ${asked.map((id) => `"${id}"`).join(", ")}: it has ${has.join(", ")}. Nothing was rendered`);
    this.name = "NoSuchSection";
  }
}

export interface RenderSectionsOptions extends Pick<BuildOptions, "episodeRef">, Pick<EpisodeRenderOptions, "operatorKey" | "env" | "signal"> {
  /** Those to render, by name; every one that is not current by default. */
  sections?: readonly string[];
  /** Draw those that are current too. */
  force?: boolean;
  /** Who asked, and the run it is part of. */
  by?: ChangeBy;
  /** How far the whole of it is (0 to 1), and which one is being drawn. */
  onProgress?: (progress: number, section: string) => void;
  /** What draws the segments; the composer by default. */
  open?: DrawOptions["open"];
}

export interface RenderedSections {
  rendered: { id: string; path: string; bytes: number; frames: number; seconds: number }[];
  /** Current already: not drawn again. */
  kept: string[];
  /** `refusal`: of one that was not drawn for want of what draws it, the code, and what is beside it. */
  failed: { id: string; message: string; refusal?: { code: string; why: string } }[];
  warnings: string[];
}

/**
 * Render sections of the episode at `dir`, those that are not current, each
 * put in place as it is whole. One that fails leaves its old file and record
 * as they were, is said, and does not stop the others. A stop is thrown, and
 * leaves those already in place.
 *
 * Held against every other process that makes this episode's sections. The
 * caller serialises it with the episode's render, which starts from the same
 * files.
 */
export async function renderSections(dir: string, options: RenderSectionsOptions): Promise<RenderedSections> {
  const { episodeRef, signal } = options;
  const { root } = whereUnitIs(dir);
  requireNotSentBack(dir, episodeRef);
  return withNameHeld(root, holdOf(dir), async () => {
    const now = nowOf(dir, { episodeRef });
    const { timeline, parts, inputs, under, library } = now;
    const asked = options.sections ? [...new Set(options.sections)] : parts.map((part) => part.id);
    const unknown = asked.filter((id) => !parts.some((part) => part.id === id));
    if (unknown.length > 0) throw new NoSuchSection(unknown, parts.map((part) => part.id));
    const status = new Map((await readSections(dir, { episodeRef })).sections.map((section) => [section.id, section]));
    const result: RenderedSections = { rendered: [], kept: [], failed: [], warnings: [...now.decision.warnings] };
    result.failed.push(...parts.filter((part) => part.refused && asked.includes(part.id)).map(({ id, refused }) => ({ id, message: refused! })));
    const due = parts.filter((part) => !part.refused && asked.includes(part.id) && (options.force || status.get(part.id)?.state !== "current"));
    result.kept = asked.filter((id) => !due.some((part) => part.id === id) && !result.failed.some((failed) => failed.id === id));
    if (due.length === 0) return result;
    // Asked only of what is to be drawn: sections that are current are answered whatever holds a new one.
    result.warnings.push(...requireRenderable(dir, options, now.decision));
    // What is kept there from before it was guarded goes first, and the records with it: none of it was believed above.
    await markCache(root, dir);

    const by: By = { origin: options.by?.origin ?? "agent", run: options.by?.correlationId ?? newStepId() };
    const env = options.env ?? process.env;
    const concurrency = defaultRenderConcurrency(env);
    const total = due.reduce((sum, part) => sum + part.duration, 0);
    let before = 0;
    return withStaging(dir, async (staging) => {
      // Both asked for before anything is drawn: neither is a link, nor gone through one.
      const records = await makeEngineFolder(dir, ...RECORDS);
      await makeEngineFolder(dir, ...FOLDER);
      // The segments drawn for the sections, and the render's, which are read: neither through a link.
      const cacheDir = renderCacheOf(dir, "sections");
      const renderCache = readable(() => renderCacheOf(dir));
      const drawer = openStretchDrawer({
        timeline, assetRoot: dir, sharedRoots: sharedRootsOf(dir), kits: library, renderCache, cacheDir,
        step: renderSegmentFrames({ fps: timeline.fps, env }) ?? timeline.fps, concurrency, browsers: renderBrowsers({ concurrency, env }), ...(options.open ? { open: options.open } : {}),
      });
      /** The engine's own notes, made in `.making` and given their names in one go: by a look at the library taken for it, through no link. */
      const note = async (files: { name: string; temporary: string }[], away: string[] = []) => {
        await engineFolder(dir, ...RECORDS);
        await inOneGo(root, () => {
          for (const { name, temporary } of files) putMade(temporary, join(records, name), { own: "sections" });
          for (const name of away) takeAway(join(records, name), { own: "sections" });
        });
      };
      /** The file, put in place as what any tool makes is: what it replaces is kept, and the journal says who asked. */
      const place = async (id: string, temporary: string) => {
        const folder = await engineFolder(dir, ...FOLDER);
        const there = lstatSync(join(folder ?? "", `${id}.mp4`), { throwIfNoEntry: false });
        if (there && !there.isFile()) throw new Error(`what is at ${nameOf(id)} is a link, a folder or a device: nothing is written there. Take it away, and render the section again`);
        await placeOutputs(dir, [{ path: nameOf(id), temporary }], { ...options.by, correlationId: by.run });
      };
      const stage = (name: string, doc: unknown) => {
        const temporary = join(staging, name);
        writeFileSync(temporary, serialize(doc));
        return temporary;
      };
      try {
        for (const part of due) {
          signal?.throwIfAborted();
          const { id } = part;
          const started = Date.now();
          let from: MadeFrom;
          try {
            from = madeFrom(timeline, part, inputs);
          } catch (error) {
            result.failed.push({ id, message: `what it is made from cannot be told: ${saidOf(error, [dir, realpathSync(dir), root])}` });
            continue;
          }
          const attempt: Attempt = {
            apiVersion: API_VERSION, kind: "SectionAttempt", section: id, startedAt: new Date().toISOString(), by, pid: process.pid, host: hostname(), makes: digestOf(from), failed: null,
          };
          options.onProgress?.(before / total, id);
          try {
            await note([{ name: attemptName(id), temporary: stage("attempt.json", attempt) }]);
            const made = join(staging, "section.mp4");
            await drawer.draw(part, made, join(staging, `draw-${parts.indexOf(part)}`), (p) => options.onProgress?.((before + p * part.duration) / total, id), signal);
            // The render's is read too: what is there by a link is not the render's.
            requireSameCache(dir, "sections");
            if (renderCache !== null) requireSameCache(dir);
            const wrong = await wrongPicture(made, timeline, part);
            if (wrong) throw new Error(`what was drawn is not the section: ${wrong}`);
            // Drawn from the files the timeline names, as they were read: one changed meanwhile may be in it or not.
            const other = await otherFiles(dir, from);
            if (other.length > 0) throw new Error(`the episode changed while it was drawn: ${other.map((reason) => reason.message).join("; ")}. Render it again`);
            signal?.throwIfAborted();
            const old = status.get(id)?.file;
            const file = { path: nameOf(id), bytes: statSync(made).size, hash: await hashAsItReads(made) };
            const record: SectionRecord = {
              apiVersion: API_VERSION, kind: "SectionRender", format: FORMAT, section: id, file, createdAt: new Date().toISOString(), by,
              place: { from: part.from, duration: part.duration, fps: timeline.fps }, replaces: old ? { hash: old.hash, frames: old.frames } : null, madeFrom: from, madeUnder: under,
            };
            // First what these bytes were made from, then the bytes: whichever file is there is told by its own.
            await note([{ name: recordName(id, file.hash), temporary: stage("record.json", record) }]);
            await place(id, made);
            await note([], [attemptName(id)]);
            result.rendered.push({ id, path: file.path, bytes: file.bytes, frames: part.duration, seconds: (Date.now() - started) / 1000 });
          } catch (error) {
            // Stopped by who asked: it did not fail, and what was there is what it was.
            if (signal?.aborted) {
              await note([], [attemptName(id)]).catch(() => undefined);
              throw signal.reason ?? error;
            }
            const message = saidOf(error, [staging, dir, realpathSync(dir)]);
            // What it had drawn goes first: on a full disk, that is the room to say why.
            for (const left of ["section.mp4", `draw-${parts.indexOf(part)}`, "whole"]) rmSync(join(staging, left), { recursive: true, force: true });
            // What cannot be written all the same leaves the attempt as it was begun, which is told as one cut short.
            await Promise.resolve().then(() => note([{ name: attemptName(id), temporary: stage("failed.json", { ...attempt, failed: { at: new Date().toISOString(), message } }) }]))
              .catch((unwritten: unknown) => result.warnings.push(`why ${id} failed could not be written beside it: ${said(unwritten)}`));
            result.failed.push({ id, message, ...(error instanceof NoBrowserError ? { refusal: { code: error.code, ...error.details } } : {}) });
          }
          before += part.duration;
        }
      } finally {
        await drawer.close();
      }
      options.onProgress?.(1, due.at(-1)!.id);
      return result;
    });
  }, () => new SectionsBusy(keyOf(episodeRef)), SECTIONS_HELD);
}
