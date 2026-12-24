// What a page can draw and nothing it could run: PNG, JPEG, GIF or WebP by its
// bytes. An SVG is a document, so it is drawn here and what goes on is a PNG.

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { ArchiveError } from "./errors.js";
import { sizeOf } from "./image-size.js";

/** What a preview is once saved, by its bytes. */
export interface DrawnPicture { mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; width: number; height: number; bytes: number }

/** The long side, in px, of the PNG an SVG preview is drawn as. */
export const PREVIEW_SIDE = 512;
/** An SVG larger than this is not drawn as a preview: it is parsed in this process. */
const MAX_SVG_BYTES = 1024 * 1024;
const DRAWN: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** An SVG by how it begins: a declaration, comments and a doctype may come first. */
const isSvg = (text: string): boolean => /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE\s+svg\b|<svg[\s>])/i.test(text.slice(0, 4096));

/**
 * An SVG drawn as a PNG, `width` px wide or, with `side`, that long on its long
 * side, with what it holds and nothing else: its links lead into itself, to the
 * web (which is not asked) or to data it carries, and it has no entities, or it
 * is refused. No script runs.
 */
export async function drawSvg(svg: Buffer, fit: { width: number } | { side: number }): Promise<Buffer> {
  const text = svg.toString("utf-8");
  const links = [...text.matchAll(/href\s*=\s*(["'])([\s\S]*?)\1/gi)].map(([, , link]) => link!.trim());
  if (/<!ENTITY/i.test(text) || !links.every((link) => link === "" || /^(?:#|data:|https?:)/i.test(link))) throw new Error("it names what is outside it");
  const { Resvg, renderAsync } = await import("@resvg/resvg-js");
  const font = { loadSystemFonts: false };
  if ("width" in fit) return (await renderAsync(text, { fitTo: { mode: "width", value: fit.width }, font })).asPng();
  const { width, height } = new Resvg(text, { font });
  return (await renderAsync(text, { fitTo: { mode: width >= height ? "width" : "height", value: fit.side }, font })).asPng();
}

/** Holds a saved file to being a picture a page draws, an SVG made into one in its place. */
export async function asDrawn(file: string): Promise<DrawnPicture> {
  let bytes: Buffer = readFileSync(file);
  if (isSvg(bytes.toString("utf-8", 0, 4096))) {
    if (statSync(file).size > MAX_SVG_BYTES) throw new ArchiveError("too-large", `its SVG is over ${MAX_SVG_BYTES / 1024 / 1024} MiB`);
    try {
      bytes = await drawSvg(bytes, { side: PREVIEW_SIDE });
    } catch {
      throw new ArchiveError("wrong-type", "its SVG could not be drawn safely");
    }
    writeFileSync(file, bytes);
  }
  const size = sizeOf(bytes);
  if (!size || !DRAWN.includes(size.mime)) throw new ArchiveError("wrong-type", `it is not a picture a page draws${size ? `: ${size.mime}` : ""}`);
  return { ...size, mime: size.mime as DrawnPicture["mime"], bytes: bytes.length };
}
