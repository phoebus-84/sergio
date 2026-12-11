// Files to and from a machine as a tar stream, with nothing installed here.
//
// A job's inputs travel to a machine as one tar (or a few in parallel) that
// the machine's own `tar -xf -` unpacks; its results come back as a stream
// of small tar archives, one after the other, written by the machine's `tar
// -cf -` as each result is ready. Both ends are here in plain Node: the
// writer makes ustar entries (a PAX header when a name or size does not
// fit), the reader takes ustar, PAX and GNU long names and archives
// concatenated end to end, and hands each entry to a sink the caller picks.

import { closeSync, createReadStream, openSync, rmSync, statSync, writeSync } from "node:fs";
import { Writable } from "node:stream";
import { MachineError } from "@av/machines";

const BLOCK = 512;
const ZERO = Buffer.alloc(BLOCK);
const MAX_OCTAL_SIZE = 8 ** 11 - 1;

/** One entry to send: a file here, or bytes. `name` is the path inside the archive (posix, relative). */
export interface TarSource {
  name: string;
  /** A file here, read when the entry is written. */
  file?: string;
  data?: Buffer | string;
  /** Permission bits; default 0o644 (0o755 for a name ending in .sh). */
  mode?: number;
}

/** Whether `name` is a safe relative path inside an archive: no absolute path, no "..", no empty part. */
export function safeEntryName(name: string): boolean {
  if (!name || name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.includes("\\") || name.includes("\0")) return false;
  return name.split("/").every((part) => part !== "" && part !== "..");
}

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  // The length counts its own digits.
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length = String(length).length + Buffer.byteLength(body);
  return Buffer.from(`${length}${body}`, "utf-8");
}

function header(name: string, size: number, mode: number, type: string, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  let field = name;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf("/", 155);
    if (cut > 0 && Buffer.byteLength(name.slice(cut + 1)) <= 100 && Buffer.byteLength(name.slice(0, cut)) <= 155) {
      prefix = name.slice(0, cut);
      field = name.slice(cut + 1);
    } else {
      field = name.slice(0, 99);
    }
  }
  h.write(field, 0, 100, "utf-8");
  h.write(octal(mode & 0o7777, 8), 100, 8, "ascii");
  h.write(octal(0, 8), 108, 8, "ascii");
  h.write(octal(0, 8), 116, 8, "ascii");
  h.write(octal(Math.min(size, MAX_OCTAL_SIZE), 12), 124, 12, "ascii");
  h.write(octal(Math.floor(mtime), 12), 136, 12, "ascii");
  h.write("        ", 148, 8, "ascii");
  h.write(type, 156, 1, "ascii");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  h.write(prefix, 345, 155, "utf-8");
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return h;
}

function needsPax(name: string, size: number): boolean {
  if (size > MAX_OCTAL_SIZE) return true;
  if (Buffer.byteLength(name) <= 100) return false;
  const cut = name.lastIndexOf("/", 155);
  return !(cut > 0 && Buffer.byteLength(name.slice(cut + 1)) <= 100 && Buffer.byteLength(name.slice(0, cut)) <= 155);
}

function padding(size: number): Buffer {
  const rest = size % BLOCK;
  return rest === 0 ? Buffer.alloc(0) : Buffer.alloc(BLOCK - rest);
}

/**
 * A tar archive of `sources`, as a stream of chunks: file contents are read
 * as the stream is consumed, so a large input never sits in memory.
 */
export async function* tarStream(sources: Iterable<TarSource>, options: { mtime?: number } = {}): AsyncGenerator<Buffer> {
  const mtime = options.mtime ?? Date.now() / 1000;
  for (const source of sources) {
    if (!safeEntryName(source.name)) throw new MachineError("bad-tar-entry", `"${source.name}" is not a relative path inside an archive`);
    const data = source.data === undefined ? undefined : Buffer.isBuffer(source.data) ? source.data : Buffer.from(source.data, "utf-8");
    const size = data ? data.length : statSync(source.file!).size;
    const mode = source.mode ?? (source.name.endsWith(".sh") ? 0o755 : 0o644);
    if (needsPax(source.name, size)) {
      const pax = Buffer.concat([paxRecord("path", source.name), ...(size > MAX_OCTAL_SIZE ? [paxRecord("size", String(size))] : [])]);
      yield header("PaxHeader", pax.length, 0o644, "x", mtime);
      yield pax;
      yield padding(pax.length);
    }
    yield header(source.name, size, mode, "0", mtime);
    if (data) {
      yield data;
    } else {
      let sent = 0;
      for await (const chunk of createReadStream(source.file!)) {
        sent += (chunk as Buffer).length;
        yield chunk as Buffer;
      }
      if (sent !== size) throw new MachineError("bad-tar-entry", `${source.file} changed size while it was being sent (${size} → ${sent} bytes)`);
    }
    yield padding(size);
  }
  yield ZERO;
  yield ZERO;
}

/** Where an entry's bytes go. */
export interface TarSink {
  write(chunk: Buffer): void;
  /** The entry is complete. */
  end(): void;
  /** The entry will never be complete (the stream broke or was stopped): drop what was written. */
  abort?(): void;
}

export interface TarEntry {
  name: string;
  size: number;
  /** "file", "directory" or "other" (links, devices: skipped). */
  kind: "file" | "directory" | "other";
}

/** A sink that writes to a file here, opened when the entry starts; an entry that never completes leaves no file. */
export function fileSink(path: string, onDone?: () => void): TarSink {
  const fd = openSync(path, "w");
  let open = true;
  const close = () => {
    if (open) closeSync(fd);
    open = false;
  };
  return {
    write: (chunk) => void writeSync(fd, chunk),
    end: () => {
      close();
      onDone?.();
    },
    abort: () => {
      try {
        close();
      } finally {
        rmSync(path, { force: true });
      }
    },
  };
}

/** A sink that keeps the entry's bytes in memory (status files, logs), at most `limit` of the last bytes. */
export function memorySink(onDone: (data: Buffer) => void, limit = 1 << 20): TarSink {
  let chunks: Buffer[] = [];
  let length = 0;
  return {
    write: (chunk) => {
      chunks.push(chunk);
      length += chunk.length;
      if (length > limit * 2) {
        const all = Buffer.concat(chunks).subarray(-limit);
        chunks = [all];
        length = all.length;
      }
    },
    end: () => onDone(Buffer.concat(chunks).subarray(-limit)),
  };
}

function parseSize(field: Buffer): number {
  if (field[0]! & 0x80) {
    // GNU base-256, for sizes past 8 GiB
    let value = 0;
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i]!;
    return value;
  }
  const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
  return text ? parseInt(text, 8) : 0;
}

function cString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString("utf-8");
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = parseInt(data.subarray(at, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf-8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * A writable that reads tar archives, one after the other (zero blocks in
 * between are skipped), and gives each entry to `open`: a sink for its
 * bytes, or null to skip it. Unsafe names (absolute, "..") are an error.
 */
export class TarReader extends Writable {
  private buffer: Buffer = Buffer.alloc(0);
  private sink: TarSink | null = null;
  private remaining = 0;
  private pad = 0;
  private meta: { kind: "pax" | "longname"; chunks: Buffer[]; left: number } | null = null;
  private pax: Record<string, string> = {};
  private longName: string | null = null;
  private skipping = 0;
  /** Entries read so far. */
  entries = 0;

  constructor(private readonly open: (entry: TarEntry) => TarSink | null) {
    super();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    try {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.drain();
      done();
    } catch (e) {
      done(e instanceof Error ? e : new Error(String(e)));
    }
  }

  override _final(done: (error?: Error | null) => void): void {
    if (this.sink || this.meta || this.remaining > 0) {
      this.dropEntry();
      return done(new MachineError("bad-tar-stream", "the archive ended in the middle of an entry"));
    }
    done();
  }

  /** Stopped or failed: the entry being written is dropped (a partial file removed). */
  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.dropEntry();
    done(error);
  }

  private dropEntry(): void {
    const sink = this.sink;
    this.sink = null;
    sink?.abort?.();
  }

  private take(n: number): Buffer {
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  private drain(): void {
    for (;;) {
      if (this.remaining > 0) {
        if (this.buffer.length === 0) return;
        const piece = this.take(Math.min(this.remaining, this.buffer.length));
        this.remaining -= piece.length;
        if (this.meta) this.meta.chunks.push(piece);
        else if (this.sink) this.sink.write(piece);
        if (this.remaining > 0) return;
        this.finishEntry();
        continue;
      }
      if (this.pad > 0) {
        if (this.buffer.length === 0) return;
        this.pad -= this.take(Math.min(this.pad, this.buffer.length)).length;
        if (this.pad > 0) return;
        continue;
      }
      if (this.buffer.length < BLOCK) return;
      const block = this.take(BLOCK);
      if (block.equals(ZERO)) continue;
      this.startEntry(block);
    }
  }

  private finishEntry(): void {
    if (this.meta) {
      const data = Buffer.concat(this.meta.chunks);
      if (this.meta.kind === "pax") this.pax = { ...this.pax, ...parsePax(data) };
      else this.longName = data.toString("utf-8").replace(/\0+$/, "");
      this.meta = null;
    } else if (this.sink) {
      const sink = this.sink;
      this.sink = null;
      sink.end();
    }
    this.pad = this.skipping;
    this.skipping = 0;
  }

  private startEntry(block: Buffer): void {
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i]!;
    const stored = parseInt(block.subarray(148, 156).toString("ascii").replace(/\0.*$/s, "").trim(), 8);
    if (stored !== sum) throw new MachineError("bad-tar-stream", "a tar header's checksum does not match: not a tar stream");
    const type = String.fromCharCode(block[156] || 0x30);
    let size = parseSize(block.subarray(124, 136));
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;
    if (type === "x" || type === "L") {
      this.meta = { kind: type === "x" ? "pax" : "longname", chunks: [], left: size };
      this.remaining = size;
      this.skipping = pad;
      if (size === 0) this.finishEntry();
      return;
    }
    if (type === "g" || type === "K") {
      this.remaining = 0;
      this.pad = size + pad;
      return;
    }
    const prefix = cString(block, 345, 155);
    let name = this.pax.path ?? this.longName ?? (prefix ? `${prefix}/${cString(block, 0, 100)}` : cString(block, 0, 100));
    if (this.pax.size) size = Number(this.pax.size);
    this.pax = {};
    this.longName = null;
    name = name.replace(/^\.\//, "").replace(/\/+$/, "");
    const realPad = (BLOCK - (size % BLOCK)) % BLOCK;
    const kind: TarEntry["kind"] = type === "0" || type === "7" ? "file" : type === "5" ? "directory" : "other";
    if (name === "" || name === ".") {
      this.pad = size + realPad;
      return;
    }
    if (!safeEntryName(name)) throw new MachineError("bad-tar-entry", `the stream names "${name}", not a relative path inside it`);
    this.entries++;
    const sink = kind === "file" ? this.open({ name, size, kind }) : (this.open({ name, size, kind }), null);
    if (kind !== "file" || !sink) {
      this.pad = size + realPad;
      return;
    }
    this.sink = sink;
    this.remaining = size;
    this.skipping = realPad;
    if (size === 0) this.finishEntry();
  }
}
