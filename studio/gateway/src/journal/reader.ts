// ---------------------------------------------------------------------------
// A unit's journal, read without reading it whole at every request (#228)
// ---------------------------------------------------------------------------
// The journal route read and parsed a unit's whole `journal/events.jsonl` at
// every request, whatever the limit, and a film's history is hundreds of
// units with thousands of lines each. This keeps, for each journal read, an
// index of its lines: where each event's line is in the file, its id and its
// kind. A page reads only its own lines.
//
// What the index remembers is keyed on what says the file is the same one,
// as `rememberedDigest` (studio/runtime/src/execution/takes.ts) keys a file's
// digest: its device and inode, its size, its mtime and its ctime. A file
// that only grew (the journal is appended to) is read from where the index
// stopped, after checking that the byte before is still the end of a line; a
// file that is another one, shrank, or changed at the same size is indexed
// again. The index never serves a line it has not checked against the file:
// each line read is parsed and its id compared with the one indexed, and a
// difference indexes the file again.
//
// It is bounded: at most `maxLines` lines are indexed across all journals,
// the least recently read journals forgotten first. A line costs about 45
// bytes (its id, its place, its kind), so the default bound, a million lines,
// is some 45 MB. A journal is read in chunks, the event loop free between
// them.
//
// A line is an event when it parses and journal-event.schema.json takes it
// (isJournalEvent): one that does not is counted (`malformed`), never served.
// An empty line is nothing. The last line of a file with no end of line yet
// is read when it parses (a hand-written last line), and not counted when it
// does not (a line being appended): it is read again when the file grows.
// ---------------------------------------------------------------------------

import { open, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import type { JournalEvent } from "@studio/contracts/bindings/ts/journal-event.ts";

export type { JournalEvent };

/** How many lines are indexed across all journals, by default. */
export const DEFAULT_MAX_LINES = 1_000_000;

/** How much of a file is read at a time while indexing it. */
const CHUNK_BYTES = 1 << 20;

/** The 26 characters after `evt_`. */
const ID_BYTES = 26;
const ID_PREFIX = "evt_";
const NEWLINE = 0x0a;

/** What says a file is the same one. */
interface FileKey {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

const keyOf = (s: Stats): FileKey => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs });

/** A growable array of numbers, typed. */
class Column<T extends Float64Array | Uint32Array | Uint16Array> {
  constructor(private make: (size: number) => T, public data: T = make(64)) {}
  push(index: number, value: number): void {
    if (index >= this.data.length) {
      const bigger = this.make(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[index] = value;
  }
}

/** The kinds met, each a small number: an index keeps two bytes a line for its kind. */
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

/** One journal, indexed. Its lines are its events, in the order of the file. */
export class JournalIndex {
  key: FileKey;
  /** How many bytes are indexed: up to the end of the last whole line. */
  end = 0;
  /** Whether a last line with no end of line was indexed: it is read again, whole, once the file grows. */
  tail = false;
  /** How many events. */
  count = 0;
  /** Lines that are not an event this version reads. */
  malformed = 0;
  ids = Buffer.alloc(64 * ID_BYTES);
  starts = new Column((n) => new Float64Array(n));
  lengths = new Column((n) => new Uint32Array(n));
  kinds = new Column((n) => new Uint16Array(n));
  /** The events' places in the order of their ids. */
  sorted = new Column((n) => new Uint32Array(n));
  used = 0;

  constructor(readonly file: string, key: FileKey) {
    this.key = key;
  }

  /** The id of the event at a place, as `evt_…`. */
  idAt(index: number): string {
    return ID_PREFIX + this.ids.toString("latin1", index * ID_BYTES, (index + 1) * ID_BYTES);
  }

  kindAt(index: number): string {
    return KINDS[this.kinds.data[index]!]!;
  }

  private compareAt(a: number, b: number): number {
    return this.ids.compare(this.ids, b * ID_BYTES, (b + 1) * ID_BYTES, a * ID_BYTES, (a + 1) * ID_BYTES);
  }

  /** -1, 0 or 1 as the id at a place is lower, the same or higher than `id` (its 26 characters). */
  private compareTo(index: number, id: Buffer): number {
    return this.ids.compare(id, 0, ID_BYTES, index * ID_BYTES, (index + 1) * ID_BYTES);
  }

  add(id: string, start: number, length: number, type: string): void {
    const at = this.count;
    if ((at + 1) * ID_BYTES > this.ids.length) {
      const bigger = Buffer.alloc(this.ids.length * 2);
      this.ids.copy(bigger);
      this.ids = bigger;
    }
    this.ids.write(id.slice(ID_PREFIX.length), at * ID_BYTES, ID_BYTES, "latin1");
    this.starts.push(at, start);
    this.lengths.push(at, length);
    this.kinds.push(at, kindNumber(type));
    // Ids grow along the file, but for two writers in one millisecond: sort only then.
    const last = at > 0 ? this.sorted.data[at - 1]! : -1;
    this.sorted.push(at, at);
    this.count = at + 1;
    if (last >= 0 && this.compareAt(last, at) > 0) this.resort = true;
  }

  /** Whether `sorted` must be sorted again before it is read. */
  resort = false;

  /** Put `sorted` in the order of the ids, when lines came in another. */
  settle(): void {
    if (!this.resort) return;
    const order = Array.from(this.sorted.data.subarray(0, this.count));
    order.sort((a, b) => this.compareAt(a, b) || a - b);
    this.sorted.data.set(order);
    this.resort = false;
  }

  /** How many events have an id lower than `id`. */
  below(id: string): number {
    const wanted = Buffer.from(id.slice(ID_PREFIX.length), "latin1");
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.compareTo(this.sorted.data[mid]!, wanted) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The place of the event with this id in the file's order, or -1. */
  placeOf(id: string): number {
    const at = this.below(id);
    if (at < this.count) {
      const index = this.sorted.data[at]!;
      if (this.idAt(index) === id) return index;
    }
    return -1;
  }

  /** The place in the file's order of the event `rank` places below the highest id. */
  byRank(rank: number): number {
    return this.sorted.data[rank]!;
  }
}

/** A journal that cannot be read: its reason names no path of the machine. */
export class JournalUnreadable extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "JournalUnreadable";
  }
}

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

/**
 * The journals of a library, each indexed once and kept current. One
 * reading of a journal at a time.
 */
export class JournalReader {
  private readonly indexes = new Map<string, JournalIndex>();
  private readonly busy = new Map<string, Promise<unknown>>();
  private lines = 0;
  private clock = 0;
  readonly maxLines: number;

  constructor(options: { maxLines?: number } = {}) {
    this.maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  }

  /** How many lines the indexes hold now. */
  get indexedLines(): number {
    return this.lines;
  }

  /** How many journals are indexed now. */
  get indexedJournals(): number {
    return this.indexes.size;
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
   * The journal at `file`, indexed as the file is now; null when there is no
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
    const same = index && index.key.dev === key.dev && index.key.ino === key.ino;
    if (index && same && index.key.size === key.size && index.key.mtimeMs === key.mtimeMs && index.key.ctimeMs === key.ctimeMs) {
      index.used = ++this.clock;
      return index;
    }
    try {
      if (index && same && !index.tail && key.size > index.key.size && (await this.endsALine(file, index.end))) {
        // Appended to: read what came after.
        this.lines -= index.count;
        await this.read(index, key);
        this.lines += index.count;
      } else {
        this.forget(file);
        index = new JournalIndex(file, key);
        await this.read(index, key);
        this.indexes.set(file, index);
        this.lines += index.count;
      }
    } catch (error) {
      this.forget(file);
      if (error instanceof JournalUnreadable) throw error;
      throw new JournalUnreadable(reasonOf(error));
    }
    index.used = ++this.clock;
    this.bound(index);
    return index;
  }

  /** Whether the byte before `end` is an end of line: what was indexed is still there. */
  private async endsALine(file: string, end: number): Promise<boolean> {
    if (end === 0) return true;
    const handle = await open(file, "r");
    try {
      const byte = Buffer.alloc(1);
      const { bytesRead } = await handle.read(byte, 0, 1, end - 1);
      return bytesRead === 1 && byte[0] === NEWLINE;
    } finally {
      await handle.close();
    }
  }

  /** Index the file from where the index stopped to `key.size`. */
  private async read(index: JournalIndex, key: FileKey): Promise<void> {
    const handle = await open(index.file, "r");
    try {
      let position = index.end;
      let carry: Buffer = Buffer.alloc(0);
      let carryStart = position;
      const buffer = Buffer.alloc(CHUNK_BYTES);
      while (position < key.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK_BYTES, key.size - position), position);
        if (bytesRead === 0) break;
        const chunk = carry.length > 0 ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
        const chunkStart = carry.length > 0 ? carryStart : position;
        position += bytesRead;
        let lineStart = 0;
        for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, lineStart)) {
          this.line(index, chunk, lineStart, at, chunkStart + lineStart);
          lineStart = at + 1;
        }
        index.end = chunkStart + lineStart;
        carry = Buffer.from(chunk.subarray(lineStart));
        carryStart = chunkStart + lineStart;
      }
      // A last line with no end of line: read when it parses, and again, whole, when the file grows.
      index.tail = false;
      if (carry.length > 0 && this.line(index, carry, 0, carry.length, carryStart, true)) index.tail = true;
      index.key = key;
      index.settle();
    } finally {
      await handle.close();
    }
  }

  /** Index one line; whether it was an event. A last line that does not parse yet is not counted. */
  private line(index: JournalIndex, chunk: Buffer, from: number, to: number, start: number, last = false): boolean {
    let end = to;
    if (end > from && chunk[end - 1] === 0x0d) end -= 1;
    const text = chunk.toString("utf-8", from, end).trim();
    if (text === "") return false;
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      if (!last) index.malformed += 1;
      return false;
    }
    if (!isJournalEvent(event)) {
      index.malformed += 1;
      return false;
    }
    const { id, type } = event as { id: string; type: string };
    index.add(id, start, to - from, type);
    return true;
  }

  private forget(file: string): void {
    const index = this.indexes.get(file);
    if (!index) return;
    this.lines -= index.count;
    this.indexes.delete(file);
  }

  /** Forget the least recently read journals until the bound holds, never the one just read. */
  private bound(keep: JournalIndex): void {
    if (this.lines <= this.maxLines) return;
    const order = [...this.indexes.values()].filter((index) => index !== keep).sort((a, b) => a.used - b.used);
    for (const index of order) {
      if (this.lines <= this.maxLines) break;
      this.forget(index.file);
    }
  }

  /**
   * The events at these places of an indexed journal, read from the file and
   * checked against the index: a line that is no longer the one indexed
   * indexes the journal again, once, and is read from that.
   */
  async events(index: JournalIndex, places: number[]): Promise<JournalEvent[]> {
    const read = await this.readPlaces(index, places);
    if (read) return read;
    const again = await this.exclusive(index.file, async () => {
      this.forget(index.file);
      return this.refresh(index.file);
    });
    if (!again) throw new JournalUnreadable("it was removed while it was read");
    const ids = places.map((place) => index.idAt(place));
    const retried = await this.readPlaces(again, ids.map((id) => again.placeOf(id)));
    if (!retried) throw new JournalUnreadable("it changed while it was read");
    return retried;
  }

  private async readPlaces(index: JournalIndex, places: number[]): Promise<JournalEvent[] | null> {
    if (places.length === 0) return [];
    if (places.some((place) => place < 0)) return null;
    let handle;
    try {
      handle = await open(index.file, "r");
    } catch (error) {
      throw new JournalUnreadable(reasonOf(error));
    }
    try {
      const out: JournalEvent[] = [];
      for (const place of places) {
        const length = index.lengths.data[place]!;
        const bytes = Buffer.alloc(length);
        const { bytesRead } = await handle.read(bytes, 0, length, index.starts.data[place]!);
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
}
