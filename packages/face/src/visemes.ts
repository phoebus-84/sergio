/**
 * The studio-9 mouths (Preston Blair's set, as Rhubarb Lip Sync names it):
 * A closed (m b p) · B teeth together, most consonants, i · C open (e, æ, ə) ·
 * D wide open (a) · E rounded (o, ɝ) · F puckered (u, w) · G lip under the
 * teeth (f v) · H tongue (l, θ ð) · X at rest.
 */
export type Viseme = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "X";

export const VISEMES: readonly Viseme[] = ["A", "B", "C", "D", "E", "F", "G", "H", "X"];

const BY_SOUND: Record<string, Viseme> = {
  p: "A", b: "A", m: "A",
  f: "G", v: "G",
  l: "H", θ: "H", ð: "H",
  a: "D",
  e: "C", æ: "C", ə: "C",
  o: "E", ɝ: "E",
  u: "F", w: "F",
};

export function visemeOf(sound: string): Viseme {
  return BY_SOUND[sound] ?? "B";
}
