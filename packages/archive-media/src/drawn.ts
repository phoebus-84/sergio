// What a page can draw and nothing it could run: PNG, JPEG, GIF or WebP by its
// bytes. An SVG is a document, so it is drawn here and what goes on is a PNG.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { ArchiveError } from "./errors.js";
import { sizeOf } from "./image-size.js";
import { readSvg } from "./svg-reading.js";

/** What a preview is once saved, by its bytes. */
export interface DrawnPicture { mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; width: number; height: number; bytes: number }

/** The long side, in px, of the PNG an SVG preview is drawn as. */
export const PREVIEW_SIDE = 512;
/** An SVG larger than this is not drawn as a preview. */
const MAX_SVG_BYTES = 1024 * 1024;
const DRAWN: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** An SVG by how it begins: a declaration, comments and a doctype may come first. */
const isSvg = (text: string): boolean => /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE\s+svg\b|<svg[\s>])/i.test(text.slice(0, 4096));

/** How long an SVG is drawn for: a few kB can keep the renderer busy for minutes. */
const DRAW_WITHIN_MS = 5_000;
/** The most pixels one is drawn on, 256 MiB of them. */
const MAX_PIXELS = 64 * 1024 * 1024;
/** The most memory the renderer may take, in its pages of 64 KiB: 1 GiB, the picture and those it carries, each at its largest, with as much again to work in. */
const MAX_MEMORY_PAGES = 16 * 1024;
/** The drawings at work at once. */
const AT_ONCE = 2;

/**
 * What draws, on a thread of its own process: resvg as WebAssembly, which has
 * no way to a file or to the network, and no more memory than it is told.
 */
const DRAWS = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { initWasm, Resvg } = require(workerData.renderer);
initWasm(readFileSync(workerData.wasm)).then(() => {
  const { svg, fit } = workerData;
  const { width, height } = new Resvg(svg);
  const mode = fit.side && height > width ? "height" : "width", value = fit.side || fit.width;
  const other = value * (mode === "width" ? height / width : width / height);
  if (!(value * other <= fit.most)) throw new Error("too large");
  parentPort.postMessage(new Resvg(svg, { fitTo: { mode, value } }).render().asPng());
});`;

/**
 * The process: it takes the SVG from its input, and stays free while the thread
 * draws, so that it ends itself, whatever the thread is at, when its time is
 * over or when its input closes, as it does when the process that asked is gone.
 */
const WATCHES = `
const { Worker } = require("node:worker_threads");
const { draws, within, ...told } = JSON.parse(process.argv[1]);
const end = () => process.kill(process.pid, "SIGKILL");
setTimeout(end, within);
const parts = [];
let length = 0, drawing = false;
process.stdin.on("data", (part) => {
  parts.push(part);
  length += part.length;
  if (drawing || length < told.bytes) return;
  drawing = true;
  const thread = new Worker(draws, { eval: true, workerData: { ...told, svg: Buffer.concat(parts).toString("utf-8") } });
  thread.on("error", () => process.exit(1));
  thread.on("message", (png) => process.stdout.write(png, () => process.exit(0)));
});
process.stdin.on("close", end).on("error", end);`;

let drawing = 0;
const waiting: (() => void)[] = [];

/** A place among the drawings at work, waited for unless `signal` says to stop. */
async function takePlace(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (drawing < AT_ONCE) {
    drawing++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const stop = () => { waiting.splice(waiting.indexOf(given), 1); reject(signal!.reason as Error); };
    const given = () => { signal?.removeEventListener("abort", stop); resolve(); };
    waiting.push(given);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * An SVG drawn as a PNG, `width` px wide or, with `side`, that long on its long
 * side, with what it holds and nothing else. It is read as XML and written again
 * with what may be drawn (svg-reading.ts); what draws that has no way to a file
 * or to the network, no font and no script. It is a process of its own, given no
 * setting of this one and a bound on its memory, which is ended, or ends
 * itself, when it takes longer than `withinMs`, when `signal` says so and when
 * this process is gone.
 */
export async function drawSvg(svg: Buffer, fit: { width: number } | { side: number }, { withinMs = DRAW_WITHIN_MS, signal }: { withinMs?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
  const text = await readSvg(svg.toString("utf-8"), MAX_PIXELS);
  await takePlace(signal);
  try {
    return await drawnApart(text, fit, withinMs, signal);
  } finally {
    // Its place goes to the next that waits, if one does.
    const next = waiting.shift();
    if (next) next();
    else drawing--;
  }
}

/** The drawing alone, of an SVG as `readSvg` wrote it. */
export function drawnApart(text: string, fit: { width: number } | { side: number }, withinMs: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const find = createRequire(import.meta.url);
    const svg = Buffer.from(text);
    const told = {
      draws: DRAWS, renderer: find.resolve("@resvg/resvg-wasm"), wasm: find.resolve("@resvg/resvg-wasm/index_bg.wasm"), bytes: svg.length, fit: { ...fit, most: MAX_PIXELS },
      // After this process would have ended it.
      within: withinMs + 500,
    };
    // Windows starts no program without its own folder.
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(process.execPath, [`--wasm-max-mem-pages=${MAX_MEMORY_PAGES}`, "--max-old-space-size=256", "-e", WATCHES, JSON.stringify(told)], { env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let why: unknown = new Error("it could not be drawn");
    const end = (reason: unknown) => { why = reason; child.kill("SIGKILL"); };
    const late = setTimeout(() => end(new Error("it takes too long to draw")), withinMs);
    const stop = () => end(signal!.reason);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    const parts: Buffer[] = [];
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.stdin.on("error", () => undefined); // It ended before it had read all: its end says so.
    child.on("error", () => undefined);
    // Answered once the process is gone, never before.
    child.on("close", (code) => {
      clearTimeout(late);
      signal?.removeEventListener("abort", stop);
      if (code === 0 && parts.length > 0) resolve(Buffer.concat(parts));
      else reject(why);
    });
    // Left open: that it closes is how the child knows that this process is gone.
    child.stdin.write(svg);
  });
}

/** Holds a saved file to being a picture a page draws, an SVG made into one in its place. */
export async function asDrawn(file: string, signal?: AbortSignal): Promise<DrawnPicture> {
  let bytes: Buffer = readFileSync(file);
  if (isSvg(bytes.toString("utf-8", 0, 4096))) {
    if (statSync(file).size > MAX_SVG_BYTES) throw new ArchiveError("too-large", `its SVG is over ${MAX_SVG_BYTES / 1024 / 1024} MiB`);
    try {
      bytes = await drawSvg(bytes, { side: PREVIEW_SIDE }, signal ? { signal } : {});
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ArchiveError("wrong-type", "its SVG could not be drawn safely");
    }
    writeFileSync(file, bytes);
  }
  const size = sizeOf(bytes);
  if (!size || !DRAWN.includes(size.mime)) throw new ArchiveError("wrong-type", `it is not a picture a page draws${size ? `: ${size.mime}` : ""}`);
  return { ...size, mime: size.mime as DrawnPicture["mime"], bytes: bytes.length };
}
