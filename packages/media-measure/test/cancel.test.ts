// A measure can be stopped: its FFmpeg and FFprobe end when the caller's
// signal does, and an audit whose decode failed stops its other passes. The
// children here would run long: they read a named pipe no one writes to, or
// they are a stand-in that sleeps; each test asks the system whether they are
// gone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditDelivery, measureDefects, MeasureError, probeMedia } from "../src/index.js";
import { workDir } from "./make.js";

let work: ReturnType<typeof workDir>;
beforeAll(() => { work = workDir("cancel"); });
afterAll(() => work.remove());

/** The processes whose command line holds `marker`. */
function running(marker: string): string[] {
  const out = spawnSync("pgrep", ["-af", marker], { encoding: "utf8" });
  return out.stdout.split("\n").filter((line) => line.trim() !== "" && !line.includes("pgrep"));
}

/** A named pipe no one writes to: FFmpeg and FFprobe wait on it until they are ended. */
function pipe(name: string): string {
  const file = join(work.dir, name);
  const made = spawnSync("mkfifo", [file]);
  if (made.status !== 0) throw new Error(`mkfifo ${file}: ${made.stderr}`);
  return file;
}

/** Settles within `ms`, or says it did not. */
async function within<T>(ms: number, promise: Promise<T>): Promise<{ settled: true; value?: T; error?: unknown } | { settled: false }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ settled: false }>((resolve) => { timer = setTimeout(() => resolve({ settled: false }), ms); });
  try {
    return await Promise.race([promise.then((value) => ({ settled: true as const, value }), (error: unknown) => ({ settled: true as const, error })), late]);
  } finally {
    clearTimeout(timer);
  }
}

const EXPECT = { width: 320, height: 180, fps: 30, frames: 60, audio: {} };

describe("a measure the caller stops", () => {
  const measures = {
    probeMedia: (file: string, signal: AbortSignal) => probeMedia(file, { signal }),
    measureDefects: (file: string, signal: AbortSignal) => measureDefects(file, { signal }),
    auditDelivery: (file: string, signal: AbortSignal) => auditDelivery(file, { ...EXPECT, loudness: { integrated: -14, truePeak: -1 } }, { signal, decoders: 1 }),
  };

  it.each(Object.keys(measures) as (keyof typeof measures)[])("%s ends its children on the signal and says it was stopped", async (name) => {
    const file = pipe(`${name}.mp4`);
    const controller = new AbortController();
    const measuring = measures[name](file, controller.signal);
    // The children are started and waiting on the pipe.
    for (let i = 0; i < 50 && running(file).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(running(file).length).toBeGreaterThan(0);
    controller.abort();
    const done = await within(5000, measuring);
    expect(done.settled).toBe(true);
    expect(done.settled && done.error).toBeInstanceOf(MeasureError);
    expect(done.settled && (done.error as MeasureError).code).toBe("aborted");
    expect(running(file)).toEqual([]);
  });

  it("is stopped by a time-out the same way", async () => {
    const file = pipe("timeout.mp4");
    const done = await within(5000, probeMedia(file, { signal: AbortSignal.timeout(200) }));
    expect(done.settled && (done.error as MeasureError).code).toBe("aborted");
    expect(running(file)).toEqual([]);
  });

  it("starts nothing when the signal has already ended", async () => {
    const file = pipe("already.mp4");
    const controller = new AbortController();
    controller.abort();
    await expect(measureDefects(file, { signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(running(file)).toEqual([]);
  });
});

describe("an audit whose decode fails", () => {
  it("stops the passes still reading the file before it answers", async () => {
    // FFprobe is a stand-in that would sleep a minute: only the audit's own stop ends it.
    const marker = `59.${process.pid}${Date.now() % 100000}`;
    const slow = join(work.dir, "slow-ffprobe");
    writeFileSync(slow, `#!/bin/sh\nexec sleep ${marker}\n`);
    chmodSync(slow, 0o755);
    const done = await within(5000, auditDelivery(join(work.dir, "absent.mp4"), EXPECT, { ffprobe: slow, decoders: 1 }));
    expect(done.settled && done.value).toMatchObject({ passed: false, checks: ["decode"], findings: [{ code: "decode-errors" }] });
    expect(running(`sleep ${marker}`)).toEqual([]);
  });
});
