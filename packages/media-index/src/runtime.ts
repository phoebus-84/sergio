// ---------------------------------------------------------------------------
// ONNX Runtime, on this machine only when a person asked for the model
// ---------------------------------------------------------------------------
// Its npm package holds the builds of six systems, 247 MB: as a dependency
// everyone would pay for it, most of whom never use it. It is fetched beside
// the model instead, by the same explicit step: the version and the hash are
// the repository's (`runtime-pins.json`), as a lockfile would hold them, and
// only this system's build is unpacked. It is loaded from there at its first
// use.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { MediaIndexError, throwIfAborted } from "./errors.js";

const REGISTRY = "https://registry.npmjs.org";
const SAYS = "runtime.json";

export interface RuntimePins {
  packages: { name: string; version: string; integrity: string }[];
}

/** What is used of ONNX Runtime. */
export interface OrtTensor { data: ArrayLike<number> & { slice(from: number, to: number): unknown } }
export interface OrtSession {
  readonly inputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
export interface Ort {
  InferenceSession: { create(file: string, options?: object): Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: readonly number[]) => unknown;
}

export const runtimePins = (): RuntimePins => JSON.parse(readFileSync(new URL("../runtime-pins.json", import.meta.url), "utf-8")) as RuntimePins;

/** Where the runtime of this system is kept, beside the models: `<models>/onnxruntime-<version>-<platform>-<arch>`. */
export function runtimeDir(models: string, pins: RuntimePins = runtimePins()): string {
  return join(models, `onnxruntime-${pins.packages[0]!.version}-${process.platform}-${process.arch}`);
}

/** Whether a runtime was put in `dir`, which is done in one rename. Whether it is still as it was: `runtimeWhole`. */
export const runtimeInstalled = (dir: string): boolean => existsSync(join(dir, SAYS));

/** The SHA-256 of each file under `node_modules`, by its place. */
function filesOf(dir: string): Record<string, string> {
  const modules = join(dir, "node_modules");
  return Object.fromEntries((readdirSync(modules, { recursive: true, encoding: "utf-8" }) as string[])
    .map((path) => join(modules, path)).filter((file) => statSync(file).isFile()).sort()
    .map((file) => [relative(dir, file).replaceAll("\\", "/"), createHash("sha256").update(readFileSync(file)).digest("hex")]));
}

/** Whether every file of the runtime in `dir` is as it was when it was put there. It reads them all: some 30 MB. */
export function runtimeWhole(dir: string): boolean {
  try {
    const { files } = JSON.parse(readFileSync(join(dir, SAYS), "utf-8")) as { files?: Record<string, string> };
    if (!files) return false;
    const now = filesOf(dir);
    return Object.entries(files).every(([path, sha256]) => now[path] === sha256);
  } catch {
    return false;
  }
}

/** The runtime installed in `dir`, in this thread. */
export function loadRuntime(dir: string): Ort {
  try {
    return createRequire(join(dir, SAYS))("onnxruntime-node") as Ort;
  } catch (error) {
    throw new MediaIndexError(
      `ONNX Runtime does not load on this machine (${process.platform} ${process.arch}): ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`,
      runtimeWhole(dir) ? "runtime-failed" : "runtime-missing");
  }
}

let held = "";

/**
 * Keep the runtime's native module loaded for as long as this thread lives,
 * so that threads that come and go can each load it.
 *
 * The module registers itself in the old way, from a constructor that runs
 * when its library is loaded (all six builds of 1.23.2 do). Node closes the
 * libraries of a Worker with it; one that is not really unloaded then runs no
 * constructor the next time, and Node refuses it: "Module did not
 * self-register". While one thread holds the library, Node finds what it
 * registered by the library's handle and gives it to the others, and it never
 * closes the main thread's (`GlobalHandleMap` and `Environment::~Environment`
 * in Node's src/node_binding.cc and src/env.cc, the same code on Linux, macOS
 * and Windows). It takes some 10 ms, once, and loads no weights.
 */
export function holdRuntime(dir: string): void {
  // One installed again in the same place is another library.
  const now = statSync(join(dir, SAYS), { throwIfNoEntry: false });
  const id = `${dir}\n${now?.ino}\n${now?.mtimeMs}`;
  if (held === id) return;
  const cache = createRequire(join(dir, SAYS)).cache;
  for (const file of Object.keys(cache)) if (file.includes(`${basename(dir)}${sep}`)) delete cache[file];
  loadRuntime(dir);
  held = id;
}

const failed = (message: string): MediaIndexError => new MediaIndexError(message, "install-failed");

/** The files of a tar, as they come: `keep` says where one goes, or null for not at all. */
async function untar(source: AsyncIterable<Buffer>, keep: (path: string) => string | null): Promise<number> {
  const chunks = source[Symbol.asyncIterator]();
  let held: Buffer = Buffer.alloc(0);
  /** The next bytes, at most `most`; none at the end. */
  const some = async (most: number): Promise<Buffer> => {
    while (held.length === 0) {
      const { value, done } = await chunks.next();
      if (done) return held;
      held = value;
    }
    const out = held.subarray(0, most);
    held = held.subarray(out.length);
    return out;
  };
  const exactly = async (length: number, take: (part: Buffer) => void | Promise<void>): Promise<void> => {
    for (let left = length; left > 0;) {
      const part = await some(left);
      if (part.length === 0) throw failed("an archive ends in the middle of a file");
      await take(part);
      left -= part.length;
    }
  };
  const whole = async (length: number): Promise<Buffer> => {
    const parts: Buffer[] = [];
    await exactly(length, (part) => { parts.push(part); });
    return Buffer.concat(parts);
  };
  const text = (block: Buffer, from: number, length: number): string => block.toString("utf-8", from, from + length).replace(/\0.*$/s, "");
  let written = 0;
  let long: string | null = null;
  for (;;) {
    const header = await whole(512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(text(header, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size)) throw failed("an archive cannot be read");
    const type = String.fromCharCode(header[156]!);
    const prefix = text(header, 345, 155);
    const path = long ?? (prefix ? `${prefix}/` : "") + text(header, 0, 100);
    const padding = (512 - (size % 512)) % 512;
    long = null;
    if (type === "x") long = /(?:^|\n)\d+ path=([^\n]+)\n/.exec((await whole(size)).toString("utf-8"))?.[1] ?? null;
    const target = type === "0" || type === "\0" ? keep(path) : null;
    if (target) {
      mkdirSync(dirname(target), { recursive: true });
      const out = createWriteStream(target, { flags: "wx" });
      const ended = new Promise<void>((done, fail) => out.once("finish", done).once("error", fail));
      ended.catch(() => undefined);
      await exactly(size, async (part) => {
        if (!out.write(part)) await Promise.race([new Promise<void>((on) => out.once("drain", on)), ended]);
      });
      out.end();
      await ended;
      written++;
    } else if (type !== "x") await exactly(size, () => undefined);
    await exactly(padding, () => undefined);
  }
  // To the end of the stream: the hash is of every byte.
  while ((await some(1 << 20)).length > 0);
  return written;
}

export interface RuntimeInstallOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number | null, file: string) => void;
  fetch?: typeof fetch;
  pins?: RuntimePins;
  /** Fetch it even when it is there and whole. */
  again?: boolean;
}

/** Fetch the pinned runtime into `dir`, only this system's build of it, whole or not at all. One there already is kept when it is whole. */
export async function installRuntime(dir: string, options: RuntimeInstallOptions = {}): Promise<void> {
  if (!options.again && runtimeWhole(dir)) return;
  const { packages } = options.pins ?? runtimePins();
  mkdirSync(dirname(dir), { recursive: true });
  const partial = mkdtempSync(`${dir}.part-`);
  try {
    let builds = 0;
    for (const { name, version, integrity } of packages) {
      throwIfAborted(options.signal);
      const url = `${REGISTRY}/${name}/-/${name}-${version}.tgz`;
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(url, options.signal ? { signal: options.signal } : {});
      } catch (error) {
        throwIfAborted(options.signal);
        throw failed(`${new URL(url).host} could not be reached: ${(error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message}`);
      }
      if (!response.ok || !response.body) throw failed(`${new URL(url).host} answered ${response.status} for ${name} ${version}`);
      const total = Number(response.headers.get("content-length")) || null;
      const hash = createHash("sha512");
      let done = 0;
      const gunzip = createGunzip();
      const body = Readable.fromWeb(response.body as never);
      body.on("data", (chunk: Buffer) => {
        hash.update(chunk);
        done += chunk.length;
        options.onProgress?.(done, total, name);
      });
      body.once("error", (error) => gunzip.destroy(error));
      const own = new RegExp(`^bin/[^/]+/${process.platform}/${process.arch}/[^/]+$`);
      try {
        await untar(body.pipe(gunzip) as AsyncIterable<Buffer>, (path) => {
          const [, ...parts] = path.split("/");
          if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) return null;
          const inside = parts.join("/");
          const build = own.test(inside);
          if (build) builds++;
          return build || inside === "package.json" || /^dist\/.*\.(js|cjs|mjs|json)$/.test(inside) || /^(LICENSE|README)/i.test(inside)
            ? join(partial, "node_modules", name, ...parts) : null;
        });
      } catch (error) {
        throwIfAborted(options.signal);
        throw error instanceof MediaIndexError ? error : failed(`${name} ${version} did not arrive whole: ${(error as Error).message}`);
      } finally {
        body.destroy();
        gunzip.destroy();
      }
      if (`sha512-${hash.digest("base64")}` !== integrity) throw failed(`${name} ${version} is not the package the repository names: nothing was installed`);
    }
    if (builds === 0) throw failed(`ONNX Runtime has no build for this system (${process.platform} ${process.arch})`);
    writeFileSync(join(partial, SAYS), `${JSON.stringify({ packages, files: filesOf(partial), installedAt: new Date().toISOString() }, null, 2)}\n`);
    try {
      rmSync(dir, { recursive: true, force: true });
      renameSync(partial, dir);
    } catch (error) {
      // Windows does not remove a library that a process has loaded.
      throw failed(`the runtime there could not be replaced (${(error as Error).message}): close what uses it, Sergio and its gateway, and install again`);
    }
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}
