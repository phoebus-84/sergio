// ---------------------------------------------------------------------------
// The three questions an index of pictures answers
// ---------------------------------------------------------------------------
// By description, like this one, and the most different of a list. An item is
// a picture (one vector) or a clip (one vector per moment): it is answered
// once, with the moment that matched best. What the caller filters out is
// never answered, and its vectors are not read.
// ---------------------------------------------------------------------------

import { Worker } from "node:worker_threads";
import type { Embedder } from "./embedder.js";
import { MediaIndexError, throwIfAborted, type MediaIndexErrorCode } from "./errors.js";
import { Store, type Row } from "./store.js";
import { dot, meanDirection, normalised } from "./vectors.js";
import { withPauses } from "./pauses.js";
import { wordScoring } from "./words.js";

export interface IndexedItem<Meta = unknown> {
  id: string;
  stamp: string;
  words: string;
  meta: Meta;
  /** The instant of each of its vectors, seconds; `[null]` for a still picture. */
  at: readonly (number | null)[];
}

export interface NewItem<Meta = unknown> {
  id: string;
  /** What the vectors were made from (a content hash): how a caller knows the item needs no new ones. */
  stamp: string;
  /** Its own words: title, tags, notes. */
  words?: string;
  meta?: Meta;
  moments: readonly { at: number | null; vector: Float32Array }[];
}

export interface Filter<Meta = unknown> {
  /** Only these items. */
  ids?: Iterable<string>;
  /** Only the items this says yes to. */
  where?: (item: IndexedItem<Meta>) => boolean;
}

export interface Hit<Meta = unknown> {
  item: IndexedItem<Meta>;
  /** The moment that matched best, seconds; null for a still. */
  at: number | null;
  /** What the answer is ordered by. */
  score: number;
  /** The cosine between the moment and what was asked, -1 to 1. */
  picture: number;
  /** How much of the description its words say, 0 to 1; null when they were not asked for. */
  words: number | null;
}

export interface Pick<Meta = unknown> {
  item: IndexedItem<Meta>;
  /** How far it is from the nearest one picked before it (1 less the cosine); null for the first of one. */
  apart: number | null;
}

interface Best { row: Row; at: number; slot: number; picture: number }

const share = (value: number, name: string): number => {
  if (!(value >= 0 && value <= 1)) throw new MediaIndexError(`${name} is a number from 0 to 1, not ${value}`, "bad-input");
  return value;
};
const howMany = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) throw new MediaIndexError(`the number of answers is a whole number from 1, not ${value}`, "bad-input");
  return value;
};

/** Two pictures this near (a cosine) are one picture twice: "like this one" answers the second only when nothing else is left. */
const NEAR_COPY = 0.98;
/** "Like this one" keeps up to this much of vectors in memory; more are read again for each answer. */
const KEPT_BYTES = 64 * 1024 * 1024;

export class MediaIndex<Meta = unknown> {
  private constructor(private readonly store: Store, private readonly embedder: Embedder) {}

  /**
   * The index in `dir`, empty when there is none yet. Refused as `other-model`
   * when it was built with another model than the embedder's, and as `damaged`
   * when it cannot be read: `remove` it and build it again from the files.
   */
  static open<Meta = unknown>(dir: string, embedder: Embedder): MediaIndex<Meta> {
    return new MediaIndex<Meta>(Store.open(dir, embedder.model, embedder.dimension), embedder);
  }

  /** The same as `open`, giving the thread back as it reads: for a thread that has others to answer. */
  static async load<Meta = unknown>(dir: string, embedder: Embedder, signal?: AbortSignal): Promise<MediaIndex<Meta>> {
    return new MediaIndex<Meta>(await Store.load(dir, embedder.model, embedder.dimension, signal), embedder);
  }

  /** Delete the index in `dir`: it holds nothing the files do not. */
  static remove(dir: string): Promise<void> {
    return Store.remove(dir);
  }

  /**
   * The same on a thread of its own, for a process that has others to answer: a
   * disk that does not answer keeps that thread, and neither this one nor any
   * of those the process asks its files with. It does not keep the process alive.
   */
  static removeApart(dir: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(`
        const { workerData: { store, dir }, parentPort } = require("node:worker_threads");
        import(store).then(({ Store }) => Store.remove(dir))
          .then(() => parentPort.postMessage({}), ({ message, code }) => parentPort.postMessage({ message, code }));
      `, { eval: true, workerData: { store: new URL("./store.js", import.meta.url).href, dir } });
      worker.unref();
      worker.once("message", ({ message, code }: { message?: string; code?: string }) => {
        void worker.terminate();
        if (message === undefined) resolve();
        else if (code === "busy" || code === "in-the-way") reject(new MediaIndexError(message, code satisfies MediaIndexErrorCode));
        else reject(Object.assign(new Error(message), { code }));
      });
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("the thread that removes the media index ended without saying how")));
    });
  }

  get model(): string { return this.store.model; }
  get dimension(): number { return this.store.dimension; }
  get size(): number { return this.store.rows.size; }
  /** How many vectors the items have together. */
  get moments(): number { return [...this.store.rows.values()].reduce((sum, row) => sum + row.at.length, 0); }

  get(id: string): IndexedItem<Meta> | undefined {
    return this.store.rows.get(id) as IndexedItem<Meta> | undefined;
  }

  items(): Iterable<IndexedItem<Meta>> {
    return this.store.rows.values() as Iterable<IndexedItem<Meta>>;
  }

  /** An item's moments with their vectors, to give them to a copy of it. */
  async momentsOf(id: string): Promise<{ at: number | null; vector: Float32Array }[]> {
    const row = this.row(id);
    const vectors = await this.store.vectors(row.at.map((_, k) => row.slot + k));
    return row.at.map((at, k) => ({ at, vector: vectors[k]! }));
  }

  /**
   * Add or replace items, change the words and meta of others, remove others:
   * all of it or, when the write does not finish, none.
   */
  async write(change: {
    put?: readonly NewItem<Meta>[];
    update?: readonly { id: string; words?: string; meta?: Meta }[];
    remove?: readonly string[];
  }): Promise<void> {
    const put = (change.put ?? []).map((item) => {
      if (item.moments.length === 0) throw new MediaIndexError(`${item.id} has no moment to index`, "bad-input");
      return {
        id: item.id, stamp: item.stamp, words: item.words ?? "", meta: item.meta ?? null, at: item.moments.map(({ at }) => at),
        vectors: item.moments.map(({ vector }) => this.checked(vector)),
      };
    });
    await this.store.commit({ put, ...(change.update ? { update: change.update } : {}), ...(change.remove ? { remove: change.remove } : {}) });
  }

  /**
   * The items nearest to a description. `wordsWeight` w blends in the items'
   * own words: the pictures' cosines, spread over 0 to 1 between the lowest
   * and the highest of the items searched, count for 1 - w, and the share of
   * the description their words say for w. At 0 the score is the cosine.
   */
  async byDescription(text: string, options: Filter<Meta> & {
    limit?: number; wordsWeight?: number; signal?: AbortSignal;
    /** An item's words now, when the caller knows newer ones than were indexed. */
    wordsOf?: (item: IndexedItem<Meta>) => string;
  } = {}): Promise<Hit<Meta>[]> {
    if (!text.trim()) throw new MediaIndexError("say what to look for", "bad-input");
    const limit = howMany(options.limit ?? 10);
    const weight = share(options.wordsWeight ?? 0, "the weight of the words");
    const rows = this.admitted(options);
    if (rows.length === 0) return [];
    const [vector] = await this.embedder.text([text], options.signal ? { signal: options.signal } : {});
    const best = await this.best(rows, this.checked(vector!), options.signal);
    if (weight === 0) return this.hits(best.map((b) => ({ ...b, score: b.picture, words: null })), limit);
    const words = await withPauses(wordScoring(text, best.map(({ row }) => options.wordsOf?.(row as unknown as IndexedItem<Meta>) ?? row.words)), options.signal);
    let low = Infinity, high = -Infinity;
    for (const { picture } of best) {
      low = Math.min(low, picture);
      high = Math.max(high, picture);
    }
    return this.hits(best.map((b, k) => ({
      ...b, words: words[k]!, score: (1 - weight) * (high > low ? (b.picture - low) / (high - low) : 1) + weight * words[k]!,
    })), limit);
  }

  /**
   * Items near one of the index that are not near-duplicates of each other
   * (maximal marginal relevance): each is the one with the most of
   * (1 - diversity) × its nearness to the seed less diversity × its nearness
   * to the closest already chosen, a near-copy of one chosen (a cosine of
   * NEAR_COPY) coming only after all that are not. At 0, simply the nearest,
   * copies and all. Every item admitted is weighed, so the answer does not
   * depend on how many copies there are. The seed is not among them. `at` takes the seed's moment nearest to that instant; without
   * it, the direction all its moments have together.
   */
  async like(id: string, options: Filter<Meta> & { at?: number; limit?: number; diversity?: number; signal?: AbortSignal } = {}): Promise<Hit<Meta>[]> {
    const limit = howMany(options.limit ?? 10);
    const diversity = share(options.diversity ?? 0.5, "the diversity");
    const seed = this.row(id);
    const own = await this.store.vectors(seed.at.map((_, k) => seed.slot + k), options.signal);
    let vector = meanDirection(own);
    if (options.at !== undefined) {
      const away = seed.at.map((at) => Math.abs((at ?? 0) - options.at!));
      vector = own[away.indexOf(Math.min(...away))]!;
    }
    const near = await this.best(this.admitted(options).filter((row) => row.id !== id), vector, options.signal);
    if (diversity === 0) return this.hits(near.map((b) => ({ ...b, score: b.picture, words: null })), limit);
    const slots = near.map(({ slot }) => slot);
    const kept = slots.length * this.dimension * 4 <= KEPT_BYTES ? await this.store.vectors(slots, options.signal) : null;
    const closest = near.map(() => -Infinity);
    const left = new Set(near.keys());
    const chosen: (Best & { score: number; words: null })[] = [];
    while (chosen.length < limit && left.size > 0) {
      throwIfAborted(options.signal);
      let next = -1, most = -Infinity, copy = true;
      for (const k of left) {
        const score = (1 - diversity) * near[k]!.picture - (chosen.length === 0 ? 0 : diversity * closest[k]!);
        const again = closest[k]! >= NEAR_COPY;
        if (next < 0 || (copy && !again) || (copy === again && score > most)) [next, most, copy] = [k, score, again];
      }
      left.delete(next);
      chosen.push({ ...near[next]!, score: most, words: null });
      if (chosen.length === limit) break;
      if (kept) {
        await withPauses((function* () {
          let weighed = 0;
          for (const k of left) {
            closest[k] = Math.max(closest[k]!, dot(kept[k]!, 0, kept[next]!));
            if (++weighed % 512 === 0) yield;
          }
        })(), options.signal);
      } else {
        const [last] = await this.store.vectors([slots[next]!], options.signal);
        await this.store.scan(slots, (block, positions, from) => {
          positions.forEach((position, k) => { closest[from + k] = Math.max(closest[from + k]!, dot(block, position, last!)); });
        }, options.signal);
      }
    }
    return chosen.map((hit) => this.hit(hit));
  }

  /**
   * Of the given items, the `limit` most unlike each other: the two farthest
   * apart, then, each time, the one farthest from all that are kept. A clip
   * counts as the direction its moments have together. All of them, in this
   * order, when there are no more than `limit`.
   */
  async mostDifferent(ids: readonly string[], limit: number, options: Filter<Meta> & { signal?: AbortSignal } = {}): Promise<Pick<Meta>[]> {
    howMany(limit);
    const admitted = new Set(this.admitted(options));
    const rows = [...new Set(ids)].map((id) => this.row(id)).filter((row) => admitted.has(row));
    if (rows.length === 0) return [];
    const flat = await this.store.vectors(rows.flatMap((row) => row.at.map((_, k) => row.slot + k)), options.signal);
    let from = 0;
    const vectors = rows.map((row) => meanDirection(flat.slice(from, from += row.at.length)));
    const pick = (k: number, apart: number | null): Pick<Meta> => ({ item: rows[k] as unknown as IndexedItem<Meta>, apart });
    if (rows.length === 1 || limit === 1) return [pick(0, null)];
    let pair: [number, number] = [0, 1], widest = -Infinity;
    await withPauses((function* () {
      for (let a = 0; a < rows.length; a++) {
        for (let b = a + 1; b < rows.length; b++) {
          const apart = 1 - dot(vectors[a]!, 0, vectors[b]!);
          if (apart > widest) [pair, widest] = [[a, b], apart];
        }
        yield;
      }
    })(), options.signal);
    const picked = [pick(pair[0], null), pick(pair[1], widest)];
    const left = new Map(rows.map((_, k): [number, number] => [k, Math.min(...pair.map((p) => 1 - dot(vectors[k]!, 0, vectors[p]!)))]));
    for (const k of pair) left.delete(k);
    while (picked.length < limit && left.size > 0) {
      let next = -1, far = -Infinity;
      for (const [k, apart] of left) if (apart > far) [next, far] = [k, apart];
      left.delete(next);
      picked.push(pick(next, far));
      for (const [k, apart] of left) left.set(k, Math.min(apart, 1 - dot(vectors[k]!, 0, vectors[next]!)));
    }
    return picked;
  }

  private row(id: string): Row {
    const row = this.store.rows.get(id);
    if (!row) throw new MediaIndexError(`"${id}" is not in the index`, "not-indexed");
    return row;
  }

  private checked(vector: Float32Array): Float32Array {
    if (vector.length !== this.dimension) {
      throw new MediaIndexError(`a vector of ${vector.length} numbers does not fit an index of ${this.dimension}`, "bad-input");
    }
    return normalised(vector);
  }

  private admitted({ ids, where }: Filter<Meta>): Row[] {
    const rows = ids ? [...new Set(ids)].flatMap((id) => this.store.rows.get(id) ?? []) : [...this.store.rows.values()];
    return where ? rows.filter((row) => where(row as unknown as IndexedItem<Meta>)) : rows;
  }

  /** Each row's moment nearest to `vector`. */
  private async best(rows: readonly Row[], vector: Float32Array, signal?: AbortSignal): Promise<Best[]> {
    const order = [...rows].sort((a, b) => a.slot - b.slot);
    const slots: number[] = [];
    const owner: number[] = [];
    order.forEach((row, k) => row.at.forEach((_, moment) => {
      slots.push(row.slot + moment);
      owner.push(k);
    }));
    const best = order.map((row): Best => ({ row, at: 0, slot: row.slot, picture: -Infinity }));
    await this.store.scan(slots, (block, positions, from) => {
      for (let k = 0; k < positions.length; k++) {
        const picture = dot(block, positions[k]!, vector);
        const mine = best[owner[from + k]!]!;
        if (picture > mine.picture) {
          mine.picture = picture;
          mine.slot = slots[from + k]!;
          mine.at = mine.slot - mine.row.slot;
        }
      }
    }, signal);
    return best;
  }

  private hits(found: (Best & { score: number; words: number | null })[], limit: number): Hit<Meta>[] {
    return found.sort((a, b) => b.score - a.score || b.picture - a.picture).slice(0, limit).map((hit) => this.hit(hit));
  }

  private hit({ row, at, score, picture, words }: Best & { score: number; words: number | null }): Hit<Meta> {
    return { item: row as unknown as IndexedItem<Meta>, at: row.at[at]!, score, picture, words };
  }
}
