// ---------------------------------------------------------------------------
// A unit's journal and a film's, read a page at a time (#228, #189)
// ---------------------------------------------------------------------------
//   GET …/episodes/:episode/journal   ?limit=&before=&type=&correlationId=
//   GET /api/films/:film/journal      ?limit=&before=&correlationId=
//
// The unit's route used to take `type` and `limit` only, keep the last
// `limit` lines of the whole file read and parsed at every request
// (`limit=0` was all of it), and answer `200 {events: []}` for a journal it
// could not read and for a line it could not parse. A film's history was a
// request per unit, each read whole.
//
// Both now page by event id, as a unit's session with the agent does
// (agent-session.ts): a page holds at most `limit` events (1 to 200, 50 when
// the query says none) and `earlier` names its oldest when there are older
// ones, to ask `before` with. A unit's page is in the order of its journal's
// lines, oldest first; a film's is every event of the film, its scenes and
// its shots, newest first by id, each with its unit. Both say, where the
// engine keeps what was there, what a client asks to put it back (`undo`). A
// journal is read through JournalReader, which indexes each once and reads a
// page's lines alone. A unit not in the library is 404; a journal that cannot
// be read is an error for the unit's route and is named with why in the
// film's (`unread`); the lines that are no event this version reads are
// counted (`malformed`). Answers: journal-answers.schema.json.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import { JOURNAL_PAGE_LIMIT, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { ownerOf, placeAt, realPathOf } from "@studio/contracts/src/file-place.mjs";
import { noLongerKept, revisionFile } from "@studio/contracts/src/file-revisions.mjs";
import { journalsAside } from "@studio/contracts/src/journal-aside.mjs";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { EPISODES_CONTAINER, SERIES_CONTAINER, unitLevel } from "@studio/contracts/src/layout.mjs";
import type {
  CutStepStanding, FilmJournal, FilmJournalEntry, FilmJournalQuery, JournalAside, JournalErrorCode, JournalQuery, NoLongerKept, StepElsewhere, Undo, UnitJournal,
} from "@studio/contracts/bindings/ts/journal-answers.ts";
import { CUT_HISTORY_KEPT, FilmError, cutHistory, isAgentsToTake, existingUnitDir, filmUnit, listScenes, listShots, readCut, revisionOf, sceneUnit, shotUnit, unitOf, type CutHistory } from "@studio/film";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { JournalReader, JournalReplaced, JournalUnreadable, begunAgain, type JournalEvent, type JournalIndex, type JournalLine, type ScannedLine } from "../journal/reader.js";
import { refuse as refuseInOneShape } from "../errors/index.js";
import { originOf } from "../journal/edits.js";
import { addressOf, historyFolder, isOwnLevel, journalFile, levelNamed } from "../journal/levels.js";
import type { Origin } from "@studio/contracts/bindings/ts/journal-event.ts";
import { unfinishedAmong, unfinishedOf } from "../generations/unfinished.js";

export interface JournalRouteOptions {
  /** The library the gateway serves. */
  root: string;
  /** The journals' reader; one of its own by default. */
  reader?: JournalReader;
}

type UnitParams = { channel: string; series: string; episode: string };

function refuse(reply: FastifyReply, status: number, error: JournalErrorCode, message: string, details?: Record<string, unknown>) {
  return refuseInOneShape(reply, status, error, message, details);
}

/** The query as the schema reads it: `limit` a number when it is written as one. */
export function queryOf(raw: Record<string, unknown>): Record<string, unknown> {
  const query: Record<string, unknown> = { ...raw };
  if (typeof query.limit === "string" && /^-?[0-9]+$/.test(query.limit)) query.limit = Number(query.limit);
  return query;
}

export const problems = (found: Array<{ path: string; message: string }>) =>
  ({ problems: found.map(({ path, message }) => ({ path, message })) });

/** The longest journal that is set aside, and read after. */
const MOST_KEPT = 1024 ** 3;

const segment = encodeURIComponent;

/** The unit's own routes, as `/api/channels/…/episodes/…`. */
const unitRoute = (ref: UnitRef) =>
  `/api/channels/${segment(ref.channel)}/series/${segment(ref.series)}/episodes/${segment(ref.episode)}`;

/**
 * What a client asks to put back what an event changed, where the engine
 * keeps what was there (#189): a file's earlier content kept by the gateway
 * (`file-changed` with `previous`), restored over the file as the event
 * left it, or, for one put where nothing was, taken away again; the take a stage stood on before (`take-selected` with
 * `previous`), selected while the event's take is still the one. A cut's
 * step is offered by `undoNow`, which reads where the cut stands (ADR-0112);
 * nothing for anything else. `address`: where its routes are, of a channel's or
 * a series' own files, which are no unit's.
 */
export function undoOf(ref: UnitRef, event: JournalEvent, address = unitRoute(ref)): Undo | null {
  const data = event.data as Record<string, unknown>;
  if (event.type === "file-changed") {
    if (typeof data.path !== "string") return null;
    // A file put where nothing was, made there (ADR-0088) or by a delete undone:
    // undone by taking it away again, as the entry left it. The delete keeps it
    // in turn (ADR-0084).
    if (["written", "uploaded", "restored"].includes(String(data.change)) && data.fromNothing === true && typeof data.revision === "string") {
      return {
        kind: "delete",
        method: "DELETE",
        path: `${address}/files?path=${segment(data.path)}&expectedRevision=${data.revision}`,
        body: null,
      };
    }
    if (typeof data.previous !== "string") return null;
    if (!["written", "uploaded", "restored", "deleted"].includes(String(data.change))) return null;
    // Offered only with a guard that holds: what the entry left, so that work
    // made since is refused, never overwritten.
    if (data.change !== "deleted" && typeof data.revision !== "string") return null;
    return {
      kind: "restore",
      method: "POST",
      path: `${address}/revisions/restore`,
      body: {
        path: data.path,
        id: data.previous,
        // What the entry left: its revision, or, for a delete, no file at all.
        expectedRevision: data.change === "deleted" ? null : (data.revision as string),
      },
    };
  }
  if (event.type === "take-selected") {
    // As the runtime writes it (buildTakeSelection, takes.mjs): the attempt
    // selected is the binding's, signed with it; `previous` the one before.
    const { stageId, previous } = data;
    const binding = data.binding as Record<string, unknown> | undefined;
    const attemptNumber = binding && typeof binding === "object" ? binding.attemptNumber : undefined;
    if (typeof stageId !== "string" || stageId.length === 0) return null;
    if (!Number.isSafeInteger(previous) || (previous as number) < 1) return null;
    if (!Number.isSafeInteger(attemptNumber) || (attemptNumber as number) < 1 || attemptNumber === previous) return null;
    return {
      kind: "select",
      method: "POST",
      path: `${address}/stages/${segment(stageId)}/select`,
      body: { attempt: previous as number, expected: attemptNumber as number },
    };
  }
  return null;
}

/** Where each unit's cut stands, read once for a page: its revision, whether it is held or changed outside, and its steps. */
type CutsNow = Map<string, { revision: number; outside: "held" | "changed" | null; history: CutHistory } | null>;

/**
 * The undo of a `cut-changed` entry: the cut's own (ADR-0112), offered on the
 * entry of the cut's last step alone, since a cut is taken back a step at a
 * time. It is the request `POST {unit}/cut/undo` takes, guarded by the cut's
 * revision as the page read it, at the address the unit's cut has, a film's or
 * an episode's, and offered to who may ask it: the agent has
 * its own steps alone. Any other entry of a cut says why it has none.
 */
function cutStepNow(root: string, ref: UnitRef, event: JournalEvent, cuts: CutsNow, asker: Origin): { undo: Undo | null; cutStep: CutStepStanding | null } {
  const key = unitKeyOf(ref);
  if (!cuts.has(key)) {
    try {
      const stored = readCut(root, ref);
      cuts.set(key, stored.cut ? { revision: revisionOf(stored.cut), outside: stored.outside ? (stored.outside.held ? "held" : "changed") : null, history: cutHistory(root, ref, CUT_HISTORY_KEPT) } : null);
    } catch {
      cuts.set(key, null); // not one that can be read
    }
  }
  const now = cuts.get(key) ?? null;
  const data = event.data as { change?: unknown; revision?: unknown };
  const last = now?.history.undo[0] ?? null;
  const none = (reason: CutStepStanding["reason"]) => ({ undo: null, cutStep: { reason, last: last?.revision ?? null } });
  if (data.change === "undo" || data.change === "redo") return none("not-a-step");
  if (!now) return none("not-kept");
  if (now.outside === "held") return none("held");
  if (now.outside === "changed") return none("changed-outside");
  // A change kept from outside the tools keeps the revision its file had: told from a write of the same number by who made the step.
  const is = (step: { revision: number; by: string }) => step.revision === data.revision && (step.by === "outside") === (data.change === "accept");
  if (last && is(last)) {
    if (asker === "agent" && !isAgentsToTake("undo", last)) return none("persons");
    return {
      undo: { kind: "cut-undo", method: "POST", path: `${unitLevel(root, ref) === "episode" ? unitRoute(ref) : `/api/films/${segment(ref.channel)}/units/${segment(ref.series)}/${segment(ref.episode)}`}/cut/undo`, body: { expectedRevision: now.revision } },
      cutStep: null,
    };
  }
  const back = now.history.redo.find(is);
  if (back) return { undo: null, cutStep: { reason: "taken-back", last: last?.revision ?? null, ...(back.takenBackBy ? { takenBackBy: back.takenBackBy } : {}) } };
  return none(now.history.undo.some(is) ? "earlier" : "not-kept");
}

/**
 * The undo of an event, unless it is of a file whose path goes through a link
 * now, or is one: what it would write or delete is another file, the link's
 * (ADR-0090). A file changed through the gateway by a link is said by its own
 * path, so none that was not made a link since has one.
 *
 * Nor has one whose earlier content is no longer kept (ADR-0094): that is
 * said in its place, so that a history shows why it cannot be undone rather
 * than offer what would be refused. A record that only the engine writes, which
 * a line of before it was one may say, is put back by nobody.
 */
async function undoNow(root: string, ref: UnitRef, event: JournalEvent, asker: Origin, cuts: CutsNow = new Map()): Promise<{ undo: Undo | null; noLongerKept: NoLongerKept | null; cutStep: CutStepStanding | null }> {
  if (event.type === "cut-changed") return { noLongerKept: null, ...cutStepNow(root, ref, event, cuts, asker) };
  const undo = undoOf(ref, event, addressOf(root, ref));
  const as = (now: Undo | null) => ({ undo: now, noLongerKept: null, cutStep: null });
  if (!undo || event.type !== "file-changed") return as(undo);
  const folder = historyFolder(root, ref);
  if (!folder) return as(undo);
  // A level's own files alone are its to put back, whatever a line says.
  if (isOwnLevel(levelNamed(root, ref)) && (await ownerOf(root, folder, String((event.data as { path?: unknown }).path)))?.dir !== resolve(folder)) return as(null);
  const unit = await realPathOf(folder);
  const file = join(unit, String((event.data as { path?: unknown }).path));
  if ((await realPathOf(file)) !== file || engineRecordAt(file.split(sep)) !== null) return as(null);
  if (undo.kind !== "restore") return as(undo);
  const { id } = undo.body;
  try {
    const store = (await placeAt(root, unit, file))?.store ?? [];
    if (store.length === 0 || (await revisionFile(store, id))) return as(undo);
    return { undo: null, noLongerKept: { id, droppedAt: (await noLongerKept(store, id))?.droppedAt ?? null }, cutStep: null };
  } catch (error) {
    // The store is a link: the restore refuses it, and says so.
    if (error instanceof EngineFolderRefused) return as(undo);
    throw error;
  }
}

/** A unit of a film's page: its table and how many of its events are below the cursor, or its highest events read from its file. */
interface Source {
  ref: UnitRef;
  /** The unit's key, `film/scene/shot`. */
  key: string;
  index: JournalIndex;
  /** With a table: how many of its events are below the cursor. */
  below?: number;
  /** Without: its highest events below the cursor, highest first, parsed when the page takes them. */
  lines?: ScannedLine[];
  /** Without: whether the file holds more below the cursor than `lines`. */
  more?: boolean;
  /** How many of its events the page took. */
  taken: number;
}

/** A heap, the highest first. */
class Heap<T> {
  private readonly items: T[] = [];
  constructor(private readonly higher: (a: T, b: T) => boolean) {}
  get size(): number {
    return this.items.length;
  }
  push(item: T): void {
    const items = this.items;
    items.push(item);
    for (let at = items.length - 1; at > 0;) {
      const up = (at - 1) >> 1;
      if (!this.higher(items[at]!, items[up]!)) break;
      [items[at], items[up]] = [items[up]!, items[at]!];
      at = up;
    }
  }
  pop(): T {
    const items = this.items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      for (let at = 0; ;) {
        const left = 2 * at + 1;
        const right = left + 1;
        let best = at;
        if (left < items.length && this.higher(items[left]!, items[best]!)) best = left;
        if (right < items.length && this.higher(items[right]!, items[best]!)) best = right;
        if (best === at) break;
        [items[at], items[best]] = [items[best]!, items[at]!];
        at = best;
      }
    }
    return top;
  }
}

/** Where a page ends: an event's id, and, where it says them, its unit and where its line starts. */
interface Cursor {
  id: string;
  unit?: string;
  offset?: number;
}

/** A cursor read back. Its unit may have `@` and `#` in it: the first `@` begins it, and only a number at the very end is where the line starts. */
function cursorOf(text: string | undefined): Cursor | undefined {
  if (text === undefined) return undefined;
  const [, id, unit, offset] = /^(evt_[0-9A-HJKMNP-TV-Z]{26})(?:@([^]+?))?(?:#([0-9]+))?$/.exec(text) ?? [];
  if (!id) return undefined;
  return { id, ...(unit !== undefined ? { unit } : {}), ...(offset !== undefined ? { offset: Number(offset) } : {}) };
}

/**
 * Whether an event comes after the cursor in a film's order: newest first by
 * id, then by unit, then by where its line starts. A bare id: every event of
 * a lower id.
 */
function afterCursor(id: string, unit: string, offset: number, cursor: Cursor | undefined): boolean {
  if (!cursor) return true;
  if (id !== cursor.id || cursor.unit === undefined) return id < cursor.id;
  if (unit !== cursor.unit) return unit < cursor.unit;
  return offset < (cursor.offset ?? -1);
}

/** How many events of a unit's table come after the cursor in a film's order. */
function belowCursor(index: JournalIndex, unit: string, cursor: Cursor | undefined): number {
  if (!cursor) return index.count;
  if (cursor.unit === undefined || unit > cursor.unit) return index.below(cursor.id, 0);
  if (unit < cursor.unit) return index.below(cursor.id, Infinity);
  return index.below(cursor.id, cursor.offset ?? -1);
}

/** Whether a line comes before another in a unit's order: by id, then by where it starts, highest first. */
const higher = (a: ScannedLine, b: ScannedLine) => (a.id !== b.id ? a.id > b.id : a.offset > b.offset);

/** The events a page is asked for alone: of a step, of a kind, or of both. */
interface Only {
  step?: string | undefined;
  type?: string | undefined;
}

const isAmong = (line: ScannedLine, { step, type }: Only): boolean =>
  (step === undefined || line.isOf(step)) && (type === undefined || line.event()?.type === type);

/**
 * The `limit` highest events after the cursor of a journal whose lines are
 * not kept, read from its file. Its ids are not taken to grow along the file
 * (a journal merged by git, ADR-0045, or written by clocks that disagree):
 * its blocks are read highest first by their highest id, those whose ids are
 * all above the cursor not at all, and the reading stops at the first block
 * whose ids are all below the lowest kept, once the page is full. With a
 * step or a kind, only its events: a block says nothing of those in it.
 */
async function topFromFile(reader: JournalReader, index: JournalIndex, unit: string, limit: number, cursor: Cursor | undefined, only: Only = {}) {
  const { step } = only;
  const lines: ScannedLine[] = [];
  let more = false;
  const blocks = index.blocks()
    .filter((block) => !cursor || block.min <= cursor.id)
    .sort((a, b) => (a.max !== b.max ? (a.max < b.max ? 1 : -1) : b.start - a.start));
  let next = 0;
  for (; next < blocks.length; next += 1) {
    const block = blocks[next]!;
    if (lines.length >= limit && block.max < lines.at(-1)!.id) break;
    for await (const line of reader.block(index, block)) {
      if (!afterCursor(line.id, unit, line.offset, cursor) || !isAmong(line, only)) continue;
      let at = lines.length;
      while (at > 0 && higher(line, lines[at - 1]!)) at -= 1;
      if (at >= limit) {
        if (!more && line.event()) more = true;
        continue;
      }
      lines.splice(at, 0, line);
      if (lines.length > limit) {
        lines.pop();
        more = true;
      }
    }
  }
  // The blocks left: whether one of them holds an event after the cursor.
  for (; !more && next < blocks.length; next += 1) {
    const block = blocks[next]!;
    // Its lowest id is an event's, and below the cursor's: it is one.
    if (step === undefined && only.type === undefined && (!cursor || block.min < cursor.id)) {
      more = true;
      break;
    }
    for await (const line of reader.block(index, block)) {
      if (afterCursor(line.id, unit, line.offset, cursor) && isAmong(line, only) && line.event()) {
        more = true;
        break;
      }
    }
  }
  return { lines, more };
}

/** The same of a journal whose lines are kept, of a step, a kind or both: found by the marks and the kinds in its table. */
async function topOf(reader: JournalReader, index: JournalIndex, unit: string, limit: number, cursor: Cursor | undefined, { step, type }: Only) {
  const ranks = function* () {
    for (let rank = belowCursor(index, unit, cursor) - 1; rank >= 0; rank -= 1) {
      const place = index.byRank(rank);
      if (type === undefined || index.kindAt(place) === type) yield place;
    }
  };
  let found: { place: number; event: JournalEvent }[];
  if (step !== undefined) found = await reader.ofStep(index, ranks(), step, limit + 1);
  else {
    const places: number[] = [];
    for (const place of ranks()) if (places.push(place) > limit) break;
    const events = await reader.events(index, places);
    found = places.map((place, i) => ({ place, event: events[i]! }));
  }
  const lines = found.slice(0, limit).map(({ place, event }): ScannedLine => ({
    offset: index.offsetAt(place), id: event.id, event: () => event, isOf: () => true,
  }));
  return { lines, more: found.length > limit };
}

/**
 * A page of a unit's journal whose lines are not kept, read from its file
 * backwards: from the cursor's line, which is read first to know it is the
 * event the cursor names, or, for a cursor that is an id alone, from the
 * last line with that id; from the end with none.
 */
async function unitPageFromFile(reader: JournalReader, index: JournalIndex, limit: number, cursor: Cursor | undefined, type: string | undefined, step: string | undefined) {
  let found = cursor === undefined;
  let from: number | undefined;
  if (cursor?.offset !== undefined) {
    const line = await reader.lineAt(index, cursor.offset);
    if (!line || line.id !== cursor.id || !line.event()) return { found: false, events: [], older: false };
    found = true;
    from = cursor.offset;
  }
  const events: JournalLine[] = [];
  let older = false;
  for await (const line of reader.backwards(index, from)) {
    if (!found) {
      found = line.id === cursor!.id && line.event() !== null;
      continue;
    }
    if (step !== undefined && !line.isOf(step)) continue;
    const event = line.event();
    if (!event || (type && event.type !== type)) continue;
    if (events.length >= limit) {
      older = true;
      break;
    }
    events.push({ offset: line.offset, event });
  }
  return { found, events: events.reverse(), older };
}

/** The units of a film, itself first: its scenes and their shots, in their order. */
function unitsOfFilm(root: string, film: string): UnitRef[] {
  const units: UnitRef[] = [filmUnit(film)];
  for (const { scene } of listScenes(root, film).scenes) {
    units.push(sceneUnit(film, scene));
    for (const shot of listShots(root, film, scene).order) units.push(shotUnit(film, scene, shot));
  }
  return units;
}

/** The units a step of `ref` may have gone through too: those of its film, or the episodes of its channel. */
async function unitsBeside(root: string, ref: UnitRef): Promise<UnitRef[]> {
  let units: UnitRef[];
  if (unitLevel(root, ref) !== "episode") units = unitsOfFilm(root, ref.channel);
  else {
    const channel = join(root, ref.channel, SERIES_CONTAINER);
    const foldersOf = (dir: string) => readdir(dir, { withFileTypes: true })
      .then((entries) => entries.filter((entry) => !entry.isFile() && !/^[._]/.test(entry.name)).map((entry) => entry.name).sort(), () => []);
    units = [];
    for (const series of await foldersOf(channel)) {
      for (const episode of await foldersOf(join(channel, series, EPISODES_CONTAINER))) units.push({ channel: ref.channel, series, episode });
    }
  }
  return units.filter((unit) => unitKeyOf(unit) !== unitKeyOf(ref) && unitFolder(root, unit) !== null);
}

/** A unit's journal as it is now; null when the unit has none, or is not there. */
async function journalNow(reader: JournalReader, root: string, ref: UnitRef): Promise<JournalIndex | null> {
  const file = await journalFile(root, ref);
  return file === null ? null : reader.current(file);
}

/** The journals of a unit that were set aside, as its own says them and as they are there now. */
const asideOf = async (reader: JournalReader, root: string, ref: UnitRef, index: JournalIndex | null): Promise<JournalAside[]> => {
  const folder = unitFolder(root, ref);
  return folder === null ? [] : journalsAside(folder, index?.tookPlace ? (await reader.lineAt(index, 0))?.event() ?? null : null);
};

/** The journals of several units as one list: a film's, its scenes' and its shots' (#189), or a channel's or a series' own with those below it (ADR-0098). */
export type MergedJournal = Pick<FilmJournal, "entries" | "earlier" | "unread" | "malformed" | "unfinished" | "aside">;

/**
 * A page of the units' journals as one list, newest first by event id, each
 * event with its unit and what puts it back: the events after `before`, those
 * of the step and of the kind asked only. Begun again once when a journal was
 * replaced meanwhile; one replaced again is in `unread`, as any not read.
 */
export function mergedJournal(reader: JournalReader, root: string, units: readonly UnitRef[], query: MergedQuery): Promise<MergedJournal> {
  return begunAgain((last) => mergeOnce(reader, root, units, query, last));
}

interface MergedQuery { limit: number; asker: Origin; before?: string | undefined; step?: string | undefined; type?: string | undefined }

async function mergeOnce(
  reader: JournalReader, root: string, units: readonly UnitRef[], { limit, asker, before, step, type }: MergedQuery, last: boolean,
): Promise<MergedJournal> {
  /** A journal that cannot be read is said, and the others are read; one replaced is, the last time only. */
  const unread = (ref: UnitRef, error: unknown) => {
    if (!(error instanceof JournalUnreadable) || (error instanceof JournalReplaced && !last)) throw error;
    answer.unread.push({ unit: unitKeyOf(ref), reason: error.reason });
  };
  const cursor = cursorOf(before);
  const answer: MergedJournal = { entries: [], earlier: null, unread: [], malformed: [], unfinished: await unfinishedAmong(root, units) };
  // Each unit's events below `before`: by rank from its table, or, when the
  // reader's bound left it its summary only, the `limit` highest read from
  // the end of its file.
  const read: Source[] = [];
  for (const ref of units) {
    try {
      // None of a shot listed in its scene's manifest whose folder is not there.
      const index = await journalNow(reader, root, ref);
      if (!index) continue;
      if (index.malformed > 0) answer.malformed.push({ unit: unitKeyOf(ref), lines: index.malformed });
      const key = unitKeyOf(ref);
      if (index.tookPlace) (answer.aside ??= []).push({ unit: key, journals: await asideOf(reader, root, ref, index) });
      if (index.indexed && (step !== undefined || type !== undefined)) read.push({ ref, key, index, ...(await topOf(reader, index, key, limit, cursor, { step, type })), taken: 0 });
      else if (index.indexed) read.push({ ref, key, index, below: belowCursor(index, key, cursor), taken: 0 });
      else read.push({ ref, key, index, ...(await topFromFile(reader, index, key, limit, cursor, { step, type })), taken: 0 });
    } catch (error) {
      unread(ref, error);
    }
  }
  // The page: the highest ids below `before` across the units, merged one
  // event at a time from each unit's own order, so a page costs its length
  // and the number of units, not every unit's `limit` events sorted.
  // An event is its unit, its id and its line: the order is by id, then
  // unit, then line, so that a unit copied, whose ids are those of the one
  // it was copied from, loses and repeats none of them across pages.
  type Head = { unit: number; at: number; id: string; key: string; offset: number };
  const heads = new Heap<Head>((a, b) =>
    a.id !== b.id ? a.id > b.id : a.key !== b.key ? a.key > b.key : a.offset > b.offset);
  const headOf = (unit: number, at: number) => {
    const source = read[unit]!;
    if (source.lines) {
      const line = source.lines[at];
      if (line) heads.push({ unit, at, id: line.id, key: source.key, offset: line.offset });
    } else if (at < source.below!) {
      const place = source.index.byRank(source.below! - 1 - at);
      heads.push({ unit, at, id: source.index.idAt(place), key: source.key, offset: source.index.offsetAt(place) });
    }
  };
  for (const unit of read.keys()) headOf(unit, 0);
  const page: Head[] = [];
  while (page.length < limit && heads.size > 0) {
    const head = heads.pop();
    const { unit, at } = head;
    const source = read[unit]!;
    // A line read from a file whose head names an id and that is no event after all is not one: passed over.
    if (!source.lines || source.lines[at]!.event()) page.push(head);
    source.taken += 1;
    headOf(unit, at + 1);
  }
  const remaining = read.some((source) =>
    source.lines ? source.more || source.lines.slice(source.taken).some((line) => line.event()) : source.taken < source.below!);

  // Read each unit's lines of the page together.
  const events = new Map<string, JournalEvent>();
  for (const [unit, source] of read.entries()) {
    const mine = page.filter((c) => c.unit === unit);
    if (mine.length === 0) continue;
    if (source.lines) {
      for (const { at } of mine) {
        const event = source.lines[at]!.event();
        if (event) events.set(`${unit}:${at}`, event);
      }
      continue;
    }
    try {
      const got = await reader.events(source.index, mine.map(({ at }) => source.index.byRank(source.below! - 1 - at)));
      got.forEach((event, i) => events.set(`${unit}:${mine[i]!.at}`, event));
    } catch (error) {
      unread(source.ref, error);
    }
  }
  const cuts: CutsNow = new Map();
  for (const { unit, at } of page) {
    const event = events.get(`${unit}:${at}`);
    if (!event) continue;
    const ref = read[unit]!.ref;
    const entry: FilmJournalEntry = { unit: unitKeyOf(ref), level: levelNamed(root, ref), event, ...(await undoNow(root, ref, event, asker, cuts)) };
    answer.entries.push(entry);
  }
  const oldest = page.at(-1);
  answer.earlier = remaining && oldest && answer.entries.length > 0 ? `${oldest.id}@${oldest.key}#${oldest.offset}` : null;
  return answer;
}

/** How many events of a step a journal holds. */
async function countOfStep(reader: JournalReader, index: JournalIndex, step: string): Promise<number> {
  if (index.indexed) return (await reader.ofStep(index, Array(index.count).keys(), step, Infinity)).length;
  let events = 0;
  for await (const line of reader.backwards(index)) if (line.isOf(step)) events += 1;
  return events;
}

export function registerJournalRoutes(app: FastifyInstance, options: JournalRouteOptions): void {
  const { root } = options;
  const reader = options.reader ?? new JournalReader();

  /** For each of a page's events, what puts it back, and what no longer can. Nothing is put back from a journal set aside. */
  const undosOf = async (ref: UnitRef, events: UnitJournal["events"], asker: Origin, isAside: boolean): Promise<Pick<UnitJournal, "undo" | "noLongerKept" | "cutStep">> => {
    if (isAside) return { undo: events.map(() => null), noLongerKept: events.map(() => null), cutStep: events.map(() => null) };
    const cuts: CutsNow = new Map();
    const each = await Promise.all(events.map((event) => undoNow(root, ref, event as JournalEvent, asker, cuts)));
    return { undo: each.map((one) => one.undo), noLongerKept: each.map((one) => one.noLongerKept), cutStep: each.map((one) => one.cutStep) };
  };

  /** The other journals that hold a step of `ref`: one that cannot be read is said, with no count. */
  const elsewhereOf = async (ref: UnitRef, step: string): Promise<StepElsewhere[]> => {
    const found: StepElsewhere[] = [];
    for (const unit of await unitsBeside(root, ref)) {
      let events: number | null;
      try {
        events = await begunAgain(async () => {
          const index = await journalNow(reader, root, unit);
          return index ? countOfStep(reader, index, step) : 0;
        });
      } catch (error) {
        if (!(error instanceof JournalUnreadable)) throw error;
        events = null;
      }
      if (events !== 0) found.push({ unit: unitKeyOf(unit), level: levelNamed(root, unit), events });
    }
    return found;
  };

  // ── A unit's journal ────────────────────────────────────────────────────
  app.get<{ Params: UnitParams; Querystring: Record<string, unknown> }>("/api/channels/:channel/series/:series/episodes/:episode/journal", {
    schema: {
      description:
        "A page of a unit's journal, oldest first in the order of its lines: the last `limit` events (1 to 200, 50 by default), " +
        "or those just before the event `before`, and in `undo`, for each, what puts it back where the engine can; `earlier` names the page before; `aside` names the journals a person set aside and, asked, is one of them, read the same way; `type` and `correlationId` (a step) keep only theirs, and with a step `elsewhere` says which other journals of the film or the channel hold more of it. UnitJournal in journal-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    const ref = { channel: request.params.channel, series: request.params.series, episode: request.params.episode };
    if (![ref.channel, ref.series, ref.episode].every(isName)) {
      return refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    }
    const noUnit = () => refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    if (!unitFolder(root, ref)) return noUnit();
    const query = queryOf(request.query ?? {});
    const found = validateJournalAnswer("JournalQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    const { limit = JOURNAL_PAGE_LIMIT.default, before, type, correlationId: step, aside } = query as JournalQuery;
    const cursor = cursorOf(before);
    if (cursor?.unit !== undefined && cursor.unit !== unitKeyOf(ref)) {
      return refuse(reply, 400, "BAD_REQUEST", `${before} names an event of ${cursor.unit}, not of ${unitKeyOf(ref)}.`);
    }

    /** A place a page named, which the journal does not have: the older page may be in one set aside since. */
    const notHeld = (answer: UnitJournal, why = "") => refuse(reply, 400, "BAD_REQUEST", `The journal of ${unitKeyOf(ref)} does not hold ${before}${why}.${answer.aside && aside === undefined ? " A person set an earlier one aside: read from the newest event again, and what is older with `aside`." : ""}`);

    const page = async () => {
      const inUse = await journalNow(reader, root, ref);
      // Its folder may have gone with it, since it was looked for.
      const folder = unitFolder(root, ref);
      if (!inUse && !folder) return noUnit();
      const kept = await asideOf(reader, root, ref, inUse);
      if (aside !== undefined && !kept.some(({ file, state }) => file === aside && (state === "kept" || state === "changed"))) {
        return refuse(reply, 400, "BAD_REQUEST", `${unitKeyOf(ref)} has no journal set aside as ${aside}${kept.some(({ file, state }) => file === aside && state === "unnamed") ? ": a file of that name is there, and the unit's journal does not say it was set aside, so nothing it says is taken for the unit's" : ""}.`);
      }
      const long = aside === undefined ? undefined : kept.find(({ file, bytes }) => file === aside && (bytes ?? 0) > MOST_KEPT);
      if (long) throw new JournalUnreadable(`it is ${long.bytes} bytes, and one that was set aside is read up to ${MOST_KEPT}`);
      const index = aside === undefined || !folder ? inUse : await reader.current(join(folder, ...aside.split("/")));
      const answer: UnitJournal = { unit: unitKeyOf(ref), events: [], undo: [], noLongerKept: [], cutStep: [], earlier: null, malformed: index?.malformed ?? 0, unfinished: await unfinishedOf(root, ref), ...(kept.length === 0 ? {} : { aside: kept }), ...(step === undefined ? {} : { elsewhere: await elsewhereOf(ref, step) }) };
      if (!index) {
        if (before) return notHeld(answer, ": it has no event");
        return answer;
      }
      if (!index.indexed) {
        // Its lines are not kept (the reader's bound): the page is read from the file's end.
        const read = await unitPageFromFile(reader, index, limit, cursor, type, step);
        if (!read.found) return notHeld(answer);
        answer.events = read.events.map(({ event }) => event);
        Object.assign(answer, await undosOf(ref, answer.events, originOf(request), aside !== undefined));
        const oldest = read.events[0];
        answer.earlier = read.older && oldest ? `${oldest.event.id}#${oldest.offset}` : null;
        return answer;
      }
      let end = index.count;
      if (cursor) {
        end = index.placeOf(cursor.id, cursor.offset);
        if (end < 0) return notHeld(answer);
      }
      const wanted = function* () {
        for (let at = end - 1; at >= 0; at -= 1) if (!type || index.kindAt(at) === type) yield at;
      };
      // One more than the page, to know whether there is an older one.
      const places: number[] = [];
      let older = false;
      if (step !== undefined) {
        const of = await reader.ofStep(index, wanted(), step, limit + 1);
        older = of.length > limit;
        const kept = of.slice(0, limit).reverse();
        places.push(...kept.map(({ place }) => place));
        answer.events = kept.map(({ event }) => event);
      } else {
        for (const at of wanted()) {
          if (places.length === limit) {
            older = true;
            break;
          }
          places.push(at);
        }
        answer.events = await reader.events(index, places.reverse());
      }
      Object.assign(answer, await undosOf(ref, answer.events, originOf(request), aside !== undefined));
      answer.earlier = older && places.length > 0 ? `${index.idAt(places[0]!)}#${index.offsetAt(places[0]!)}` : null;
      return answer;
    };
    try {
      return await begunAgain(page);
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      return refuse(reply, 500, "JOURNAL_UNREADABLE", `The journal of ${unitKeyOf(ref)} cannot be read: ${error.reason}.`);
    }
  });

  // ── A film's journal ────────────────────────────────────────────────────
  app.get<{ Params: { film: string }; Querystring: Record<string, unknown> }>("/api/films/:film/journal", {
    schema: {
      description:
        "The journals of a film, its scenes and its shots as one list, newest first by event id, each event with its unit and what " +
        "puts it back where the engine can: `limit` (1 to 200, 50 by default), `before` an event id, `earlier` the page before, `correlationId` the events of one step; " +
        "the units whose journal cannot be read in `unread`. FilmJournal in journal-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    const { film } = request.params;
    let units: UnitRef[];
    try {
      unitOf(film);
      existingUnitDir(root, filmUnit(film));
      units = unitsOfFilm(root, film);
    } catch (error) {
      if (!(error instanceof FilmError)) throw error;
      return error.code === "bad-slug"
        ? refuse(reply, 400, "BAD_REQUEST", error.message)
        : refuse(reply, 404, "UNIT_NOT_FOUND", `There is no film ${film} in the library.`);
    }
    const query = queryOf(request.query ?? {});
    const found = validateJournalAnswer("FilmJournalQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    const { limit = JOURNAL_PAGE_LIMIT.default, before, correlationId: step } = query as FilmJournalQuery;
    return { film, ...(await mergedJournal(reader, root, units, { limit, asker: originOf(request), before, step })) } satisfies FilmJournal;
  });
}
