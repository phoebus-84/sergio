// ---------------------------------------------------------------------------
// A unit's journal, read without reading it whole at every request (#228)
// ---------------------------------------------------------------------------
// The journal route read and parsed a unit's whole `journal/events.jsonl` at
// every request, whatever the limit, and a film's history is hundreds of
// units with thousands of lines each. This keeps, for each journal read:
//
// - its summary, always: what says the file is the same one, how far it was
//   read, how many events and how many lines that are no event it holds, and
//   its blocks (below). A few hundred bytes a journal, and some 2 KB for each
//   megabyte of it.
// - a table of its lines, while the bound allows: where each event's line is
//   in the file, its id, its kind and a mark of its step, so that a page reads
//   its own lines alone, a step's too.
//
// What says a file is the same one is keyed as `rememberedDigest`
// (studio/runtime/src/execution/takes.ts) keys a file's digest: its device and
// inode, its size, its mtime and its ctime. A file that only grew (a journal
// is appended to) is read from where the summary stopped, after checking that
// what was last read is still there: the last event's line (with no event
// yet, the last line that is none), by the digest of its first HEAD_BYTES,
// which hold its id, and the end of line it was read up to. The inode does not
// say it: a journal removed and made again may be given the old one's, with
// lines as long (#391). A file that is another one, shrank, or changed at the
// same size is read again. A line served from a table is checked against the
// file: it is parsed and its id compared with the one in the table, and a
// difference reads the journal again.
//
// The bound is in bytes. A line of a table costs ENTRY_BYTES, 35 bytes (its id
// packed in 17, where it starts in 8, its length in 4, its
// kind in 2, its step's mark in 4), and 4
// more in a journal whose ids are not in the order of its lines; a table is cut
// to its length once read. The default, 128 MiB, holds some 3.8 million lines.
// When a table would pass it, the tables not read for `idleMs` are dropped,
// the least recently read first; the tables read since are never dropped for
// another, so a film read again and again keeps those it holds. A journal
// whose table does not fit keeps its summary only, with its blocks (some 64
// KiB of lines each, with the lowest and the highest id of their events), and
// its pages are read from its file: a unit's backwards from the cursor's
// line; a film's from the blocks whose ids may be on the page, highest
// first. Ids are not taken to grow along a file (a journal merged by git,
// ADR-0045, holds blocks of lines in any order): a block is skipped only on
// its ids. A read of a film over the bound costs its pages, never the reading
// of its journals whole again; a journal much out of order costs the blocks
// its ids are spread over. A line met so is parsed and held to its schema only when the
// page takes it. A table is made for it once it fits.
//
// A line is an event when it parses and journal-event.schema.json takes it
// (isJournalEvent): one that does not is counted (`malformed`), never served.
// An empty line is nothing. The last line of a file with no end of line yet
// is read when it parses (a hand-written last line), and not counted when it
// does not parse (a line being appended): it is read again when the file
// grows, and counted once.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { open, stat, type FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { SET_ASIDE } from "@studio/contracts/src/journal.mjs";
import type { JournalEvent } from "@studio/contracts/bindings/ts/journal-event.ts";

export type { JournalEvent };

/** An id packed: the 26 characters after `evt_`, 5 bits each, in 17 bytes, in the order of the ids. */
const ID_BYTES = 17;
/** What a line of a table costs: its id, where it starts, its length, its kind, its step's mark. */
export const ENTRY_BYTES = ID_BYTES + 8 + 4 + 2 + 4;
/** What a line costs more in a journal whose ids are not in the order of its lines. */
export const SORTED_BYTES = 4;
/** The bound on the tables, by default. */
export const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;
/** How long a table read is kept from being dropped for another, by default. */
export const DEFAULT_IDLE_MS = 60_000;
/** How many journals' summaries are kept, by default. */
export const DEFAULT_MAX_JOURNALS = 100_000;

/** The longest line that is waited for the end of: some sixteen times what the engine writes. */
const MOST_LINE = 16 * 1024 * 1024;
/** How much of a file is read at a time while it is read whole. */
const CHUNK_BYTES = 1 << 20;
/** How much of a file is read at a time while it is read backwards for a page. */
const SCAN_BYTES = 64 * 1024;

/** How much of the last line held to says it is still that line: its id is within it, as the journal's writer writes it. */
const HEAD_BYTES = 512;

const ID_PREFIX = "evt_";
const NEWLINE = 0x0a;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < CROCKFORD.length; i += 1) VALUE[CROCKFORD.charCodeAt(i)] = i;

/** Pack `evt_` + 26 characters into 17 bytes at `at`, keeping their order. */
function packId(id: string, out: Buffer, at: number): void {
  out.fill(0, at, at + ID_BYTES);
  out[at] = VALUE[id.charCodeAt(4)]!;
  let bit = 0;
  for (let i = 5; i < 30; i += 1) {
    const value = VALUE[id.charCodeAt(i)]!;
    for (let b = 4; b >= 0; b -= 1, bit += 1) {
      if ((value >> b) & 1) out[at + 1 + (bit >> 3)]! |= 0x80 >> (bit & 7);
    }
  }
}

function unpackId(from: Buffer, at: number): string {
  let id = ID_PREFIX + CROCKFORD[from[at]!]!;
  let bit = 0;
  for (let i = 0; i < 25; i += 1) {
    let value = 0;
    for (let b = 0; b < 5; b += 1, bit += 1) value = (value << 1) | ((from[at + 1 + (bit >> 3)]! >> (7 - (bit & 7))) & 1);
    id += CROCKFORD[value]!;
  }
  return id;
}

const packed = (id: string): Buffer => {
  const out = Buffer.alloc(ID_BYTES);
  packId(id, out, 0);
  return out;
};

/** What says a file is the same one. */
interface FileKey {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

const keyOf = (s: Stats): FileKey => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs });

const digestOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("base64");

/** The kinds met, each a small number: a table keeps two bytes a line for its kind. */
const KINDS: string[] = [];
const KIND_OF = new Map<string, number>();
function kindNumber(type: string): number {
  let number = KIND_OF.get(type);
  if (number === undefined) {
    number = KINDS.length;
    KINDS.push(type);
    KIND_OF.set(type, number);
  }
  return number;
}

/** The step an event is part of: its correlation id, which a `tool-run` line older than ADR-0088 has in its data only. */
export function stepOfEvent(event: JournalEvent): string | undefined {
  if (event.correlationId !== undefined || event.type !== "tool-run") return event.correlationId;
  return (event.data as { correlationId?: string }).correlationId;
}

/** A step in 4 bytes (FNV-1a), 0 for none: two steps can have one mark, so a line it finds is read before it is said to be of the step. */
export function stepMark(step: string | undefined): number {
  if (step === undefined) return 0;
  let mark = 0x811c9dc5;
  for (let i = 0; i < step.length; i += 1) mark = Math.imul(mark ^ step.charCodeAt(i), 0x01000193);
  return (mark >>> 0) || 1;
}

/** The lines of one journal: its events, in the order of the file. */
class LineTable {
  count = 0;
  capacity: number;
  ids: Buffer;
  starts: Float64Array;
  lengths: Uint32Array;
  kinds: Uint16Array;
  steps: Uint32Array;
  /** The events' places in the order of their ids; none while that is the order of the file. */
  sorted: Uint32Array | null = null;

  constructor(capacity = 16) {
    this.capacity = capacity;
    this.ids = Buffer.alloc(capacity * ID_BYTES);
    this.starts = new Float64Array(capacity);
    this.lengths = new Uint32Array(capacity);
    this.kinds = new Uint16Array(capacity);
    this.steps = new Uint32Array(capacity);
  }

  get bytes(): number {
    return this.capacity * (ENTRY_BYTES + (this.sorted ? SORTED_BYTES : 0));
  }

  private resize(capacity: number): void {
    const ids = Buffer.alloc(capacity * ID_BYTES);
    this.ids.copy(ids, 0, 0, this.count * ID_BYTES);
    const starts = new Float64Array(capacity);
    starts.set(this.starts.subarray(0, this.count));
    const lengths = new Uint32Array(capacity);
    lengths.set(this.lengths.subarray(0, this.count));
    const kinds = new Uint16Array(capacity);
    kinds.set(this.kinds.subarray(0, this.count));
    const steps = new Uint32Array(capacity);
    steps.set(this.steps.subarray(0, this.count));
    if (this.sorted) {
      const sorted = new Uint32Array(capacity);
      sorted.set(this.sorted.subarray(0, this.count));
      this.sorted = sorted;
    }
    Object.assign(this, { ids, starts, lengths, kinds, steps, capacity });
  }

  /** Cut to its length: exactly, or when what it holds more is more than its growth leaves. */
  trim(exact: boolean): void {
    if (exact ? this.capacity > Math.max(1, this.count) : this.capacity - this.count > Math.max(16, this.count >> 2)) {
      this.resize(Math.max(1, this.count));
    }
  }

  compareAt(a: number, b: number): number {
    return this.ids.compare(this.ids, b * ID_BYTES, (b + 1) * ID_BYTES, a * ID_BYTES, (a + 1) * ID_BYTES);
  }

  add(id: string, start: number, length: number, type: string, step: string | undefined): void {
    const at = this.count;
    if (at >= this.capacity) this.resize(this.capacity + Math.max(16, this.capacity >> 2));
    packId(id, this.ids, at * ID_BYTES);
    this.starts[at] = start;
    this.lengths[at] = length;
    this.kinds[at] = kindNumber(type);
    this.steps[at] = stepMark(step);
    this.count = at + 1;
    // Ids grow along the file, but for two writers in one millisecond and a file
    // put together from others: keep an order of the ids only then.
    if (!this.sorted && at > 0 && this.compareAt(at - 1, at) > 0) {
      this.sorted = new Uint32Array(this.capacity);
      for (let i = 0; i < this.count; i += 1) this.sorted[i] = i;
    }
    if (this.sorted) this.sorted[at] = at;
  }

  /** Put `sorted` in the order of the ids, then of the lines. */
  settle(): void {
    if (!this.sorted) return;
    const order = Array.from(this.sorted.subarray(0, this.count));
    order.sort((a, b) => this.compareAt(a, b) || a - b);
    this.sorted.set(order);
  }

  /** The place in the file's order of the event `rank` in the order of the ids. */
  byRank(rank: number): number {
    return this.sorted ? this.sorted[rank]! : rank;
  }

  /** -1, 0 or 1 as the id at a place is lower, the same or higher than `id` packed. */
  compareTo(place: number, id: Buffer): number {
    return this.ids.compare(id, 0, ID_BYTES, place * ID_BYTES, (place + 1) * ID_BYTES);
  }
}

/** A part of a journal: the events whose lines start from `start` to before `end`, their ids from `min` to `max`. */
export interface JournalBlock {
  start: number;
  end: number;
  min: string;
  max: string;
}

/** One journal: its summary, and its lines while the bound allows. */
export class JournalIndex {
  key: FileKey;
  /** The same for as long as the journal is taken for the one first read, however much it grew: another once it is read whole again. */
  origin: object = {};
  /** How many bytes were read: up to the end of the last whole line. */
  end = 0;
  /** The last event read, or with none yet the last line that is none: where it starts, how much of its start is held to, and its digest. */
  last: { start: number; length: number; digest: string } | null = null;
  /** Whether a last line with no end of line was read as an event: read again, whole, once the file grows. */
  tail = false;
  /** Lines counted in `malformed` from a last line with no end of line, read again when the file grows. */
  tailMalformed = 0;
  /** Whether its first line says that it took the place of one that was set aside (ADR-0142). */
  tookPlace = false;
  /** How many events. */
  count = 0;
  /** Lines that are not an event this version reads. */
  malformed = 0;
  /** Its lines, or null when the bound left it its summary only. */
  table: LineTable | null = null;
  /** What its lines cost when they were last kept: what keeping them again would cost. */
  cost = 0;
  /**
   * The file in blocks of some SCAN_BYTES: where each starts (the line of the
   * first event at or past each SCAN_BYTES), and the lowest and the highest
   * id of the events whose lines start in it. What a page of a journal whose
   * lines are not kept is read from: some 2 KB for a megabyte of journal.
   * The ids are not taken to grow along the file: a journal merged by git
   * (ADR-0045) or written by clocks that disagree holds blocks of lines in
   * any order, and a block is read when its ids may be on the page.
   */
  marks: { offsets: number[]; mins: string[]; maxes: string[] } = { offsets: [], mins: [], maxes: [] };
  /** The offset from which the next event starts a block. */
  nextMark = 0;
  used = 0;

  constructor(readonly file: string, key: FileKey) {
    this.key = key;
  }

  /** Its blocks, in the order of the file: where each starts and ends, and its lowest and highest id. */
  blocks(): JournalBlock[] {
    const { offsets, mins, maxes } = this.marks;
    return offsets.map((start, i) => ({ start, end: offsets[i + 1] ?? this.key.size, min: mins[i]!, max: maxes[i]! }));
  }

  /** Whether its lines are kept: else a page of it is read from the file backwards. */
  get indexed(): boolean {
    return this.table !== null;
  }

  private lines(): LineTable {
    if (!this.table) throw new Error("the journal's lines are not kept");
    return this.table;
  }

  /** The id of the event at a place, as `evt_…`. */
  idAt(place: number): string {
    return unpackId(this.lines().ids, place * ID_BYTES);
  }

  /** Where the event at a place starts in the file. */
  offsetAt(place: number): number {
    return this.lines().starts[place]!;
  }

  /** How many bytes the line of the event at a place takes. */
  lengthAt(place: number): number {
    return this.lines().lengths[place]!;
  }

  kindAt(place: number): string {
    return KINDS[this.lines().kinds[place]!]!;
  }

  /** The mark of the step of the event at a place (`stepMark`). */
  stepAt(place: number): number {
    return this.lines().steps[place]!;
  }

  /** The place in the file's order of the event `rank` in the order of (id, line). */
  byRank(rank: number): number {
    return this.lines().byRank(rank);
  }

  /**
   * How many events come before `id` in the order of (id, line): those of a
   * lower id, and those of the same id whose line starts before `offset`
   * (none with 0, all with Infinity).
   */
  below(id: string, offset = 0): number {
    const table = this.lines();
    const wanted = packed(id);
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (table.compareTo(table.byRank(mid), wanted) < 0) lo = mid + 1;
      else hi = mid;
    }
    while (lo < this.count && table.compareTo(table.byRank(lo), wanted) === 0 && table.starts[table.byRank(lo)]! < offset) lo += 1;
    return lo;
  }

  /** The place of the event with this id (and, when given, starting at this offset; else its last line), or -1. */
  placeOf(id: string, offset?: number): number {
    let found = -1;
    for (let rank = this.below(id); rank < this.count; rank += 1) {
      const place = this.byRank(rank);
      if (this.idAt(place) !== id) break;
      if (offset === undefined || this.offsetAt(place) === offset) found = place;
    }
    return found;
  }
}

/** A journal that cannot be read: its reason names no path of the machine. */
export class JournalUnreadable extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "JournalUnreadable";
  }
}

/** A journal that is no longer the one a reading began with: the lines asked for are no more in it, though it was read again whole, or it was removed. */
export class JournalReplaced extends JournalUnreadable {}

/**
 * What `work` reads from journals, begun again once, from the start, when one
 * of them was replaced by another meanwhile. The second time is the last: a
 * journal replaced again then is refused as any that cannot be read.
 */
export async function begunAgain<T>(work: (last: boolean) => Promise<T>): Promise<T> {
  try {
    return await work(false);
  } catch (error) {
    if (!(error instanceof JournalReplaced)) throw error;
    return work(true);
  }
}

/** Open a journal found a moment ago: one that is no longer there was removed since. */
async function openFound(file: string): Promise<FileHandle> {
  try {
    return await open(file, "r");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new JournalReplaced(REMOVED);
    throw new JournalUnreadable(reasonOf(error));
  }
}
const REMOVED = "it was removed while it was read";

/** Why a file cannot be read, without its path: the system's code, or the error's name. */
function reasonOf(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") {
    const words: Record<string, string> = {
      EACCES: "it may not be read (EACCES)",
      EPERM: "it may not be read (EPERM)",
      EISDIR: "it is a folder, not a file (EISDIR)",
      EIO: "the disk could not read it (EIO)",
      ELOOP: "its path loops through links (ELOOP)",
      ENOTDIR: "a part of its path is a file, not a folder (ENOTDIR)",
    };
    return words[code] ?? `it could not be read (${code})`;
  }
  return error instanceof Error && error.name !== "Error" ? `it could not be read (${error.name})` : "it could not be read";
}

/** An event read from a journal, with where its line starts. */
export interface JournalLine {
  offset: number;
  event: JournalEvent;
}

/**
 * A line met reading a journal backwards: where it starts, its id, and the
 * event it is, parsed and held to its schema only when asked. Lines that are
 * no event are not met.
 */
export interface ScannedLine {
  offset: number;
  id: string;
  /** The event, or null when the line is none after all. */
  event(): JournalEvent | null;
  /** Whether it is an event of this step: a line that does not hold the id is not parsed to say no. */
  isOf(step: string): boolean;
}

const isOf = (line: { event(): JournalEvent | null }, step: string): boolean => {
  const event = line.event();
  return event !== null && stepOfEvent(event) === step;
};

/** The id of a line written as the journal's writer writes it, read without parsing the line. */
const ID_AT_HEAD = /^\{"apiVersion":"[^"\\]{1,64}","kind":"[^"\\]{1,64}","id":"(evt_[0-9A-HJKMNP-TV-Z]{26})"/;

function scanned(chunk: Buffer, from: number, to: number, offset: number): ScannedLine | null {
  const head = ID_AT_HEAD.exec(chunk.toString("latin1", from, Math.min(to, from + 200)));
  if (head) {
    // The chunk is the reading's own, made for it: kept, not copied.
    const bytes = chunk.subarray(from, to);
    let parsed: JournalEvent | null | undefined;
    return {
      offset,
      id: head[1]!,
      isOf(step) {
        return bytes.includes(JSON.stringify(step)) && isOf(this, step);
      },
      event() {
        if (parsed === undefined) {
          const read = parseLine(bytes, 0, bytes.length);
          parsed = typeof read === "object" && read.id === head[1] ? read : null;
        }
        return parsed;
      },
    };
  }
  const read = parseLine(chunk, from, to);
  if (typeof read !== "object") return null;
  return { offset, id: read.id, event: () => read, isOf(step) { return isOf(this, step); } };
}

export interface JournalReaderOptions {
  /** The bound on the tables of lines, in bytes. */
  maxBytes?: number;
  /** How long a table read is kept from being dropped for another. */
  idleMs?: number;
  /** How many journals' summaries are kept. */
  maxJournals?: number;
  /** The clock, in ms. */
  now?: () => number;
}

/**
 * The journals of a library, each read once and kept current. One reading of
 * a journal at a time.
 */
export class JournalReader {
  private readonly indexes = new Map<string, JournalIndex>();
  private readonly busy = new Map<string, Promise<unknown>>();
  private bytes = 0;
  readonly maxBytes: number;
  readonly idleMs: number;
  readonly maxJournals: number;
  private readonly now: () => number;
  /** How many bytes of journals were read, all told: what the tests count. */
  bytesRead = 0;

  constructor(options: JournalReaderOptions = {}) {
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.maxJournals = options.maxJournals ?? DEFAULT_MAX_JOURNALS;
    this.now = options.now ?? Date.now;
  }

  /** How many bytes the tables hold now. */
  get tableBytes(): number {
    return this.bytes;
  }

  /** How many lines the tables hold now. */
  get indexedLines(): number {
    let lines = 0;
    for (const index of this.indexes.values()) if (index.table) lines += index.table.count;
    return lines;
  }

  /** How many journals have their lines kept now. */
  get indexedJournals(): number {
    let journals = 0;
    for (const index of this.indexes.values()) if (index.table) journals += 1;
    return journals;
  }

  /** One at a time per file. */
  private exclusive<T>(file: string, work: () => Promise<T>): Promise<T> {
    const before = this.busy.get(file) ?? Promise.resolve();
    const run = before.then(work, work);
    const settled = run.catch(() => undefined);
    this.busy.set(file, settled);
    void settled.then(() => {
      if (this.busy.get(file) === settled) this.busy.delete(file);
    });
    return run;
  }

  /**
   * The journal at `file`, read as the file is now; null when there is no
   * file. Throws JournalUnreadable when it cannot be read.
   */
  current(file: string): Promise<JournalIndex | null> {
    return this.exclusive(file, () => this.refresh(file));
  }

  private async refresh(file: string): Promise<JournalIndex | null> {
    let now: Stats;
    try {
      now = await stat(file);
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") {
        this.forget(file);
        return null;
      }
      throw new JournalUnreadable(reasonOf(error));
    }
    if (!now.isFile()) {
      this.forget(file);
      throw new JournalUnreadable("it is not a file");
    }
    const key = keyOf(now);
    let index = this.indexes.get(file);
    const same = index !== undefined && index.key.dev === key.dev && index.key.ino === key.ino;
    const unchanged = same && index!.key.size === key.size && index!.key.mtimeMs === key.mtimeMs && index!.key.ctimeMs === key.ctimeMs;
    // A summary whose lines now fit: read again, once, with them.
    const promote = unchanged && !index!.table && this.room(index!.cost || Math.max(1, index!.count) * ENTRY_BYTES, index!);
    if (unchanged && !promote) {
      this.touch(index!);
      return index!;
    }
    try {
      const held = index?.table?.bytes ?? 0;
      if (index && same && !promote && !index.tail && key.size > index.key.size && (await this.read(index, key))) {
        // Appended to: what came after was read.
        this.bytes += (index.table?.bytes ?? 0) - held;
      } else {
        const keep = !index || index.table !== null || promote || this.room(0, null);
        this.forget(file);
        index = new JournalIndex(file, key);
        if (keep) index.table = new LineTable();
        await this.read(index, key);
        this.indexes.set(file, index);
        if (index.table) this.bytes += index.table.bytes;
      }
    } catch (error) {
      this.forget(file);
      if (error instanceof JournalUnreadable) throw error;
      throw new JournalUnreadable(reasonOf(error));
    }
    this.touch(index);
    index = this.fit(index);
    this.prune(index);
    return index;
  }

  private touch(index: JournalIndex): void {
    index.used = this.now();
    // Most recently read last, for prune.
    this.indexes.delete(index.file);
    this.indexes.set(index.file, index);
  }

  /** Whether `bytes` more fit, once the tables not read for `idleMs` are dropped. */
  private room(bytes: number, keep: JournalIndex | null): boolean {
    if (this.bytes + bytes <= this.maxBytes) return true;
    this.dropIdle(this.maxBytes - bytes, keep);
    return this.bytes + bytes <= this.maxBytes;
  }

  /** Drop the tables not read for `idleMs`, least recently read first, until the tables hold `target` bytes. */
  private dropIdle(target: number, keep: JournalIndex | null): void {
    const now = this.now();
    for (const index of this.indexes.values()) {
      if (this.bytes <= target) return;
      if (index === keep || !index.table || now - index.used < this.idleMs) continue;
      this.drop(index);
    }
  }

  /**
   * Keep a journal's summary in place of it: the index itself is left as it
   * is, with its lines, for a reading that holds it, and is not the reader's.
   */
  private drop(index: JournalIndex): JournalIndex {
    const summary = new JournalIndex(index.file, index.key);
    Object.assign(summary, {
      origin: index.origin, tookPlace: index.tookPlace, end: index.end, last: index.last, tail: index.tail, tailMalformed: index.tailMalformed, count: index.count,
      malformed: index.malformed, cost: index.cost, used: index.used, marks: index.marks, nextMark: index.nextMark,
    });
    if (index.table) this.bytes -= index.table.bytes;
    this.indexes.set(index.file, summary);
    return summary;
  }

  /** Hold the bound: drop idle tables, and if that is not enough, the table just read. What to answer with. */
  private fit(index: JournalIndex): JournalIndex {
    if (this.bytes <= this.maxBytes) return index;
    this.dropIdle(this.maxBytes, index);
    if (this.bytes > this.maxBytes && index.table) return this.drop(index);
    return index;
  }

  /** Keep no more than `maxJournals` summaries: the least recently read go. */
  private prune(keep: JournalIndex): void {
    for (const index of this.indexes.values()) {
      if (this.indexes.size <= this.maxJournals) return;
      if (index !== keep) this.forget(index.file);
    }
  }

  /** Whether what was last read is still there: the line held to, and the end of line before `end`. */
  private async stillThere(handle: FileHandle, { end, last }: JournalIndex): Promise<boolean> {
    if (end === 0) return true;
    // Nothing but empty lines in all that was read: nothing in it says it is the same.
    if (!last) return false;
    const bytes = Buffer.alloc(last.length + 1);
    const head = await handle.read(bytes, 0, last.length, last.start);
    const ending = await handle.read(bytes, last.length, 1, end - 1);
    this.bytesRead += head.bytesRead + ending.bytesRead;
    return head.bytesRead === last.length && ending.bytesRead === 1
      && bytes[last.length] === NEWLINE && digestOf(bytes.subarray(0, last.length)) === last.digest;
  }

  /**
   * Read the file from where the index stopped to `key.size`; false, with the
   * index as it was, when what it read before is no longer there.
   */
  private async read(index: JournalIndex, key: FileKey): Promise<boolean> {
    const handle = await openFound(index.file);
    try {
      // By the handle the rest is read by: a file put in its place meanwhile is not read as its end.
      if (!(await this.stillThere(handle, index))) return false;
      await this.readOn(index, key, handle);
      return true;
    } finally {
      await handle.close();
    }
  }

  private async readOn(index: JournalIndex, key: FileKey, handle: FileHandle): Promise<void> {
    const fresh = index.end === 0;
    // The unended last line read before is read again, whole: not counted twice.
    index.malformed -= index.tailMalformed;
    index.tailMalformed = 0;
    let position = index.end;
    let carry: Buffer = Buffer.alloc(0);
    let carryStart = position;
    let last: { start: number; head: Buffer } | null = null;
    const buffer = Buffer.alloc(CHUNK_BYTES);
    while (position < key.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK_BYTES, key.size - position), position);
      if (bytesRead === 0) break;
      this.bytesRead += bytesRead;
      const chunk = carry.length > 0 ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
      const chunkStart = carry.length > 0 ? carryStart : position;
      position += bytesRead;
      let lineStart = 0;
      let held: { from: number; to: number } | null = null;
      for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, lineStart)) {
        const { malformed } = index;
        const event = this.line(index, chunk, lineStart, at, chunkStart + lineStart);
        if (event || (index.count === 0 && index.malformed > malformed)) held = { from: lineStart, to: at };
        lineStart = at + 1;
      }
      // Copied: the buffer is read into again.
      if (held) last = { start: chunkStart + held.from, head: Buffer.from(chunk.subarray(held.from, Math.min(held.to, held.from + HEAD_BYTES))) };
      index.end = chunkStart + lineStart;
      carry = Buffer.from(chunk.subarray(lineStart));
      if (carry.length > MOST_LINE) throw new JournalUnreadable(`it has a line of more than ${MOST_LINE} bytes`);
      carryStart = chunkStart + lineStart;
    }
    if (last) index.last = { start: last.start, length: last.head.length, digest: digestOf(last.head) };
    // A last line with no end of line: read when it parses, and again, whole, when the file grows.
    index.tail = false;
    if (carry.length > 0) {
      const before = index.malformed;
      if (this.line(index, carry, 0, carry.length, carryStart, true)) index.tail = true;
      index.tailMalformed = index.malformed - before;
    }
    index.key = key;
    if (index.table) {
      index.table.settle();
      index.table.trim(fresh);
      index.cost = index.table.bytes;
    }
  }

  /** Read one line; whether it was an event. A last line that does not parse yet is not counted. */
  private line(index: JournalIndex, chunk: Buffer, from: number, to: number, start: number, last = false): boolean {
    const read = parseLine(chunk, from, to);
    if (read === EMPTY) return false;
    if (read === UNPARSED || read === NOT_EVENT) {
      if (!(last && read === UNPARSED)) index.malformed += 1;
      return false;
    }
    if (start === 0) index.tookPlace = read.type === SET_ASIDE;
    index.count += 1;
    index.table?.add(read.id, start, to - from, read.type, stepOfEvent(read));
    const { marks } = index;
    if (start >= index.nextMark) {
      marks.offsets.push(start);
      marks.mins.push(read.id);
      marks.maxes.push(read.id);
      index.nextMark = (Math.floor(start / SCAN_BYTES) + 1) * SCAN_BYTES;
    } else {
      // A last line with no end of line read again, whole, once the file grew,
      // is met twice: the bounds stay the same.
      const block = marks.offsets.length - 1;
      if (read.id < marks.mins[block]!) marks.mins[block] = read.id;
      if (read.id > marks.maxes[block]!) marks.maxes[block] = read.id;
    }
    return true;
  }

  private forget(file: string): void {
    const index = this.indexes.get(file);
    if (!index) return;
    if (index.table) this.bytes -= index.table.bytes;
    this.indexes.delete(file);
  }

  /**
   * The events at these places of a journal whose lines are kept, read from
   * the file and checked against the table: a line that is no longer the one
   * kept reads the journal again, once, and is read from that. Throws
   * JournalReplaced when it is not there either.
   */
  async events(index: JournalIndex, places: number[]): Promise<JournalEvent[]> {
    const read = await this.readPlaces(index, places);
    if (read) return read;
    const wanted = places.map((place) => ({ id: index.idAt(place), offset: index.offsetAt(place) }));
    const again = await this.exclusive(index.file, async () => {
      this.forget(index.file);
      return this.refresh(index.file);
    });
    if (!again) throw new JournalReplaced(REMOVED);
    if (!again.table) throw new JournalReplaced("it changed while it was read");
    const retried = await this.readPlaces(again, wanted.map(({ id }) => again.placeOf(id)));
    if (!retried) throw new JournalReplaced("it changed while it was read");
    return retried;
  }

  /**
   * Of the places given, in their order, the first `most` that are events of
   * the step, with their events: found by their marks, and read to be sure.
   */
  async ofStep(index: JournalIndex, places: Iterable<number>, step: string, most: number): Promise<{ place: number; event: JournalEvent }[]> {
    const mark = stepMark(step);
    const found: { place: number; event: JournalEvent }[] = [];
    let batch: number[] = [];
    const take = async () => {
      const events = await this.events(index, batch);
      events.forEach((event, i) => { if (found.length < most && stepOfEvent(event) === step) found.push({ place: batch[i]!, event }); });
      batch = [];
    };
    for (const place of places) {
      if (index.stepAt(place) !== mark) continue;
      batch.push(place);
      if (batch.length + found.length >= most) await take();
      if (found.length >= most) return found;
    }
    if (batch.length > 0) await take();
    return found;
  }

  /**
   * The events at places that lie near each other, in the order given: what
   * is between them is read with them, in stretches of the file, so that many
   * lines cost a few reads. Checked against the table as `events` is.
   */
  async eventsNear(index: JournalIndex, places: readonly number[]): Promise<JournalEvent[]> {
    const table = index.table;
    if (places.length === 0) return [];
    if (!table) throw new JournalUnreadable("it changed while it was read");
    const order = places.map((place, i) => ({ place, i })).sort((a, b) => a.place - b.place);
    const out = new Array<JournalEvent>(places.length);
    const handle = await openFound(index.file);
    let moved = false;
    try {
      for (let at = 0; at < order.length && !moved;) {
        const start = table.starts[order[at]!.place]!;
        let to = at;
        const endOf = (n: number) => table.starts[order[n]!.place]! + table.lengths[order[n]!.place]!;
        while (to + 1 < order.length && endOf(to + 1) - start <= CHUNK_BYTES / 4) to += 1;
        const bytes = Buffer.alloc(endOf(to) - start);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
        this.bytesRead += bytesRead;
        for (; at <= to; at += 1) {
          const { place, i } = order[at]!;
          const from = table.starts[place]! - start;
          let event: JournalEvent | null = null;
          try {
            event = JSON.parse(bytes.toString("utf-8", from, from + table.lengths[place]!)) as JournalEvent;
          } catch { /* no longer the line it was */ }
          if (event?.id !== index.idAt(place)) moved = true;
          else out[i] = event;
        }
      }
    } finally {
      await handle.close();
    }
    return moved ? this.events(index, [...places]) : out;
  }

  private async readPlaces(index: JournalIndex, places: number[]): Promise<JournalEvent[] | null> {
    if (places.length === 0) return [];
    if (places.some((place) => place < 0) || !index.table) return null;
    const table = index.table;
    const handle = await openFound(index.file);
    try {
      const out: JournalEvent[] = [];
      for (const place of places) {
        const length = table.lengths[place]!;
        const bytes = Buffer.alloc(length);
        const { bytesRead } = await handle.read(bytes, 0, length, table.starts[place]!);
        this.bytesRead += bytesRead;
        if (bytesRead !== length) return null;
        let event: JournalEvent;
        try {
          event = JSON.parse(bytes.toString("utf-8")) as JournalEvent;
        } catch {
          return null;
        }
        if (event?.id !== index.idAt(place)) return null;
        out.push(event);
      }
      return out;
    } finally {
      await handle.close();
    }
  }

  /** The events of a block of a journal, from its last line back to its first: the block read in one go. */
  async *block(index: JournalIndex, block: JournalBlock): AsyncGenerator<ScannedLine> {
    const length = Math.min(block.end, index.key.size) - block.start;
    if (length <= 0) return;
    const handle = await openFound(index.file);
    let chunk: Buffer;
    try {
      const buffer = Buffer.alloc(length);
      let bytesRead: number;
      try {
        ({ bytesRead } = await handle.read(buffer, 0, length, block.start));
      } catch (error) {
        throw new JournalUnreadable(reasonOf(error));
      }
      this.bytesRead += bytesRead;
      chunk = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    for (let to = chunk.length; to > 0;) {
      const at = chunk.lastIndexOf(NEWLINE, to - 1);
      const line = scanned(chunk, at + 1, to, block.start + at + 1);
      if (line) yield line;
      to = at;
    }
  }

  /**
   * The event whose line starts at `offset` of a journal, read from the file;
   * null when no line starts there or it is no event.
   */
  async lineAt(index: JournalIndex, offset: number): Promise<ScannedLine | null> {
    if (offset < 0 || offset >= index.key.size) return null;
    const handle = await openFound(index.file);
    try {
      const from = Math.max(0, offset - 1);
      const parts: Buffer[] = [];
      for (let position = from; position < index.key.size;) {
        const buffer = Buffer.alloc(Math.min(SCAN_BYTES, index.key.size - position));
        let bytesRead: number;
        try {
          ({ bytesRead } = await handle.read(buffer, 0, buffer.length, position));
        } catch (error) {
          throw new JournalUnreadable(reasonOf(error));
        }
        this.bytesRead += bytesRead;
        if (bytesRead === 0) break;
        const read = buffer.subarray(0, bytesRead);
        parts.push(read);
        position += bytesRead;
        if (read.indexOf(NEWLINE, parts.length === 1 && offset > 0 ? 1 : 0) !== -1) break;
      }
      const bytes = Buffer.concat(parts);
      // A line starts there: at the file's start, or after an end of line.
      if (offset > 0 && bytes[0] !== NEWLINE) return null;
      const head = offset - from;
      const end = bytes.indexOf(NEWLINE, head);
      return scanned(bytes, head, end === -1 ? bytes.length : end, offset);
    } finally {
      await handle.close();
    }
  }

  /**
   * The events of a journal from its last line backwards, each with where
   * its line starts: what a page of a journal whose lines are not kept is
   * read from, as far as the page goes. Reads the file as far as the index
   * read it.
   */
  async *backwards(index: JournalIndex, from = index.key.size): AsyncGenerator<ScannedLine> {
    const handle = await openFound(index.file);
    try {
      let position = Math.min(from, index.key.size);
      // The start of a line that began before `position`, read already.
      let carry: Buffer = Buffer.alloc(0);
      const buffer = Buffer.alloc(SCAN_BYTES);
      while (position > 0) {
        const start = Math.max(0, position - SCAN_BYTES);
        let bytesRead: number;
        try {
          ({ bytesRead } = await handle.read(buffer, 0, position - start, start));
        } catch (error) {
          throw new JournalUnreadable(reasonOf(error));
        }
        this.bytesRead += bytesRead;
        if (bytesRead !== position - start) break;
        const chunk = Buffer.concat([buffer.subarray(0, bytesRead), carry]);
        let to = chunk.length;
        while (to > 0) {
          const at = chunk.lastIndexOf(NEWLINE, to - 1);
          if (at === -1) break;
          const line = scanned(chunk, at + 1, to, start + at + 1);
          if (line) yield line;
          to = at;
        }
        carry = Buffer.from(chunk.subarray(0, to));
        position = start;
      }
      if (position === 0 && carry.length > 0) {
        const line = scanned(carry, 0, carry.length, 0);
        if (line) yield line;
      }
    } finally {
      await handle.close();
    }
  }
}

const EMPTY = 0;
const UNPARSED = 1;
const NOT_EVENT = 2;

/** The event a line is, or why it is none: empty, not JSON, or not an event this version reads. */
function parseLine(chunk: Buffer, from: number, to: number): JournalEvent | typeof EMPTY | typeof UNPARSED | typeof NOT_EVENT {
  let end = to;
  if (end > from && chunk[end - 1] === 0x0d) end -= 1;
  const text = chunk.toString("utf-8", from, end).trim();
  if (text === "") return EMPTY;
  let event: unknown;
  try {
    event = JSON.parse(text);
  } catch {
    return UNPARSED;
  }
  return isJournalEvent(event) ? (event as JournalEvent) : NOT_EVENT;
}
