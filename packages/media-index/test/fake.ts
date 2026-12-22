import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { Embedder } from "../src/embedder.js";
import { MediaIndex, type NewItem } from "../src/media-index.js";

const made: string[] = [];
export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "media-index-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export const v = (...numbers: number[]): Float32Array => Float32Array.from(numbers);

/** Axes: water, city, people. A text is the sum of the axes it names. */
const AXES: Record<string, number[]> = { sea: [1, 0, 0], mare: [1, 0, 0], street: [0, 1, 0], person: [0, 0, 1] };

export function fakeEmbedder(model = "fake@1", dimension = 3): Embedder & { texts: number } {
  return {
    model, dimension, texts: 0,
    pictures: async () => { throw new Error("not in these tests"); },
    async text(texts) {
      this.texts += texts.length;
      return texts.map((text) => {
        const out = new Float32Array(dimension);
        for (const word of text.toLowerCase().split(/\s+/)) (AXES[word] ?? []).forEach((n, i) => { out[i]! += n; });
        return out.some((n) => n !== 0) ? out : out.fill(1);
      });
    },
  };
}

export const still = (id: string, vector: Float32Array, words = "", meta: unknown = null): NewItem => ({ id, stamp: `s-${id}`, words, meta, moments: [{ at: null, vector }] });

export async function indexOf(items: NewItem[], dir = scratch()): Promise<MediaIndex> {
  const index = MediaIndex.open(dir, fakeEmbedder());
  await index.write({ put: items });
  return index;
}
