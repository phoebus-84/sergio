// An episode's take, aligned, and a face made on a rig: what pva_register_take,
// pva_align_take and pva_make_face leave, written by hand for the tools' tests.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const sha = (text: string | Buffer) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** A take of 2 s, "Mi porti a vedere": its audio, its timing and takes.json. */
export function writeTake(dir: string, options: { id?: string; aligned?: boolean; recordedAgain?: boolean } = {}): void {
  const id = options.id ?? "line";
  mkdirSync(join(dir, "assets", "takes"), { recursive: true });
  mkdirSync(join(dir, "artifacts", "narration"), { recursive: true });
  mkdirSync(join(dir, "artifacts", "timing"), { recursive: true });
  const audio = Buffer.from(`the voice of ${id}`);
  writeFileSync(join(dir, "assets", "takes", `${id}.wav`), audio);
  const words = [["Mi", 0.1, 0.25], ["porti", 0.25, 0.7], ["a", 0.7, 0.8], ["vedere", 0.8, 1.5]] as const;
  const timing = {
    apiVersion: "studio.video/v1alpha1", kind: "WordTiming", take: { id },
    audio: { path: `assets/takes/${id}.wav`, hash: sha(audio), durationSeconds: 2 },
    text: "Mi porti a vedere", language: "it",
    alignment: { provider: "qwen-local", method: "forced", createdAt: "2026-12-02T10:00:00.000Z" },
    words: words.map(([text, start, end]) => ({ text, start, end })),
    energy: { rate: 30, values: Array.from({ length: 61 }, (_, i) => (i / 30 > 0.1 && i / 30 < 1.5 ? 0.7 : 0)) },
  };
  const timingText = JSON.stringify(timing, null, 2);
  if (options.aligned !== false) writeFileSync(join(dir, "artifacts", "timing", `${id}.json`), timingText);
  const path = join(dir, "artifacts", "narration", "takes.json");
  let takes: { apiVersion: string; kind: string; takes: unknown[]; units: unknown[] };
  try { takes = JSON.parse(readFileSync(path, "utf8")); } catch { takes = { apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes", takes: [], units: [] }; }
  takes.takes = takes.takes.filter((t) => (t as { id: string }).id !== id);
  takes.takes.push({
    id, role: "apprentice", language: "it", text: "Mi porti a vedere",
    audio: { path: `assets/takes/${id}.wav`, hash: options.recordedAgain ? sha("another voice") : sha(audio), durationSeconds: 2 },
    voice: { provider: "qwen3-tts-local" },
    ...(options.aligned !== false ? { timing: { path: `artifacts/timing/${id}.json`, hash: sha(timingText) } } : {}),
  });
  takes.units = [{ id: "u", sequence: takes.takes.map((t) => ({ take: (t as { id: string }).id })) }];
  writeFileSync(path, JSON.stringify(takes, null, 2));
}

/** A face pva_make_face kept in the episode for a rig, made on `rig`'s bytes. */
export function writeFace(dir: string, name: string, rig: Uint8Array | string, options: { sheet?: boolean } = {}): string {
  const kept = join(dir, "artifacts", "face", name);
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, "face.json"), JSON.stringify({ format: "face-layer/1", found: "painted" }));
  for (const file of ["base.png", "masks.png", "landmark.png", "sheet.png"]) writeFileSync(join(kept, file), file);
  rmSync(join(kept, "sheet.json"), { force: true });
  if (options.sheet !== false) {
    writeFileSync(join(kept, "sheet.json"), JSON.stringify({
      found: "painted", rigSha256: sha(Buffer.from(rig)).slice(7), mouths: ["A", "B", "C", "D", "E", "F", "G", "H", "X"], expressions: ["neutral", "happy", "sad"], holdsTo: 60,
    }));
  }
  return `artifacts/face/${name}`;
}
