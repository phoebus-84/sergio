// Speech and captions, measured over words the caller supplies. Nothing here
// listens: a transcript and its timings come from whatever recogniser or
// aligner the caller trusts, and these functions only count.

import { MeasureError, round } from "./run.js";

/** Words as they are compared: lower case, without punctuation, accents kept, digits kept. */
export function words(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    // an apostrophe inside a word stays (l'acqua, don't); every other mark is a space
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .replace(/(^|\s)'+|'+(\s|$)/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export interface WordErrorRate {
  /** (substitutions + deletions + insertions) / reference words. */
  wer: number;
  substitutions: number;
  deletions: number;
  insertions: number;
  referenceWords: number;
  hypothesisWords: number;
}

/**
 * Word error rate of a transcript (`hypothesis`: what was heard) against the
 * script (`reference`: what should have been said), by the fewest word
 * substitutions, deletions and insertions that turn one into the other.
 */
export function wordErrorRate(reference: string, hypothesis: string): WordErrorRate {
  const ref = words(reference);
  const hyp = words(hypothesis);
  if (ref.length === 0) throw new MeasureError("bad-options", "the reference has no words: a word error rate is a share of them");
  // cost[j] and the three counts behind it, row by row
  type Cell = { cost: number; s: number; d: number; i: number };
  let row: Cell[] = Array.from({ length: hyp.length + 1 }, (_, j) => ({ cost: j, s: 0, d: 0, i: j }));
  for (let r = 1; r <= ref.length; r++) {
    const next: Cell[] = [{ cost: r, s: 0, d: r, i: 0 }];
    for (let h = 1; h <= hyp.length; h++) {
      const same = ref[r - 1] === hyp[h - 1];
      const diagonal = row[h - 1]!;
      const up = row[h]!;
      const left = next[h - 1]!;
      const viaDiagonal = diagonal.cost + (same ? 0 : 1);
      const viaUp = up.cost + 1;
      const viaLeft = left.cost + 1;
      if (viaDiagonal <= viaUp && viaDiagonal <= viaLeft) next.push({ cost: viaDiagonal, s: diagonal.s + (same ? 0 : 1), d: diagonal.d, i: diagonal.i });
      else if (viaUp <= viaLeft) next.push({ cost: viaUp, s: up.s, d: up.d + 1, i: up.i });
      else next.push({ cost: viaLeft, s: left.s, d: left.d, i: left.i + 1 });
    }
    row = next;
  }
  const end = row[hyp.length]!;
  return {
    wer: round(end.cost / ref.length, 4),
    substitutions: end.s,
    deletions: end.d,
    insertions: end.i,
    referenceWords: ref.length,
    hypothesisWords: hyp.length,
  };
}

/** A caption, or a spoken sentence: when it starts (s) and what it says. */
export interface TimedText {
  start: number;
  end?: number;
  text: string;
}

export interface CaptionSync {
  /** Median distance (s) between a caption's start and the start of its sentence in the sound. */
  median: number | null;
  /** The largest distance, and which caption. */
  worst: { caption: number; seconds: number } | null;
  /** Each caption with the sentence it was matched to and how far it is from it (caption − sentence, s). */
  pairs: { caption: number; sentence: number; offset: number }[];
  /** Captions no sentence answers to, and sentences no caption shows. */
  unmatchedCaptions: number[];
  unmatchedSentences: number[];
}

/** How alike two texts are: shared words over the longer one's, 0 to 1. */
function alike(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Map<string, number>();
  for (const w of a) left.set(w, (left.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of b) {
    const n = left.get(w) ?? 0;
    if (n > 0) { shared++; left.set(w, n - 1); }
  }
  return shared / Math.max(a.length, b.length);
}

/**
 * How far each caption starts from the sentence it carries. Captions and
 * sentences are matched in order by their words (a caption that shares fewer
 * than `minAlike` of them with any sentence is unmatched), so a caption that
 * is missing does not shift every one after it.
 */
export function captionSync(captions: TimedText[], sentences: TimedText[], options: { minAlike?: number } = {}): CaptionSync {
  const minAlike = options.minAlike ?? 0.5;
  const c = captions.map((x) => words(x.text));
  const s = sentences.map((x) => words(x.text));
  // best[i][j]: the most likeness in total matching captions i.. with sentences j.., in order
  const best: number[][] = Array.from({ length: c.length + 1 }, () => new Array<number>(s.length + 1).fill(0));
  const like: number[][] = c.map((cw) => s.map((sw) => alike(cw, sw)));
  for (let i = c.length - 1; i >= 0; i--) {
    for (let j = s.length - 1; j >= 0; j--) {
      const pair = like[i]![j]! >= minAlike ? like[i]![j]! + best[i + 1]![j + 1]! : -1;
      best[i]![j] = Math.max(pair, best[i + 1]![j]!, best[i]![j + 1]!);
    }
  }
  const pairs: CaptionSync["pairs"] = [];
  const unmatchedCaptions: number[] = [];
  const unmatchedSentences: number[] = [];
  let i = 0, j = 0;
  while (i < c.length && j < s.length) {
    const pair = like[i]![j]! >= minAlike ? like[i]![j]! + best[i + 1]![j + 1]! : -1;
    if (pair >= best[i + 1]![j]! && pair >= best[i]![j + 1]!) {
      pairs.push({ caption: i, sentence: j, offset: round(captions[i]!.start - sentences[j]!.start) });
      i++; j++;
    } else if (best[i + 1]![j]! >= best[i]![j + 1]!) unmatchedCaptions.push(i++);
    else unmatchedSentences.push(j++);
  }
  while (i < c.length) unmatchedCaptions.push(i++);
  while (j < s.length) unmatchedSentences.push(j++);

  const distances = pairs.map((p) => Math.abs(p.offset)).sort((a, b) => a - b);
  const median = distances.length === 0 ? null
    : distances.length % 2 === 1 ? distances[(distances.length - 1) / 2]!
    : round((distances[distances.length / 2 - 1]! + distances[distances.length / 2]!) / 2);
  const worst = pairs.reduce<CaptionSync["worst"]>((w, p) => (!w || Math.abs(p.offset) > w.seconds ? { caption: p.caption, seconds: Math.abs(p.offset) } : w), null);
  return { median, worst, pairs, unmatchedCaptions, unmatchedSentences };
}

/** The cues of an SRT file as timed text; a cue that cannot be read is skipped. */
export function parseSrt(srt: string): TimedText[] {
  const stamp = (h: string, m: string, s: string, ms: string): number => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, "0")) / 1000;
  const out: TimedText[] = [];
  for (const block of srt.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const m = /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/.exec(lines[at]!);
    if (!m) continue;
    const text = lines.slice(at + 1).join(" ").replace(/<[^>]+>/g, "").trim();
    if (text) out.push({ start: stamp(m[1]!, m[2]!, m[3]!, m[4]!), end: stamp(m[5]!, m[6]!, m[7]!, m[8]!), text });
  }
  return out;
}
