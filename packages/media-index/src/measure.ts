// How well a model finds, and how long it takes, on a person's own pictures:
// a folder and a list of descriptions in, the best of each out, with times.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Embedder } from "./embedder.js";
import { MediaIndexError } from "./errors.js";
import { MediaIndex } from "./media-index.js";

const PICTURES = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".avif"]);

export interface FinderMeasure {
  model: string;
  pictures: number;
  unreadable: string[];
  /** Milliseconds to load the picture half and embed the first picture. */
  firstPictureMs: number;
  /** Milliseconds a picture takes after that, reading it included. Null for a folder of one. */
  perPictureMs: number | null;
  queries: { text: string; ms: number; best: { file: string; score: number }[] }[];
}

export async function measureFinder(embedder: Embedder, folder: string, queries: readonly string[], options: { top?: number; signal?: AbortSignal } = {}): Promise<FinderMeasure> {
  const signal = options.signal ? { signal: options.signal } : {};
  const files = readdirSync(folder, { recursive: true, encoding: "utf-8" }).filter((file) => PICTURES.has(extname(file).toLowerCase())).sort();
  if (files.length === 0) throw new MediaIndexError(`there is no picture in ${folder}`, "bad-input");
  if (queries.length === 0) throw new MediaIndexError("there is no description to look for", "bad-input");
  const scratch = mkdtempSync(join(tmpdir(), "media-index-measure-"));
  try {
    const index = MediaIndex.open(scratch, embedder);
    const unreadable: string[] = [];
    const took: number[] = [];
    for (const file of files) {
      const start = performance.now();
      try {
        const [vector] = await embedder.pictures([join(folder, file)], signal);
        took.push(performance.now() - start);
        await index.write({ put: [{ id: file, stamp: file, moments: [{ at: null, vector: vector! }] }] });
      } catch (error) {
        if (!(error instanceof MediaIndexError) || error.code !== "unreadable-picture") throw error;
        unreadable.push(file);
      }
    }
    const answers: FinderMeasure["queries"] = [];
    for (const text of index.size > 0 ? queries : []) {
      const start = performance.now();
      const hits = await index.byDescription(text, { limit: options.top ?? 5, ...signal });
      answers.push({ text, ms: performance.now() - start, best: hits.map(({ item, score }) => ({ file: item.id, score })) });
    }
    const rest = took.slice(1);
    return {
      model: embedder.model, pictures: took.length, unreadable, firstPictureMs: took[0] ?? 0,
      perPictureMs: rest.length > 0 ? rest.reduce((sum, ms) => sum + ms, 0) / rest.length : null, queries: answers,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
