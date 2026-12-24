// What a page can draw and nothing it could run: PNG, JPEG, GIF or WebP by its
// bytes. An SVG is a document, so it is drawn here and what goes on is a PNG.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { ArchiveError } from "./errors.js";
import { sizeOf } from "./image-size.js";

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
/** The most pixels one is drawn on. */
const MAX_PIXELS = 64 * 1024 * 1024;
/** The drawings at work at once. */
const AT_ONCE = 2;

/** What draws, in a process of its own: the SVG from its input, the PNG to its output. */
const DRAWS = `
const { Resvg } = require(process.argv[1]);
const fit = JSON.parse(process.argv[2]), font = { loadSystemFonts: false }, parts = [];
process.stdin.on("data", (part) => parts.push(part)).on("end", () => {
  const svg = Buffer.concat(parts).toString("utf-8");
  const { width, height } = new Resvg(svg, { font });
  const mode = fit.side && height > width ? "height" : "width", value = fit.side || fit.width;
  const other = value * (mode === "width" ? height / width : width / height);
  if (!(value * other <= fit.most)) throw new Error("too large");
  process.stdout.write(new Resvg(svg, { fitTo: { mode, value }, font }).render().asPng());
});`;

let drawing = 0;
const waiting: (() => void)[] = [];

/**
 * An SVG drawn as a PNG, `width` px wide or, with `side`, that long on its long
 * side, with what it holds and nothing else: its links lead into itself, to the
 * web (which is not asked) or to data it carries, and it has no entities, or it
 * is refused. No script runs and no font of the machine is read. It is drawn by
 * resvg in a process of its own, given no setting of this one, which is ended
 * when it takes longer than `withinMs` or `signal` says so.
 */
export async function drawSvg(svg: Buffer, fit: { width: number } | { side: number }, { withinMs = DRAW_WITHIN_MS, signal }: { withinMs?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
  const text = svg.toString("utf-8");
  const links = [...text.matchAll(/href\s*=\s*(["'])([\s\S]*?)\1/gi)].map(([, , link]) => link!.trim());
  if (/<!ENTITY/i.test(text) || !links.every((link) => link === "" || /^(?:#|data:|https?:)/i.test(link))) throw new Error("it names what is outside it");
  if (drawing >= AT_ONCE) await new Promise<void>((resolve) => { waiting.push(resolve); });
  else drawing++;
  try {
    signal?.throwIfAborted();
    return await drawnApart(text, fit, withinMs, signal);
  } finally {
    // Its place goes to the next that waits, if one does.
    const next = waiting.shift();
    if (next) next();
    else drawing--;
  }
}

function drawnApart(text: string, fit: object, withinMs: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const renderer = createRequire(import.meta.url).resolve("@resvg/resvg-js");
    // Windows starts no program without its own folder.
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(process.execPath, ["-e", DRAWS, renderer, JSON.stringify({ ...fit, most: MAX_PIXELS })], { env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let why = "it could not be drawn";
    const end = (words: string) => { why = words; child.kill("SIGKILL"); };
    const late = setTimeout(() => end("it takes too long to draw"), withinMs);
    const stop = () => end("its drawing was stopped");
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
      else reject(new Error(why));
    });
    child.stdin.end(text);
  });
}

/** Holds a saved file to being a picture a page draws, an SVG made into one in its place. */
export async function asDrawn(file: string, signal?: AbortSignal): Promise<DrawnPicture> {
  let bytes: Buffer = readFileSync(file);
  if (isSvg(bytes.toString("utf-8", 0, 4096))) {
    if (statSync(file).size > MAX_SVG_BYTES) throw new ArchiveError("too-large", `its SVG is over ${MAX_SVG_BYTES / 1024 / 1024} MiB`);
    try {
      bytes = await drawSvg(bytes, { side: PREVIEW_SIDE }, signal ? { signal } : {});
    } catch {
      throw new ArchiveError("wrong-type", "its SVG could not be drawn safely");
    }
    writeFileSync(file, bytes);
  }
  const size = sizeOf(bytes);
  if (!size || !DRAWN.includes(size.mime)) throw new ArchiveError("wrong-type", `it is not a picture a page draws${size ? `: ${size.mime}` : ""}`);
  return { ...size, mime: size.mime as DrawnPicture["mime"], bytes: bytes.length };
}
