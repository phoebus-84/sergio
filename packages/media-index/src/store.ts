// ---------------------------------------------------------------------------
// An index on disk: rows, vectors, and the one small file that says how much
// of both counts
// ---------------------------------------------------------------------------
//   index.json           with its own CRC-32, the model, the dimension, the generation, how many
//                        vectors and how many bytes of rows are committed
//   rows.<gen>.jsonl     one line per change: an item put, or one dropped
//   vectors.<gen>.f32    normalised float32, little-endian, one after another
//
// Rows and vectors are only ever appended after what index.json counts, then
// index.json is replaced in one rename. A crash at any point leaves the index
// as it was before the write: what lies past the counts was never committed,
// and the next write goes over it. When more vectors are dead than alive the
// live ones are copied into the next generation, the same way.
//
// The vectors are never read whole: a question reads the slots it needs.
//
// A row's line carries the CRC-32 of its text, and a row that of each of its
// vectors: bytes that changed since they were written are damage, never
// another item's picture. It costs about a microsecond a vector read.
// ---------------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { crc32 } from "node:zlib";
import { MediaIndexError, throwIfAborted } from "./errors.js";
import { atOnce, giveWay, withPauses } from "./pauses.js";

const FORMAT = 3;
const HEAD = "index.json";
const LOCK = "writer.lock";
const FLOAT = 4;
/** Fewer dead vectors than this are not worth a copy. */
const COMPACT_FROM = 1024;
const READ_SLOTS = 1024;

interface Head {
  format: number;
  model: string;
  dimension: number;
  generation: number;
  slots: number;
  rowsBytes: number;
}

export interface Row {
  id: string;
  /** What the item was built from: the same stamp, the same vectors. */
  stamp: string;
  /** The item's own words. */
  words: string;
  /** The caller's own, kept as JSON. */
  meta: unknown;
  /** The instant of each vector, seconds; null for a still. */
  at: (number | null)[];
  /** Where its vectors start. */
  slot: number;
  /** The CRC-32 of each vector's bytes. */
  sums: number[];
}

export interface Change {
  put?: readonly { id: string; stamp: string; words: string; meta: unknown; at: (number | null)[]; vectors: readonly Float32Array[] }[];
  /** New words, meta or both for items whose vectors stay. */
  update?: readonly { id: string; words?: string; meta?: unknown }[];
  remove?: readonly string[];
}

const rowsFile = (dir: string, generation: number): string => join(dir, `rows.${generation}.jsonl`);
const vectorsFile = (dir: string, generation: number): string => join(dir, `vectors.${generation}.f32`);
const damaged = (): MediaIndexError => new MediaIndexError("the index on disk is not whole: build it again", "damaged");
const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * What is at a name of the index is the index's own: a link is neither read
 * nor written through, and is a person's to remove, since making the index
 * again would meet it again.
 */
function own(dir: string, name: string, kind: "file" | "folder" = "file"): void {
  const there = lstatSync(join(dir, name), { throwIfNoEntry: false });
  if (!there || (kind === "file" ? there.isFile() : there.isDirectory())) return;
  const what = there.isSymbolicLink() ? "a link" : there.isDirectory() ? "a folder" : there.isFile() ? "a file" : "neither a file nor a folder";
  const place = [basename(dirname(dir)), basename(dir), name].join("/");
  throw new MediaIndexError(`${place} is ${what}, where the index keeps ${kind === "file" ? "a file" : "a folder"} of its own: remove it, then try again`, "in-the-way");
}

function readHead(dir: string): Head | null {
  own(dir, HEAD);
  let text: string;
  try {
    text = readFileSync(join(dir, HEAD), "utf-8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  let head: Partial<Head> | null = null;
  try {
    const said = JSON.parse(text) as { head: Partial<Head>; sum: string };
    if (said.sum === sumOf(JSON.stringify(said.head))) head = said.head;
  } catch { /* said below */ }
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!head || head.format !== FORMAT || typeof head.model !== "string" || !count(head.dimension) || head.dimension === 0 ||
    !count(head.generation) || !count(head.slots) || !count(head.rowsBytes)) {
    throw new MediaIndexError("the index on disk cannot be read: build it again", "damaged");
  }
  return head as Head;
}

function* readRows(dir: string, head: Head): Generator<void, Map<string, Row>> {
  for (const file of [rowsFile(dir, head.generation), vectorsFile(dir, head.generation)]) own(dir, basename(file));
  const bytes = readFileSync(rowsFile(dir, head.generation));
  if (bytes.length < head.rowsBytes || statSync(vectorsFile(dir, head.generation)).size < head.slots * head.dimension * FLOAT) throw damaged();
  const rows = new Map<string, Row>();
  let lines = 0;
  for (let from = 0, to; from < head.rowsBytes; from = to + 1) {
    to = bytes.indexOf(10, from);
    if (to < 0 || to >= head.rowsBytes) throw damaged();
    const line = bytes.toString("utf-8", from, to);
    if (++lines % 64 === 0) yield;
    let change: Row | { drop: string };
    if (line.slice(0, 9) !== `${sumOf(line.slice(9))} `) throw damaged();
    try {
      change = JSON.parse(line.slice(9)) as Row | { drop: string };
    } catch {
      throw damaged();
    }
    if ("drop" in change) {
      rows.delete(change.drop);
      continue;
    }
    if (!Array.isArray(change.at) || !Array.isArray(change.sums) || change.sums.length !== change.at.length ||
      !Number.isSafeInteger(change.slot) || change.slot < 0 || change.slot + change.at.length > head.slots) throw damaged();
    rows.set(change.id, change);
  }
  return rows;
}

function syncFolder(dir: string): void {
  // Windows opens no folder; there the rename is as durable as the system makes it.
  if (process.platform === "win32") return;
  const descriptor = openSync(dir, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeAt(file: string, offset: number, chunks: Iterable<Uint8Array>): number {
  own(dirname(file), basename(file));
  const descriptor = openSync(file, lstatSync(file, { throwIfNoEntry: false }) ? "r+" : "wx+");
  try {
    let at = offset;
    for (const chunk of chunks) {
      let done = 0;
      while (done < chunk.length) done += writeSync(descriptor, chunk, done, chunk.length - done, at + done);
      at += chunk.length;
    }
    fsyncSync(descriptor);
    return at;
  } finally {
    closeSync(descriptor);
  }
}

const bytesOf = (vector: Float32Array): Uint8Array => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
const sumOf = (text: string): string => crc32(text).toString(16).padStart(8, "0");
const lineOf = (change: Row | { drop: string }): string => {
  const text = JSON.stringify(change);
  return `${sumOf(text)} ${text}\n`;
};

export class Store {
  private summed: { of: ReadonlyMap<string, Row>; by: Map<number, number> } | undefined;

  private constructor(readonly dir: string, private head: Head, private held: Map<string, Row>) {}

  /** The index of this model in `dir`, empty when there is none. */
  static open(dir: string, model: string, dimension: number): Store {
    return atOnce(Store.opening(dir, model, dimension));
  }

  /** The same, giving the thread back as it reads. */
  static load(dir: string, model: string, dimension: number, signal?: AbortSignal): Promise<Store> {
    return withPauses(Store.opening(dir, model, dimension), signal);
  }

  private static *opening(dir: string, model: string, dimension: number): Generator<void, Store> {
    // Between reading index.json and its files a writer may have moved on to the next generation.
    for (let attempt = 0; ; attempt++) {
      const head = readHead(dir) ?? { format: FORMAT, model, dimension, generation: 0, slots: 0, rowsBytes: 0 };
      if (head.model !== model || head.dimension !== dimension) {
        throw new MediaIndexError(
          `the index was built with the model ${head.model} (${head.dimension} numbers a picture), not ${model} (${dimension}): ` +
          "two models' vectors cannot be compared, so it has to be built again", "other-model");
      }
      if (head.generation === 0) {
        // Where its first write goes.
        for (const file of [rowsFile(dir, 1), vectorsFile(dir, 1)]) own(dir, basename(file));
        return new Store(dir, head, new Map());
      }
      try {
        return new Store(dir, head, yield* readRows(dir, head));
      } catch (error) {
        if (!isMissing(error)) throw error;
        if (attempt >= 3) throw damaged();
      }
    }
  }

  /** Delete an index and nothing else that may be in its folder. */
  static async remove(dir: string): Promise<void> {
    if (!statSync(dir, { throwIfNoEntry: false })) return;
    await locked(dir, async () => {
      rmSync(join(dir, HEAD), { force: true });
      sweep(dir, null);
    });
  }

  get model(): string { return this.head.model; }
  get dimension(): number { return this.head.dimension; }
  get rows(): ReadonlyMap<string, Row> { return this.held; }

  /** Everything in `change`, or nothing of it. */
  async commit(change: Change): Promise<void> {
    // Many small writes one after another hold a thread as one long one does.
    await giveWay();
    mkdirSync(this.dir, { recursive: true });
    await locked(this.dir, async (stillHeld) => {
      const now = readHead(this.dir);
      const same = now ? now.model === this.head.model && now.generation === this.head.generation && now.slots === this.head.slots && now.rowsBytes === this.head.rowsBytes
        : this.head.generation === 0;
      if (!same) {
        // Another process wrote since: its changes are kept, and ours go on top.
        const fresh = Store.open(this.dir, this.head.model, this.head.dimension);
        this.head = fresh.head;
        this.held = fresh.held;
      }
      const rows = new Map(this.held);
      const lines: string[] = [];
      const vectors: Float32Array[] = [];
      let slots = this.head.slots;
      await withPauses((function* () {
        for (const id of change.remove ?? []) {
          if (rows.delete(id)) lines.push(lineOf({ drop: id }));
          if (lines.length % 64 === 0) yield;
        }
        for (const { id, words, meta } of change.update ?? []) {
          const row = rows.get(id);
          if (!row) continue;
          const next = { ...row, ...(words === undefined ? {} : { words }), ...(meta === undefined ? {} : { meta }) };
          rows.set(id, next);
          lines.push(lineOf(next));
          if (lines.length % 64 === 0) yield;
        }
        for (const { vectors: own, ...item } of change.put ?? []) {
          const row: Row = { ...item, slot: slots, sums: own.map((vector) => crc32(bytesOf(vector))) };
          rows.set(item.id, row);
          lines.push(lineOf(row));
          vectors.push(...own);
          slots += own.length;
          if (lines.length % 64 === 0) yield;
        }
      })());
      if (lines.length === 0 && now) return;

      const live = [...rows.values()].reduce((sum, row) => sum + row.at.length, 0);
      const dead = slots - live;
      const first = this.head.generation === 0;
      const generation = Math.max(this.head.generation, 1);
      const rowsBytes = writeAt(rowsFile(this.dir, generation), this.head.rowsBytes, [Buffer.from(lines.join(""), "utf-8")]);
      writeAt(vectorsFile(this.dir, generation), this.head.slots * this.dimension * FLOAT, (function* () { for (const vector of vectors) yield bytesOf(vector); })());
      stillHeld();
      this.publish({ ...this.head, generation, slots, rowsBytes }, rows);
      if (first) sweep(this.dir, generation);
      if (dead > COMPACT_FROM && dead > live) {
        // The change is in already: a copy that fails (a full disk) costs only the room it would have freed.
        await this.compact(stillHeld).catch(() => sweep(this.dir, this.head.generation));
      }
    });
  }

  private publish(head: Head, rows: Map<string, Row>): void {
    const partial = join(this.dir, `${HEAD}.${process.pid}.part`);
    writeAt(partial, 0, [Buffer.from(`${JSON.stringify({ head, sum: sumOf(JSON.stringify(head)) })}\n`, "utf-8")]);
    renameSync(partial, join(this.dir, HEAD));
    syncFolder(this.dir);
    this.head = head;
    this.held = rows;
  }

  private async compact(stillHeld: () => void): Promise<void> {
    const generation = this.head.generation + 1;
    for (const file of [rowsFile(this.dir, generation), vectorsFile(this.dir, generation)]) rmSync(file, { force: true });
    const rows = new Map<string, Row>();
    const order = [...this.held.values()].sort((a, b) => a.slot - b.slot);
    let slots = 0;
    let offset = 0;
    writeAt(vectorsFile(this.dir, generation), 0, []);
    // As the vectors are read, in blocks: never all of them at once.
    await this.scan(order.flatMap((row) => row.at.map((_, k) => row.slot + k)), (block, positions) => {
      const packed = new Float32Array(positions.length * this.dimension);
      positions.forEach((position, k) => packed.set(block.subarray(position, position + this.dimension), k * this.dimension));
      offset = writeAt(vectorsFile(this.dir, generation), offset, [bytesOf(packed)]);
    });
    const lines: string[] = [];
    await withPauses((function* () {
      for (const row of order) {
        const moved = { ...row, slot: slots };
        rows.set(row.id, moved);
        slots += row.at.length;
        if (lines.push(lineOf(moved)) % 64 === 0) yield;
      }
    })());
    const rowsBytes = writeAt(rowsFile(this.dir, generation), 0, [Buffer.from(lines.join(""), "utf-8")]);
    stillHeld();
    this.publish({ ...this.head, generation, slots, rowsBytes }, rows);
    sweep(this.dir, generation);
  }

  /**
   * Hand `visit` the vectors of `slots` (ascending), a block at a time:
   * `positions[k]` is where the k-th slot of this call starts in `block`, and
   * `from` its place in `slots`. A stretch no slot is in is not read.
   */
  async scan(slots: readonly number[], visit: (block: Float32Array, positions: readonly number[], from: number) => void, signal?: AbortSignal): Promise<void> {
    if (slots.length === 0) return;
    const { dimension } = this;
    const sums = this.sums();
    let file: FileHandle;
    try {
      file = await open(vectorsFile(this.dir, this.head.generation), "r");
    } catch (error) {
      if (isMissing(error)) throw new MediaIndexError("the index was written again while it was read: ask again", "busy");
      throw error;
    }
    try {
      const buffer = new Float32Array(READ_SLOTS * dimension);
      for (let from = 0; from < slots.length;) {
        throwIfAborted(signal);
        const start = slots[from]!;
        let to = from + 1;
        // Together while they are close: a gap shorter than a seek is worth reads on.
        while (to < slots.length && slots[to]! - start < READ_SLOTS && slots[to]! - slots[to - 1]! <= 16) to++;
        const length = (slots[to - 1]! - start + 1) * dimension * FLOAT;
        const bytes = new Uint8Array(buffer.buffer, 0, length);
        for (let done = 0; done < length;) {
          const { bytesRead } = await file.read(bytes, done, length - done, start * dimension * FLOAT + done);
          if (bytesRead === 0) throw damaged();
          done += bytesRead;
        }
        for (let k = from; k < to; k++) {
          const at = (slots[k]! - start) * dimension * FLOAT;
          if (crc32(bytes.subarray(at, at + dimension * FLOAT)) !== sums.get(slots[k]!)) throw damaged();
        }
        visit(buffer, slots.slice(from, to).map((slot) => (slot - start) * dimension), from);
        from = to;
      }
    } finally {
      await file.close();
    }
  }

  /** Each living slot's sum. */
  private sums(): Map<number, number> {
    if (this.summed?.of !== this.held) {
      const by = new Map<number, number>();
      for (const row of this.held.values()) row.sums.forEach((sum, k) => by.set(row.slot + k, sum));
      this.summed = { of: this.held, by };
    }
    return this.summed.by;
  }

  /** Copies of the vectors of `slots`, in the order asked. */
  async vectors(slots: readonly number[], signal?: AbortSignal): Promise<Float32Array[]> {
    const order = slots.map((slot, k) => ({ slot, k })).sort((a, b) => a.slot - b.slot);
    const out = new Array<Float32Array>(slots.length);
    await this.scan(order.map(({ slot }) => slot), (block, positions, from) => {
      positions.forEach((position, k) => { out[order[from + k]!.k] = block.slice(position, position + this.dimension); });
    }, signal);
    return out;
  }
}

/** Remove the files of every generation but `keep`; one still open on Windows is left for the next time. */
function sweep(dir: string, keep: number | null): void {
  for (const name of readdirSync(dir)) {
    const generation = /^(?:rows\.(\d+)\.jsonl|vectors\.(\d+)\.f32)$/.exec(name);
    if (generation ? Number(generation[1] ?? generation[2]) === keep : !/^index\.json\.\d+\.part$/.test(name)) continue;
    try {
      rmSync(join(dir, name), { force: true });
    } catch { /* left */ }
  }
}

// ── One writer at a time ────────────────────────────────────────────────────
//
// The lock is a folder with one file in it, named by its holder's token. Both
// are made beside and renamed into place in one step, so a lock is never
// there without saying whose it is, and a folder with something in it is not
// renamed over: one writer wins. Giving it back, or taking away one left
// behind, removes *that token's* file and then the folder, which goes only
// when it is empty: whoever comes second, or late, removes nothing of another
// writer's. (A folder, not a hard link: disks formatted for cameras have none.)

/** Another process's write takes milliseconds, a compaction seconds. */
const WAIT_MS = 30_000;
/** No write takes this long: an older lock was left behind, whatever process has its number now. */
const STALE_MS = 10 * 60_000;

interface Holder { pid: number; host: string }

/** The token of who holds the lock; null for nobody (no folder, or one emptied by a writer that died there). */
function holding(lock: string): string | null {
  try {
    return readdirSync(lock).find((name) => name.endsWith(".json"))?.slice(0, -".json".length) ?? null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function letGo(lock: string, token: string | null): void {
  if (token !== null) {
    try {
      unlinkSync(join(lock, `${token}.json`));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  try {
    rmdirSync(lock);
  } catch { /* gone, or another writer's already */ }
}

/** Whether the lock was left by a process that is gone. */
function abandoned(lock: string, token: string): boolean {
  const file = join(lock, `${token}.json`);
  try {
    if (Date.now() - statSync(file).mtimeMs > STALE_MS) return true;
    const holder = JSON.parse(readFileSync(file, "utf-8")) as Holder;
    if (holder.host !== hostname()) return false;
    process.kill(holder.pid, 0);
    return false;
  } catch (error) {
    // No such process; or given back while we looked, which the next try finds.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function locked<T>(dir: string, work: (stillHeld: () => void) => Promise<T>): Promise<T> {
  const lock = join(dir, LOCK);
  own(dir, LOCK, "folder");
  const token = randomUUID();
  const until = Date.now() + WAIT_MS;
  const beside = `${lock}.${token}`;
  mkdirSync(beside);
  try {
    writeFileSync(join(beside, `${token}.json`), JSON.stringify({ pid: process.pid, host: hostname() } satisfies Holder));
    for (;;) {
      try {
        renameSync(beside, lock);
        break;
      } catch (error) {
        // How a system says that a folder with something in it is there; Windows says it of an empty one too.
        if (!["ENOTEMPTY", "EEXIST", "EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
      const holder = holding(lock);
      if (holder === null || abandoned(lock, holder)) letGo(lock, holder);
      if (Date.now() > until) throw new MediaIndexError("another process is writing the index and did not finish: try again", "busy");
      await delay(holder === null ? 1 : 20);
    }
  } catch (error) {
    rmSync(beside, { recursive: true, force: true });
    throw error;
  }
  try {
    // What a writer killed before it had the lock left beside it.
    for (const name of readdirSync(dir)) {
      if (name.startsWith(`${LOCK}.`) && Date.now() - (statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > STALE_MS) rmSync(join(dir, name), { recursive: true, force: true });
    }
    return await work(() => {
      if (holding(lock) !== token) throw new MediaIndexError("the index was not written: another process took its place. Try again", "busy");
    });
  } finally {
    letGo(lock, token);
  }
}
