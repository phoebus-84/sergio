import type { ExpressionName } from "./expressions.js";
import type { Viseme } from "./visemes.js";

/**
 * What each mouth looks like, as numbers any drawing can read: how wide (1 = the mouth's
 * width at rest), how open at most (1 = as tall as wide), how round, how much of the
 * teeth and of the tongue shows, how pressed the lips are. `moves`: how open it is
 * follows the voice's loudness; the others hold their shape.
 */
export interface MouthShape { width: number; open: number; round: number; teeth: number; tongue: number; press: number; moves: boolean }

export const MOUTHS: Record<Viseme, MouthShape> = {
  X: { width: 0.85, open: 0, round: 0, teeth: 0, tongue: 0, press: 0, moves: false },
  A: { width: 0.78, open: 0, round: 0, teeth: 0, tongue: 0, press: 1, moves: false },
  B: { width: 0.95, open: 0.16, round: 0, teeth: 1, tongue: 0, press: 0, moves: false },
  C: { width: 1.0, open: 0.48, round: 0, teeth: 0.45, tongue: 0.15, press: 0, moves: true },
  D: { width: 1.0, open: 0.9, round: 0.05, teeth: 0.3, tongue: 0.35, press: 0, moves: true },
  E: { width: 0.74, open: 0.55, round: 0.55, teeth: 0, tongue: 0.2, press: 0, moves: true },
  F: { width: 0.5, open: 0.32, round: 1, teeth: 0, tongue: 0, press: 0, moves: true },
  G: { width: 0.9, open: 0.12, round: 0, teeth: 1, tongue: 0, press: 0, moves: false },
  H: { width: 0.95, open: 0.5, round: 0, teeth: 0.4, tongue: 1, press: 0, moves: true },
};

/**
 * What each feeling does to a face: brows raised (1 = by an eye's height) and their inner
 * ends raised (negative: drawn down, a frown), the corners of the mouth up or down, the
 * lower lids lifted (a smile in the eyes), the upper lids lowered (negative: eyes wider).
 */
export interface ExpressionShape { raise: number; inner: number; corners: number; lower: number; upper: number }

export const FACES: Record<ExpressionName, ExpressionShape> = {
  neutral: { raise: 0, inner: 0, corners: 0.15, lower: 0, upper: 0 },
  happy: { raise: 0.25, inner: 0, corners: 0.85, lower: 0.3, upper: 0 },
  sad: { raise: 0.1, inner: 0.75, corners: -0.55, lower: 0, upper: 0.3 },
  angry: { raise: -0.35, inner: -0.7, corners: -0.35, lower: 0.1, upper: 0.25 },
  surprised: { raise: 1.0, inner: 0.2, corners: 0, lower: 0, upper: -0.15 },
  asking: { raise: 0.7, inner: 0.35, corners: 0.3, lower: 0, upper: 0 },
};
