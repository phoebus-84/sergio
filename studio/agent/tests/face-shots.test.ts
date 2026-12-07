// ---------------------------------------------------------------------------
// The takes of a shot laid on one sound track
// ---------------------------------------------------------------------------
// Real FFmpeg on real WAVs: two loud lines said over each other must not
// clip, and lines that do not meet must come out as they went in.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { speechTrack } from "../src/face-shots.js";

const RATE = 24_000;
const FULL = 32_767;

/** A tone as loud as asked (a share of full scale), for as long as asked: a WAV. */
function tone(path: string, seconds: number, loudness: number, frequency = 220): string {
  // FFmpeg's sine is an eighth of full scale.
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=${RATE}:duration=${seconds}`, "-af", `volume=${loudness * 8}`, "-c:a", "pcm_s16le", path]);
  return path;
}

/** A 16-bit mono WAV's samples. */
function samples(path: string): Int16Array {
  const bytes = readFileSync(path);
  let at = 12;
  while (at < bytes.length - 8) {
    const size = bytes.readUInt32LE(at + 4);
    if (bytes.toString("latin1", at, at + 4) === "data") {
      const data = bytes.subarray(at + 8, at + 8 + size);
      return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${path} has no data`);
}

describe("speechTrack", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "speech-track-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("lays two loud lines said over each other without clipping them", async () => {
    const one = tone(join(root, "one.wav"), 1, 0.7), other = tone(join(root, "other.wav"), 1, 0.7);
    const out = join(root, "track.wav");
    await speechTrack([{ audio: one, at: 0 }, { audio: other, at: 0.5 }], 2, out);
    const laid = samples(out);
    expect(laid.length).toBe(2 * RATE);
    // Summed, the half second they share would reach 1.4 of full scale: none of it is cut flat.
    const flat = laid.filter((s) => Math.abs(s) >= FULL).length;
    expect(flat).toBe(0);
    // And it is still loud where they meet: kept under full scale, not made quiet.
    const shared = laid.subarray(Math.round(0.6 * RATE), Math.round(0.9 * RATE));
    expect(Math.max(...Array.from(shared, Math.abs))).toBeGreaterThan(0.9 * FULL);
  });

  it("lays lines that do not meet as they were said, each at its moment, on a track as long as the shot", async () => {
    const one = tone(join(root, "one.wav"), 0.5, 0.7), other = tone(join(root, "other.wav"), 0.5, 0.7, 330);
    const out = join(root, "track.wav");
    await speechTrack([{ audio: one, at: 0.25 }, { audio: other, at: 1 }], 2, out);
    const laid = samples(out), a = samples(one), b = samples(other);
    expect(laid.length).toBe(2 * RATE);
    const at = (seconds: number) => Math.round(seconds * RATE);
    const off = (from: number, said: Int16Array) => Math.max(...Array.from(said, (s, i) => Math.abs(s - laid[from + i]!)));
    expect(off(at(0.25), a)).toBeLessThanOrEqual(1);
    expect(off(at(1), b)).toBeLessThanOrEqual(1);
    expect(Math.max(...Array.from(laid.subarray(0, at(0.25)), Math.abs))).toBe(0);
  });
});
