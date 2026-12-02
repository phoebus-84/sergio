import { g2p } from "./g2p/index.js";
import { knownEnglish } from "./g2p/en.js";
import { DIRECTIONS, EXPRESSIONS, isExpression, type ExpressionName } from "./expressions.js";
import { mulberry32 } from "./random.js";
import type { Phone } from "./types.js";
import { visemeOf, type Viseme } from "./visemes.js";

export interface TrackWord { text: string; start: number; end: number }

export interface TrackInput {
  /** The words of the voice with their times, in seconds of the audio. */
  words: TrackWord[];
  /** The voice's loudness, 0..1, sampled `rate` times a second from the audio's start. */
  energy: { rate: number; values: number[] };
  audioSeconds: number;
  /** ISO 639-1 code or a tag (en-US). Italian and English go by their sounds; any other by the energy. */
  language: string;
  /** Seconds of face before the voice starts, and after it ends. */
  offset?: number;
  tail?: number;
  /** The frame rate it will be seen at: m b p and u w are held for two of its frames. */
  fps?: number;
  /** How far the mouth moves ahead of the sound. */
  lead?: number;
  seed?: number;
  /** Feelings, timed from the start of the voice. */
  feels?: Feeling[];
  /** Where the eyes look, timed from the start of the voice: camera, a direction, or someone. */
  looks?: Look[];
}

export interface Feeling { at: number; name: ExpressionName; intensity: number }
export interface Look { at: number; target: string }

export interface VisemeEvent { t: number; v: Viseme; phoneme?: string; word?: string }
export interface SoundSpan { t: number; end: number; phoneme: string; word: string }

export interface FaceTrack {
  duration: number;
  visemeSet: "studio-9";
  visemes: VisemeEvent[];
  open: { rate: number; values: number[] };
  expressions: { from: number; to: number; name: ExpressionName; intensity: number; ease: number }[];
  gaze: { from: number; to: number; at: string }[];
  blinks: { t: number; why?: "gaze-shift" }[];
  saccades: { seed: number; amplitudeDeg: number; every: [number, number] };
  rules: "it-g2p@1" | "en-cmudict@1" | "energy@1";
  lead: number;
  checks: {
    bilabials: SoundSpan[];
    rounds: SoundSpan[];
    shortWords: { word: string; was: [number, number]; now: [number, number] }[];
    unknownWords: string[];
    notes: string[];
  };
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const SILENCE = 0.3; // a pause this long rests the mouth
const HOLD = 0.06; // no mouth shorter than this
const PER_SOUND = 0.05; // a word gets at least this much a sound
const EASE = 0.25;

/** How long a sound lasts against the others of its word. */
function weight(ph: Phone): number {
  const p = ph.p;
  let w = ph.vowel ? 1.0
    : p === "j" || p === "w" || p === "h" ? 0.45
    : ["p", "t", "k", "b", "d", "g"].includes(p) ? 0.55
    : ["m", "n", "ɲ", "ŋ"].includes(p) ? 0.6
    : ["f", "v", "s", "z", "ʃ", "ʒ", "θ", "ð"].includes(p) ? 0.7
    : ["tʃ", "dʒ", "ts", "dz"].includes(p) ? 0.75
    : 0.5;
  if (ph.long) w *= 1.7;
  return w;
}

export function faceTrack(input: TrackInput): FaceTrack {
  const offset = input.offset ?? 0, tail = input.tail ?? 0, fps = input.fps ?? 24, lead = input.lead ?? 0.04, seed = input.seed ?? 41;
  const duration = round(input.audioSeconds + offset + tail);
  const { rate, values } = input.energy;
  const energyAt = (t: number) => values[Math.round(t * rate)] ?? 0;
  const voiced = (a: number, b: number) => { let s = 0; for (let t = a; t < b; t += 1 / rate) s += energyAt(t); return s; };
  const language = input.language.toLowerCase().split(/[-_]/)[0]!;
  const byEnergy = g2p("a", language) === null;
  const notes: string[] = [];
  const unknownWords: string[] = [];
  const shortWords: FaceTrack["checks"]["shortWords"] = [];

  // Words too short for their sounds borrow time from the silence beside them, the side where the voice is.
  const words = input.words.map((w) => ({ ...w, phones: byEnergy ? [] : (g2p(w.text, language) ?? []) }));
  if (language === "en") for (const w of words) if (!knownEnglish(w.text) && /[a-z]/i.test(w.text)) unknownWords.push(w.text);
  for (let k = 0; k < words.length && !byEnergy; k++) {
    const w = words[k]!;
    const need = Math.max(w.phones.length, 1) * PER_SOUND, have = w.end - w.start;
    if (have >= need) continue;
    const prevEnd = k > 0 ? words[k - 1]!.end : 0;
    const nextStart = k + 1 < words.length ? words[k + 1]!.start : input.audioSeconds;
    let short = need - have;
    const was: [number, number] = [w.start, w.end];
    const back = () => { const g = Math.min(short, w.start - prevEnd); w.start -= g; short -= g; };
    const forth = () => { const g = Math.min(short, nextStart - w.end); w.end += g; short -= g; };
    if (voiced(prevEnd, w.start) >= voiced(w.end, nextStart)) { back(); forth(); } else { forth(); back(); }
    shortWords.push({ word: w.text, was, now: [round(w.start), round(w.end)] });
  }

  // The mouths: one for each sound, its share of its word; or, without rules, from the loudness.
  let ev: VisemeEvent[] = [{ t: 0, v: "X" }];
  const bilabials: SoundSpan[] = [], rounds: SoundSpan[] = [];
  for (let k = 0; k < words.length; k++) {
    const w = words[k]!;
    if (byEnergy) {
      for (let t = w.start; t < w.end; t += 1 / rate) {
        const e = energyAt(t);
        ev.push({ t: offset + t - lead, v: e < 0.05 ? "A" : e < 0.3 ? "B" : e < 0.6 ? "C" : "D", word: w.text });
      }
    } else {
      const total = w.phones.reduce((s, p) => s + weight(p), 0) || 1;
      let t = w.start;
      for (const ph of w.phones) {
        const d = ((w.end - w.start) * weight(ph)) / total;
        const v = visemeOf(ph.p);
        ev.push({ t: offset + t - lead, v, phoneme: ph.p, word: w.text });
        if (v === "A") bilabials.push({ t: round(offset + t), end: round(offset + t + d), phoneme: ph.p, word: w.text });
        if (v === "F") rounds.push({ t: round(offset + t), end: round(offset + t + d), phoneme: ph.p, word: w.text });
        t += d;
      }
    }
    const nextStart = k + 1 < words.length ? words[k + 1]!.start : Infinity;
    if (nextStart - w.end >= SILENCE) ev.push({ t: offset + w.end - lead + 0.02, v: "X" });
  }
  // A sound at the very start (led before it) is the mouth the face begins in: of all that fall at 0, the last.
  const timed = ev.map((e) => ({ ...e, t: round(Math.max(0, e.t)) })).sort((a, b) => a.t - b.t);
  ev = settle(timed.filter((e, i) => e.t > 0 || timed[i + 1]?.t !== 0), duration, fps);

  // How open: the loudness, lightly smoothed, read `lead` ahead as the mouths are.
  const n = Math.round(duration * rate) + 1;
  const raw = (t: number) => (t < 0 || t > input.audioSeconds ? 0 : energyAt(t));
  const open: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / rate - offset + lead;
    open.push(round(Math.min(1, 0.25 * raw(t - 1 / rate) + 0.5 * raw(t) + 0.25 * raw(t + 1 / rate))));
  }

  // Feelings and gaze, from voice time to track time; the first holds from the track's start.
  const feels = input.feels ?? [];
  const expressions = feels.map((f, i) => ({
    from: i === 0 ? 0 : round(f.at + offset), to: i + 1 < feels.length ? round(feels[i + 1]!.at + offset) : duration,
    name: f.name, intensity: f.intensity, ease: EASE,
  }));
  const looks = input.looks?.length ? input.looks : [{ at: 0, target: "camera" }];
  const gaze = looks.map((l, i) => ({
    from: i === 0 ? 0 : round(l.at + offset), to: i + 1 < looks.length ? round(looks[i + 1]!.at + offset) : duration, at: l.target,
  }));

  // Blinks: at every shift of the eyes of more than 20°, and between, every 2 to 4.5 s; never two within a second.
  const rnd = mulberry32(seed);
  const blinks: FaceTrack["blinks"] = [];
  const near = (t: number) => blinks.some((b) => Math.abs(b.t - t) < 1);
  for (let i = 1; i < gaze.length; i++) {
    const a = DIRECTIONS[gaze[i - 1]!.at], b = DIRECTIONS[gaze[i]!.at];
    const turn = a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : gaze[i - 1]!.at === gaze[i]!.at ? 0 : 90;
    if (turn > 20 && !near(gaze[i]!.from)) blinks.push({ t: gaze[i]!.from, why: "gaze-shift" });
  }
  for (let t = 0.6 + rnd() * 1.2; t < duration - 0.3; t += 2 + rnd() * 2.5) if (!near(t)) blinks.push({ t: round(t) });
  blinks.sort((a, b) => a.t - b.t);

  if (byEnergy) notes.push(`no rules for "${input.language}": the mouth follows the voice's loudness`);
  return {
    duration, visemeSet: "studio-9",
    visemes: ev.map((e) => ({ ...e, t: round(e.t) })),
    open: { rate, values: open },
    expressions, gaze, blinks,
    saccades: { seed, amplitudeDeg: 1.5, every: [0.6, 2.0] },
    rules: byEnergy ? "energy@1" : language === "en" ? "en-cmudict@1" : "it-g2p@1",
    lead,
    checks: { bilabials, rounds, shortWords, unknownWords, notes },
  };
}

/**
 * Merge repeats; then no mouth shorter than it can be seen. A closing (A) and a pucker (F) are kept
 * for two frames where their neighbours have room (the next mouth waits, or the closing starts sooner,
 * or both), else for 60 ms; only when even that does not fit does the least open neighbour give way. Any other mouth too short is
 * left out. Times are on a grid of a millisecond, as they are written, so a hold stays whole once written.
 */
function settle(list: VisemeEvent[], duration: number, fps: number): VisemeEvent[] {
  const protectedMouth = (v: Viseme) => v === "A" || v === "F";
  const least = (v: Viseme) => Math.ceil((protectedMouth(v) ? Math.max(HOLD, 2 / fps) : HOLD) * 1000 - 1e-9) / 1000;
  const merge = (l: VisemeEvent[]) => l.filter((e, i) => i === 0 || e.v !== l[i - 1]!.v);
  let ev = merge(list);
  const kept = new Set<VisemeEvent>();
  for (let pass = 0; pass < 10_000; pass++) {
    const end = (k: number) => (k + 1 < ev.length ? ev[k + 1]!.t : duration);
    const i = ev.findIndex((e, k) => k > 0 && !kept.has(e) && end(k) - e.t < least(e.v) - 1e-6);
    if (i < 0) break;
    const e = ev[i]!, need = least(e.v);
    if (!protectedMouth(e.v)) { ev.splice(i, 1); ev = merge(ev); continue; }
    const prev = ev[i - 1]!, next = ev[i + 1];
    // As late as the next mouth can wait, as early as the last one can let go: two frames if they fit,
    // else 60 ms, which keeps a quick vowel between two closings (mi-p) rather than shutting over it.
    const latestNext = Math.min(next ? end(i + 1) - least(next.v) : duration, duration);
    // Only the rest the face opens with may be cut to nothing; a sound it opens with keeps its time.
    const opening = i - 1 === 0 && prev.v === "X";
    const earliest = Math.max(opening ? prev.t : prev.t + least(prev.v), 0);
    const fits = [need, HOLD].find((hold) => latestNext - earliest >= hold - 1e-6);
    if (fits !== undefined) {
      const start = Math.max(earliest, Math.min(e.t, latestNext - fits));
      e.t = round(start);
      if (next) next.t = round(Math.max(next.t, start + fits));
      if (fits < need) kept.add(e);
      // A closing that starts where the opening rest did takes its place.
      if (opening && e.t <= prev.t) ev.splice(0, 1);
      continue;
    }
    // No room: the least open neighbour that is not itself a closing gives way; the rest at either end stays.
    const candidates = [i - 1 > 0 ? i - 1 : -1, next ? i + 1 : -1]
      .filter((k) => k > 0 && !protectedMouth(ev[k]!.v) && ev[k]!.v !== "X");
    if (candidates.length) {
      const k = candidates.reduce((a, b) => (GIVE[ev[a]!.v] <= GIVE[ev[b]!.v] ? a : b));
      ev.splice(k, 1);
      ev = merge(ev);
    } else kept.add(e);
  }
  return ev;
}

/** Which mouth gives way first when a closing needs its time: the least open. */
const GIVE: Record<Viseme, number> = { B: 0, G: 0, H: 1, C: 2, E: 2, D: 3, X: 4, A: 9, F: 9 };

/** "happy@0:0.8,asking@2.1" (times from the start of the voice, intensity 0..1), "happy:0.6" (over all of it) or "sad→happy" (the change halfway). */
export function parseFeels(text: string, seconds: number): Feeling[] {
  const named = (name: string): ExpressionName => {
    if (!isExpression(name)) throw new Error(`no feeling named "${name}": the faces know ${EXPRESSIONS.join(", ")}`);
    return name;
  };
  if (text.includes("→") || text.includes("->")) {
    const parts = text.split(/→|->/).map((s) => s.trim()).filter(Boolean);
    return parts.map((name, i) => ({ at: round((seconds * i) / parts.length), name: named(name), intensity: 0.8 }));
  }
  return text.split(",").map((s) => s.trim()).filter(Boolean).map((part) => {
    // name@at:intensity, or name:intensity from the start.
    const [head, when] = part.split("@");
    const [name, ownIntensity] = head!.split(":");
    const [at, intensity] = (when ?? `0${ownIntensity === undefined ? "" : `:${ownIntensity}`}`).split(":");
    return { at: Number(at), name: named(name!.trim()), intensity: intensity === undefined ? 0.8 : Number(intensity) };
  });
}

/** "camera@0,up-left@1.2,camera@1.6", times from the start of the voice; a name that is not a direction is someone. */
export function parseLooks(text: string): Look[] {
  return text.split(",").map((s) => s.trim()).filter(Boolean).map((part) => {
    const [target, at] = part.split("@");
    return { at: Number(at ?? 0), target: target!.trim() };
  });
}
