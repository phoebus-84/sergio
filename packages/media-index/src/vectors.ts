import { MediaIndexError } from "./errors.js";

/** The dot product of `length` numbers of `a` from `at` with `b`: the cosine, when both are normalised. */
export function dot(a: Float32Array, at: number, b: Float32Array, length = b.length): number {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, i = 0;
  for (; i + 3 < length; i += 4) {
    s0 += a[at + i]! * b[i]!;
    s1 += a[at + i + 1]! * b[i + 1]!;
    s2 += a[at + i + 2]! * b[i + 2]!;
    s3 += a[at + i + 3]! * b[i + 3]!;
  }
  for (; i < length; i++) s0 += a[at + i]! * b[i]!;
  return s0 + s1 + s2 + s3;
}

/** A copy of length 1. A vector with no direction, or with a number that is none, is refused. */
export function normalised(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  if (!Number.isFinite(length) || length === 0) throw new MediaIndexError("a vector of the model has no direction", "bad-input");
  return vector.map((value) => value / length);
}

/** The direction the vectors have together. Vectors that cancel out are represented by the first. */
export function meanDirection(vectors: readonly Float32Array[]): Float32Array {
  if (vectors.length === 1) return vectors[0]!;
  const sum = new Float32Array(vectors[0]!.length);
  for (const vector of vectors) for (let i = 0; i < sum.length; i++) sum[i]! += vector[i]!;
  return dot(sum, 0, sum) > 1e-12 ? normalised(sum) : vectors[0]!;
}
