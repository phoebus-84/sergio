/**
 * How well a drawn mouth followed a voice, from the mouth's opening measured in
 * each rendered frame (pixels of its inside, say) against the voice's loudness.
 * Loudness alone cannot judge a mouth's shapes (a voiced consonant is loud with a
 * small mouth), so it says whether the mouth moves in time; the closings on
 * m b p and the shut silences say whether it moves right.
 */
export interface SyncReport {
  /** Whether the mouth was seen opening at all: false when turned away or hidden. */
  seen: boolean;
  pearson: number | null;
  /** The shift, in frames, that fits best: above 0 the mouth moves ahead of the voice. */
  bestLead: { frames: number; r: number } | null;
  bilabialsShut: { shut: number; of: number; twoFrames: number } | null;
  /** The share of frames shut in silences of 0.3 s or more, or null when the voice has none. */
  silencesShut: number | null;
}

export interface SyncInput {
  /** The mouth's opening in each frame, frame i at i / fps. */
  areas: number[];
  fps: number;
  /** The voice's loudness at a moment of the frames' time, 0..1. */
  energyAt: (t: number) => number;
  /** The span of the voice in the frames' time. */
  from: number;
  to: number;
  /** When m b p are said, in the frames' time. */
  bilabials: { t: number; end: number }[];
}

const round = (x: number) => Math.round(x * 1000) / 1000;

export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]!; mb += b[i]!; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export function measureSync(input: SyncInput): SyncReport {
  const { areas, fps, energyAt, from, to } = input;
  const peak = Math.max(0, ...areas);
  const shut = (a: number) => a <= peak * 0.02;
  const inLine = (f: number) => f / fps >= from - 0.1 && f / fps <= to + 0.1;
  const frames = areas.map((_, f) => f).filter(inLine);
  const open = frames.filter((f) => !shut(areas[f]!)).length;
  if (!peak || open < frames.length * 0.02) return { seen: false, pearson: null, bestLead: null, bilabialsShut: null, silencesShut: null };

  const mouth = areas.map((a) => a / peak);
  const voice = areas.map((_, f) => energyAt(f / fps));
  const r = pearson(frames.map((f) => mouth[f]!), frames.map((f) => voice[f]!));

  let best = { frames: 0, r: -Infinity };
  for (let k = -6; k <= 6; k++) {
    const pairs = frames.filter((f) => f + k >= 0 && f + k < voice.length);
    const rk = pearson(pairs.map((f) => mouth[f]!), pairs.map((f) => voice[f + k]!));
    if (rk > best.r) best = { frames: k, r: rk };
  }

  let shutOnce = 0, shutTwice = 0;
  for (const b of input.bilabials) {
    let count = 0;
    for (let f = Math.max(0, Math.floor(b.t * fps) - 1); f <= Math.min(areas.length - 1, Math.ceil(b.end * fps) + 1); f++) if (shut(areas[f]!)) count++;
    if (count >= 1) shutOnce++;
    if (count >= 2) shutTwice++;
  }

  // Silences: stretches of 0.3 s or more within the voice where it is quiet.
  let quietFrames = 0, quietShut = 0;
  for (let i = 0; i < frames.length;) {
    if (voice[frames[i]!]! >= 0.02) { i++; continue; }
    let j = i;
    while (j < frames.length && voice[frames[j]!]! < 0.02) j++;
    if ((j - i) / fps >= 0.3) {
      // Not its first and last frame: a mouth that moves ahead of the voice may still be closing, or already opening.
      quietFrames += j - i - 2;
      for (let k = i + 1; k < j - 1; k++) if (shut(areas[frames[k]!]!)) quietShut++;
    }
    i = j;
  }

  return {
    seen: true,
    pearson: round(r),
    bestLead: { frames: best.frames, r: round(best.r) },
    bilabialsShut: { shut: shutOnce, of: input.bilabials.length, twoFrames: shutTwice },
    silencesShut: quietFrames ? round(quietShut / quietFrames) : null,
  };
}
