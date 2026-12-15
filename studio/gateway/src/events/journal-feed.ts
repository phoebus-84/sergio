// ---------------------------------------------------------------------------
// Each line appended to a unit's journal, said on the event stream (#228)
// ---------------------------------------------------------------------------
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
//   in place by another file (a checkout, a copy over it) or cut shorter was
//   not appended to: its end is taken and nothing of it is said.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { unitKey, type UnitRef } from "@studio/film";
import { createEvent, type EventBus, type EventChannel, type EventSubscriber, type GatewayEvent } from "./bus.js";
import { unitAt } from "./production-watch.js";

const posix = (path: string): string => (sep === "/" ? path : path.split(sep).join("/"));
const JOURNAL = posix(JOURNAL_RELATIVE_PATH);
const CHUNK = 1 << 20;
const NEWLINE = 0x0a;

/** Where a journal was last read to: the file, and the byte after its last whole line. */
interface Place {
  dev: number;
  ino: number;
  offset: number;
}

export interface JournalFeedOptions {
  bus: EventBus;
  root: string;
  /** Said when a journal cannot be read; nothing is published for it then. */
  warn?: (message: string) => void;
}

/** The byte after the last newline of the file's first `size` bytes; 0 when it has none. */
async function lastLineEnd(file: string, size: number): Promise<number> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(CHUNK, size));
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - buffer.length);
      const { bytesRead } = await handle.read(buffer, 0, end - start, start);
      const at = buffer.subarray(0, bytesRead).lastIndexOf(NEWLINE);
      if (at >= 0) return start + at + 1;
      end = start;
    }
    return 0;
  } finally {
    await handle.close();
  }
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
    const taken: Array<{ file: string; dev: number; ino: number; size: number }> = [];
    for (const ref of units) {
      try {
        const file = join(episodePath(root, ref.channel, ref.series, ref.episode), JOURNAL_RELATIVE_PATH);
        const now = statSync(file);
        if (now.isFile()) taken.push({ file, dev: now.dev, ino: now.ino, size: now.size });
      } catch { /* no journal yet: its first line is said */ }
    }
    const work = (async () => {
      for (const { file, dev, ino, size } of taken) {
        try {
          this.places.set(file, { dev, ino, offset: await lastLineEnd(file, size) });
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
      ref = unitAt(root, folder);
      if (!ref) return;
      const dir = join(root, ...folder.split("/"));
      if (episodePath(root, ref.channel, ref.series, ref.episode) !== dir) return;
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

  /** Publish each whole line appended to the journal since it was last read. */
  private async readOn(ref: UnitRef, file: string): Promise<void> {
    let now;
    try {
      now = await stat(file);
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") {
        this.places.delete(file);
        return;
      }
      throw error;
    }
    if (!now.isFile()) return;
    const place = this.places.get(file);
    if (place && (place.dev !== now.dev || place.ino !== now.ino || now.size < place.offset)) {
      // Replaced or cut shorter: not appended to. Its lines are not said.
      this.places.set(file, { dev: now.dev, ino: now.ino, offset: await lastLineEnd(file, now.size) });
      return;
    }
    let offset = place?.offset ?? 0;
    if (now.size <= offset) {
      this.places.set(file, { dev: now.dev, ino: now.ino, offset });
      return;
    }
    const key = unitKey(ref);
    const handle = await open(file, "r");
    try {
      let carried = Buffer.alloc(0);
      let position = offset;
      const buffer = Buffer.alloc(CHUNK);
      while (position < now.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, now.size - position), position);
        if (bytesRead === 0) break;
        position += bytesRead;
        const text = carried.length > 0 ? Buffer.concat([carried, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
        let start = 0;
        for (let at = text.indexOf(NEWLINE); at >= 0; at = text.indexOf(NEWLINE, start)) {
          this.publishLine(key, text.subarray(start, at).toString("utf-8"));
          start = at + 1;
        }
        offset += start;
        carried = Buffer.from(text.subarray(start));
      }
    } finally {
      await handle.close();
      this.places.set(file, { dev: now.dev, ino: now.ino, offset });
    }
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
