// What a page can draw and nothing it could run: PNG, JPEG, GIF or WebP by its
// bytes. An SVG is a document, so it is drawn here and what goes on is a PNG.

import { spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ownRuntime } from "@av/start-environment/runtime";
import { ArchiveError } from "./errors.js";
import { sizeOf } from "./image-size.js";
import { LIMITS } from "./svg-reading.mjs";

/** What a preview is once saved, by its bytes. */
export interface DrawnPicture { mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; width: number; height: number; bytes: number }

/** The long side, in px, of the PNG an SVG preview is drawn as. */
export const PREVIEW_SIDE = 512;
/** An SVG larger than this is not drawn as a preview. */
const MAX_SVG_BYTES = 1024 * 1024;
const DRAWN: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** An SVG by how it begins: a declaration, comments and a doctype may come first. */
const isSvg = (text: string): boolean => /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE\s+svg\b|<svg[\s>])/i.test(text.slice(0, 4096));

/** How long an SVG is read and drawn for: a few kB can keep the renderer busy for minutes. */
const DRAW_WITHIN_MS = 5_000;
/** The most pixels one is drawn on, 256 MiB of them. */
const MAX_PIXELS = 64 * 1024 * 1024;
/** The memory an SVG is read in. */
const HEAP_MB = 256;
/**
 * What the process that draws is started with. The renderer may take 1 GiB, in
 * pages of 64 KiB: the picture and those it carries, each at its largest, with
 * as much again to work in. Node has had that bound since before 18; on one
 * that has not, nothing is drawn.
 */
export const CHILD_FLAGS: readonly string[] = [`--wasm-max-mem-pages=${16 * 1024}`, `--max-old-space-size=${HEAP_MB}`];
/** What Node ends with when it does not know an option it is started with. */
const UNKNOWN_OPTION = 9;
/** And, on Windows, when its memory is over: elsewhere it is a signal. */
const ABORTED = 134;
/** The drawings at work at once. */
const AT_ONCE = 2;

/** Why an SVG is not drawn, each in a sentence that says nothing of what it holds. */
const WHY = {
  "names-a-file": "a picture in it names a file, which is not in it, whether or not the file is there",
  "too-many-pixels": "the pictures it carries have more than 64 million pixels together",
  "too-large-a-picture": "it would be drawn larger than 64 million pixels",
  "too-deep": `its elements are nested more than ${LIMITS.depth} deep`,
  "too-many-attributes": `one of its elements has more than ${LIMITS.attributes} attributes`,
  "too-many-elements": "it has more than a million elements and texts",
  entities: "it has entities that are not plain text, or that come to too much",
  "not-xml": "it is not well-formed XML",
  "too-much-memory": `reading it takes more than ${HEAP_MB} MiB`,
  "too-slow": "it takes too long to read and to draw, here and now: it may not the next time",
  "too-busy": "others were being drawn for too long: ask again",
  "not-started": "the process that draws did not start: this installation is not whole, or its Node could not be run",
  "no-bound": `the process that draws did not start: this Node (${process.version}) cannot bound the memory a drawing takes`,
  "not-drawn": "the renderer could not draw it, or not in the 1 GiB it may take",
} as const;

export type NotDrawnWhy = keyof typeof WHY;
export const NOT_DRAWN = Object.keys(WHY) as readonly NotDrawnWhy[];

export class NotDrawn extends Error {
  constructor(readonly why: NotDrawnWhy) {
    super(WHY[why]);
    this.name = "NotDrawn";
  }
}

/** An SVG drawn, and how many of the pictures in it were left out: at an address of the web, or of no kind that is drawn. */
export interface Drawing {
  png: Buffer;
  leftOut: { web: number; unknown: number };
}

/** Set once a Node was found to have no bound. */
let unbounded = false;

let drawing = 0;
const waiting: (() => void)[] = [];

/** A place among the drawings at work, waited for no longer than `withinMs`, unless `signal` says to stop. */
async function takePlace(withinMs: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (drawing < AT_ONCE) {
    drawing++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const over = () => { clearTimeout(late); signal?.removeEventListener("abort", stop); };
    const leave = (reason: unknown) => { over(); waiting.splice(waiting.indexOf(given), 1); reject(reason as Error); };
    const stop = () => leave(signal!.reason);
    const given = () => { over(); resolve(); };
    const late = setTimeout(() => leave(new NotDrawn("too-busy")), withinMs);
    waiting.push(given);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * An SVG drawn as a PNG, `width` px wide or, with `side`, that long on its long
 * side, with what it holds and nothing else. Nothing of it is read here: a
 * process of its own (draw-child.mjs) reads it as XML, writes it again with what
 * may be drawn (svg-reading.mjs) and draws that where there is no way to a file
 * or to the network, no font and no script (svg-drawing.mjs). It is given no
 * setting of this one and a bound on its memory, and it is ended, or ends
 * itself, when it takes longer than `withinMs`, when `signal` says so and when
 * this process is gone. A place among those at work is waited for as long. Rejects with a NotDrawn, or the signal's reason.
 */
export async function drawSvg(svg: Buffer, fit: { width: number } | { side: number }, { withinMs = DRAW_WITHIN_MS, signal }: { withinMs?: number; signal?: AbortSignal } = {}): Promise<Drawing> {
  await takePlace(withinMs, signal);
  try {
    return await drawnApart(svg, fit, withinMs, signal);
  } finally {
    // Its place goes to the next that waits, if one does.
    const next = waiting.shift();
    if (next) next();
    else drawing--;
  }
}

/** The process alone, with other limits than an SVG's own when a test gives them. */
export function drawnApart(svg: Buffer, fit: { width: number } | { side: number }, withinMs: number, signal?: AbortSignal, limits: typeof LIMITS = LIMITS): Promise<Drawing> {
  if (unbounded) return Promise.reject(new NotDrawn("no-bound"));
  if (svg.length === 0) return Promise.reject(new NotDrawn("not-xml"));
  return new Promise((resolve, reject) => {
    // It ends itself after this process would have ended it.
    const told = { bytes: svg.length, fit, limits, most: MAX_PIXELS, within: withinMs + 500 };
    // Windows starts no program without its own folder.
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const program = fileURLToPath(new URL("./draw-child.mjs", import.meta.url));
    // In the engine's own folder: it has no business in the one this process is in.
    const { command, args } = ownRuntime([...CHILD_FLAGS, program, JSON.stringify(told)]);
    const child = spawn(command, args, { cwd: dirname(program), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    /** Why this process ended it, when it did. */
    let ended: { reason: unknown } | null = null;
    const end = (reason: unknown) => { ended ??= { reason }; child.kill("SIGKILL"); };
    const late = setTimeout(() => end(new NotDrawn("too-slow")), withinMs);
    const stop = () => end(signal!.reason);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    const over = () => { clearTimeout(late); signal?.removeEventListener("abort", stop); };
    const parts: Buffer[] = [];
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.stdin.on("error", () => undefined); // It ended before it had read all: its end says so.
    child.on("error", () => {
      if (child.pid !== undefined) return; // It runs: its end says the rest.
      over();
      reject(new NotDrawn("not-started"));
    });
    // Answered once the process is gone, never before.
    child.on("close", (code, killed) => {
      over();
      if (ended) return reject(ended.reason);
      if (code === UNKNOWN_OPTION) {
        unbounded = true;
        return reject(new NotDrawn("no-bound"));
      }
      // A line once all that draws is loaded, then what came of it.
      const said = Buffer.concat(parts);
      const began = said.indexOf("\n");
      if (began < 0) return reject(new NotDrawn("not-started"));
      // As Node ends when its heap is full.
      if (killed === "SIGABRT" || code === ABORTED) return reject(new NotDrawn("too-much-memory"));
      const line = code === 0 ? said.indexOf("\n", began + 1) : -1;
      if (line < 0) return reject(new NotDrawn("not-drawn"));
      const { why, leftOut } = JSON.parse(said.toString("utf-8", began + 1, line)) as { why?: NotDrawnWhy; leftOut?: Drawing["leftOut"] };
      if (leftOut) resolve({ png: said.subarray(line + 1), leftOut });
      else reject(new NotDrawn(why ?? "not-drawn"));
    });
    // Left open: that it closes is how the child knows that this process is gone.
    child.stdin.write(svg);
  });
}

/** Holds a saved file to being a picture a page draws, an SVG made into one in its place. */
export async function asDrawn(file: string, how: { withinMs?: number; signal?: AbortSignal } = {}): Promise<DrawnPicture> {
  let bytes: Buffer = readFileSync(file);
  if (isSvg(bytes.toString("utf-8", 0, 4096))) {
    if (statSync(file).size > MAX_SVG_BYTES) throw new ArchiveError("too-large", `its SVG is over ${MAX_SVG_BYTES / 1024 / 1024} MiB`);
    try {
      ({ png: bytes } = await drawSvg(bytes, { side: PREVIEW_SIDE }, how));
    } catch (error) {
      if (!(error instanceof NotDrawn)) throw error;
      throw new ArchiveError("wrong-type", `its SVG was not drawn: ${error.message}`, { cause: error });
    }
    writeFileSync(file, bytes);
  }
  const size = sizeOf(bytes);
  if (!size || !DRAWN.includes(size.mime)) throw new ArchiveError("wrong-type", `it is not a picture a page draws${size ? `: ${size.mime}` : ""}`);
  return { ...size, mime: size.mime as DrawnPicture["mime"], bytes: bytes.length };
}
