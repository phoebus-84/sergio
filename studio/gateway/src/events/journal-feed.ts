// ---------------------------------------------------------------------------
// Each line appended to a unit's journal, said on the event stream (#228)
// ---------------------------------------------------------------------------
// And to that of a channel's or a series' own files, whose `unit` is then
// `<channel>/_/_` or `<channel>/<series>/_`.
//
// A journal is written by the gateway, the runtime, the CLI and the agent's
// tools, each from its own process. A client that showed a unit's history had
// to ask the journal again to learn that it grew. The workspace watcher
// already says when a journal file changed, whoever wrote it; this reads
// what was appended to it and publishes each new line as `pipeline`
// `journal.appended`, `{ unit, entry }`.
//
// - Lines already in a journal when the gateway starts are not said: `prime`
//   takes where each journal ends at once, when it is called, and no change
//   is read before it is done; a line appended after is said.
// - Each line is said once, in the order of the journal's lines: a journal
//   is read by one reading at a time, from where the last one stopped, up to
//   its last whole line (a line still being written is read when it ends).
// - A line that is no event this version reads (isJournalEvent) is not said.
// - A journal made after the start is read from its first line. One replaced
//   by another file (a checkout, a copy over it), cut shorter, or rewritten
//   in place (the last line read is no longer just before where it was read
//   to) was not appended to: its end is taken and nothing of it is said; the
//   lines appended after are.
// - A journal that took the place of one a person set aside (ADR-0142) goes on
//   from it: what was added to the old one since it was read is read in the file
//   that is kept, and the new one's first line and what comes after those it was
//   begun with are said; those were said before.
// - A known limit: a line appended in the same watcher window as such a
//   replacement or rewrite (the watcher says both as one change) is taken for
//   part of it and not said. Telling the two apart needs what the file held
//   before, line by line (every journal's ids kept, or every journal read
//   whole at the start), which this does not keep: a client that keeps a
//   unit's history reads a page again after a rewrite in any case.
// ---------------------------------------------------------------------------

import { constants, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, join, posix as slashed, sep } from "node:path";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH, SET_ASIDE, isAsideName } from "@studio/contracts/src/journal.mjs";
import type { JournalEvent, JournalSetAsideData } from "@studio/contracts/bindings/ts/journal-event.ts";
import { historyPath } from "@studio/contracts/src/layout.mjs";
import { levelItself, levelJournal } from "@studio/contracts/src/level-journal.mjs";
import { unitKey, type UnitRef } from "@studio/film";
import { createEvent, type EventBus, type EventChannel, type EventSubscriber, type GatewayEvent } from "./bus.js";
import { levelItselfAt, unitAt } from "./production-watch.js";

const posix = (path: string): string => (sep === "/" ? path : path.split(sep).join("/"));
const JOURNAL = posix(JOURNAL_RELATIVE_PATH);
const CHUNK = 1 << 20;
const NEWLINE = 0x0a;

/** How much of the last line read is kept, to know the file is still the one read. */
const TAIL_BYTES = 4096;

/**
 * Where a journal was last read to: the file, the byte after its last whole
 * line, and that line's last bytes (up to TAIL_BYTES, its end of line
 * included): a file rewritten in place, at the same inode and as long or
 * longer, no longer has them there, and was not appended to.
 */
interface Place {
  dev: number;
  ino: number;
  offset: number;
  tail: Buffer;
  /** The id its first line has, null while it has none: one rewritten has it still, and one that took its place another. Looked for once. */
  first?: string | null;
}

export interface JournalFeedOptions {
  bus: EventBus;
  root: string;
  /** Said when a journal cannot be read; nothing is published for it then. */
  warn?: (message: string) => void;
}

/** Where the last whole line ends of the first `size` bytes of an open journal, 0 when it has none, and that line's last bytes. */
async function placeIn(handle: FileHandle, { dev, ino }: { dev: number; ino: number }, size: number): Promise<Place> {
  const buffer = Buffer.alloc(Math.min(CHUNK, size));
  for (let end = size; end > 0;) {
    const start = Math.max(0, end - buffer.length);
    const { bytesRead } = await handle.read(buffer, 0, end - start, start);
    const at = buffer.subarray(0, bytesRead).lastIndexOf(NEWLINE);
    if (at >= 0) {
      const offset = start + at + 1;
      return { dev, ino, offset, tail: await bytesBefore(handle, offset) };
    }
    end = start;
  }
  return { dev, ino, offset: 0, tail: Buffer.alloc(0) };
}

/** Whether the bytes before where the journal was read to are the last line read: the file is still the one read. */
async function stillThere(handle: FileHandle, place: Place): Promise<boolean> {
  if (place.tail.length === 0) return true;
  const bytes = Buffer.alloc(place.tail.length);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, place.offset - place.tail.length);
  return bytesRead === bytes.length && bytes.equals(place.tail);
}

/** A file opened for `work`, by which alone it is read: another put in its place meanwhile is not read as its end. Null when nothing is there. */
async function reading<T>(file: string, work: (handle: FileHandle) => Promise<T>): Promise<T | null> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  try {
    return await work(handle);
  } finally {
    await handle.close();
  }
}

/** The last bytes of the line that ends just before `offset`, its end of line included. */
async function bytesBefore(handle: FileHandle, offset: number): Promise<Buffer> {
  const start = Math.max(0, offset - TAIL_BYTES);
  const bytes = Buffer.alloc(offset - start);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
  const read = bytes.subarray(0, bytesRead);
  // From the end of line before it, when it is there.
  const before = read.subarray(0, Math.max(0, read.length - 1)).lastIndexOf(NEWLINE);
  return Buffer.from(before >= 0 ? read.subarray(before + 1) : read);
}

/** What a journal that took the place of another says of it in its first line: how many lines it was begun with, and the names of those kept, oldest first. Null for any other. */
async function firstLine(handle: FileHandle): Promise<{ carried: number; kept: { name: string; bytes: number }[] } | null> {
  const buffer = Buffer.alloc(CHUNK);
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
  const end = buffer.subarray(0, bytesRead).indexOf(NEWLINE);
  if (end < 0) return null;
  try {
    const event = JSON.parse(buffer.toString("utf-8", 0, end)) as JournalEvent;
    if (!isJournalEvent(event) || event.type !== SET_ASIDE) return null;
    const { kept, carried } = event.data as unknown as JournalSetAsideData;
    return { carried: carried.lines, kept: kept.map(({ file, bytes }) => ({ name: slashed.basename(file), bytes })).filter(({ name }) => isAsideName(name)) };
  } catch {
    return null;
  }
}

/** The id of the first line. */
async function firstId(handle: FileHandle): Promise<string | null> {
  const buffer = Buffer.alloc(256);
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
  return /"id":"(evt_[0-9A-Z]{26})"/.exec(buffer.toString("utf-8", 0, bytesRead))?.[1] ?? null;
}

export class JournalFeed implements EventSubscriber {
  readonly channels: EventChannel[] = ["workspace"];
  private readonly places = new Map<string, Place>();
  private readonly busy = new Map<string, Promise<void>>();
  private ready: Promise<void> = Promise.resolve();
  private alive = true;

  constructor(private readonly options: JournalFeedOptions) {}

  /** Listen to the bus. Returns the feed, so the server can stop it. */
  start(): this {
    this.options.bus.subscribe(this);
    return this;
  }

  close(): void {
    this.alive = false;
    this.options.bus.unsubscribe(this);
  }

  isAlive(): boolean {
    return this.alive;
  }

  /**
   * Take where each of these units' journals ends now, so that none of the
   * lines already there is said. No change is read until this is done.
   */
  prime(units: UnitRef[]): Promise<void> {
    const { root } = this.options;
    // Where each journal ends is taken now, in one go, before any line can be
    // appended by this process: a line appended while the rest is worked out
    // lies past it, and is said.
    const taken: Array<{ ref: UnitRef; file: string; dev: number; ino: number; size: number }> = [];
    for (const ref of units) {
      try {
        const file = join(historyPath(root, ref), JOURNAL_RELATIVE_PATH);
        const now = statSync(file);
        if (now.isFile()) taken.push({ ref, file, dev: now.dev, ino: now.ino, size: now.size });
      } catch { /* no journal yet: its first line is said */ }
    }
    const work = (async () => {
      for (const { ref, file, dev, ino, size } of taken) {
        try {
          await this.holdLevel(ref);
          const place = await reading(file, async (handle) => {
            const now = await handle.stat();
            return { ...(await placeIn(handle, now, now.dev === dev && now.ino === ino ? size : now.size)), first: await firstId(handle) };
          });
          if (place) this.places.set(file, place);
        } catch { /* a journal that cannot be read now is taken as it is when it next changes */ }
      }
    })();
    this.ready = work;
    return work;
  }

  /** Settles once every reading asked so far is done. */
  async settled(): Promise<void> {
    await this.ready;
    while (this.busy.size > 0) await Promise.all([...this.busy.values()]);
  }

  send(event: GatewayEvent): void {
    if (event.type !== "file-changed" || typeof event.data.path !== "string") return;
    const path = posix(event.data.path);
    if (!path.endsWith(`/${JOURNAL}`)) return;
    const folder = path.slice(0, -JOURNAL.length - 1);
    const { root } = this.options;
    let ref: UnitRef | null;
    let file: string;
    try {
      ref = unitAt(root, folder) ?? levelItselfAt(root, folder);
      if (!ref) return;
      const dir = join(root, ...folder.split("/"));
      if (historyPath(root, ref) !== dir) return;
      file = join(dir, JOURNAL_RELATIVE_PATH);
    } catch {
      return;
    }
    const unit = ref;
    const removed = event.data.change === "removed";
    const before = this.busy.get(file) ?? Promise.resolve();
    const run = before
      .then(() => this.ready)
      .then(() => (removed ? void this.places.delete(file) : this.readOn(unit, file)))
      .catch((error: unknown) => {
        this.options.warn?.(
          `the journal of ${unitKey(unit)} could not be read for what was appended to it: ${(error as { code?: string }).code ?? String(error)}`,
        );
      });
    this.busy.set(file, run);
    void run.then(() => {
      if (this.busy.get(file) === run) this.busy.delete(file);
    });
  }

  /** A channel's or a series' own journal is a file in a real folder, or is not opened: throws. */
  private async holdLevel(ref: UnitRef): Promise<void> {
    const level = await levelItself(this.options.root, ref);
    if (level) await levelJournal(level);
  }

  /** Publish each whole line appended to the journal since it was last read. */
  private async readOn(ref: UnitRef, file: string): Promise<void> {
    await this.holdLevel(ref);
    const found = await reading(file, async (handle) => {
      const now = await handle.stat();
      if (!now.isFile()) return this.places.get(file);
      const place = this.places.get(file);
      const isSame = place && place.dev === now.dev && place.ino === now.ino && now.size >= place.offset && (await stillThere(handle, place));
      const first = (isSame ? place.first : null) ?? (await firstId(handle));
      if (isSame) return { ...(await this.sayFrom(unitKey(ref), handle, place, now)), first };
      const begun = await firstLine(handle);
      if (begun && place) await this.sayKept(unitKey(ref), file, place, begun.kept);
      // Where the one that was read is not there any more, what it alone said is missed; the first line of the new one is said, at which a client reads the unit's page again.
      const goesOn = begun !== null && place?.first !== first;
      // A new one is read from its first line, one that goes on from another from the lines that are its own.
      if (place === undefined || goesOn) return { ...(await this.sayFrom(unitKey(ref), handle, { ...now, offset: 0, tail: Buffer.alloc(0) }, now, begun?.carried)), first };
      // Replaced, cut shorter, or rewritten in place: not appended to. Its lines are not said.
      return { ...(await placeIn(handle, now, now.size)), first };
    });
    if (found) this.places.set(file, found);
    else this.places.delete(file);
  }

  /** Publish what was added, since `place` was read, to the journal that was set aside, and to any that was after it: nothing when none of them is the one that was read. */
  private async sayKept(key: string, file: string, place: Place, kept: readonly { name: string; bytes: number }[]): Promise<void> {
    let isFound = false;
    for (const { name, bytes } of kept) {
      await reading(join(dirname(file), name), async (handle) => {
        const there = await handle.stat();
        if (!there.isFile()) return;
        // A line that came to it as it was set aside is in the new one too.
        const now = { dev: there.dev, ino: there.ino, size: Math.min(there.size, bytes) };
        if (isFound) await this.sayFrom(key, handle, { ...now, offset: 0, tail: Buffer.alloc(0) }, now, (await firstLine(handle))?.carried, true);
        // Of one that had no line yet nothing but the file itself says it is the one.
        else if (now.size >= place.offset && (place.tail.length > 0 ? await stillThere(handle, place) : place.dev === now.dev && place.ino === now.ino)) {
          isFound = true;
          await this.sayFrom(key, handle, place, now, undefined, true);
        }
      });
    }
  }

  /** Publish the whole lines from `place` to the end: where that is. `carried`: so many after the first were said before. `isOver`: nothing more is added to it, and a last line with no end is one. */
  private async sayFrom(key: string, handle: FileHandle, place: Place, now: { dev: number; ino: number; size: number }, carried = 0, isOver = false): Promise<Place> {
    let { offset, tail } = place;
    let carry: Buffer = Buffer.alloc(0);
    let position = offset;
    let number = 0;
    const buffer = Buffer.alloc(Math.min(CHUNK, Math.max(1, now.size - offset)));
    while (position < now.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, now.size - position), position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const text = carry.length > 0 ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
      let start = 0;
      for (let at = text.indexOf(NEWLINE); at >= 0; at = text.indexOf(NEWLINE, start)) {
        if (number === 0 || number > carried) this.publishLine(key, text.subarray(start, at).toString("utf-8"));
        number += 1;
        tail = Buffer.from(text.subarray(Math.max(start, at + 1 - TAIL_BYTES), at + 1));
        start = at + 1;
      }
      offset += start;
      carry = Buffer.from(text.subarray(start));
    }
    if (isOver) this.publishLine(key, carry.toString("utf-8"));
    return { dev: now.dev, ino: now.ino, offset, tail };
  }

  private publishLine(unit: string, line: string): void {
    if (line.trim().length === 0) return;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!isJournalEvent(entry)) return;
    this.options.bus.publish(createEvent("pipeline", "journal.appended", { unit, entry }, unit));
  }
}
