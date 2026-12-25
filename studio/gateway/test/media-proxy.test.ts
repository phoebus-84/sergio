// A proxy of a file of a level (ADR-0111): the real routes over a scratch
// library, with media FFmpeg makes here. The proxy is asked for with
// `?part=proxy`, made in the background one at a time, kept by the file's
// hash where its measure is, and said by the measure: not asked for yet,
// waiting, being made, ready, failed, or none for what a page shows as it is.
// No ask waits for FFmpeg; the tests wait for the queue to be empty.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFile, chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { registerEditorRoutes } from "../src/routes/editor.js";
import { registerMediaRoutes } from "../src/routes/media.js";
import { MediaMeasures } from "../src/workspace/media-measures.js";
import { MediaProxies, type MediaProxiesOptions, type ProxySettled } from "../src/workspace/media-proxies.js";

/**
 * Whether the doors answer that another change is at work, as they do while something is moved: always (`busy`), or once, after
 * `refused` writes of the engine's own; and what happens (`once`) right after the engine's folder was looked at.
 */
const doors = vi.hoisted(() => ({ busy: false, refused: null as number | null, once: null as null | (() => Promise<unknown>) }));
vi.mock("@studio/contracts/src/doors.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/doors.mjs")>();
  const { FilesBusyError } = await import("@studio/contracts/src/file-locks.mjs");
  return {
    ...real,
    enginesOwn: (...given: Parameters<typeof real.enginesOwn>) => (doors.busy || (doors.refused !== null && doors.refused-- === 0)
      ? Promise.reject(new FilesBusyError(`Something is moved in ${given[0]} now: try again`)) : real.enginesOwn(...given)),
  };
});
vi.mock("@studio/contracts/src/engine-folder.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/engine-folder.mjs")>();
  return { ...real, engineFolder: async (...given: Parameters<typeof real.engineFolder>) => { const found = await real.engineFolder(...given); await doors.once?.(); return found; } };
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
const ffprobe = (...args: string[]) => execFileSync("ffprobe", ["-v", "error", ...args], { encoding: "utf8" });

const EPISODE = "/api/channels/acme/series/s1/episodes/ep-01";
let scratch: string;
let root: string;
let outside: string;
let app: FastifyInstance;
let measures: MediaMeasures;
let proxies: MediaProxies;
let settled: ProxySettled[];
const unit = () => join(root, "acme", "series", "s1", "episodes", "ep-01");
const store = () => join(root, "acme", ".cache", "media");

async function serve(options: MediaProxiesOptions = {}): Promise<void> {
  await app?.close();
  await proxies?.stop();
  app = Fastify();
  measures = new MediaMeasures({ root });
  settled = [];
  proxies = new MediaProxies({ onSettled: (one) => settled.push(one), ...options });
  registerEditorRoutes(app, { root });
  registerMediaRoutes(app, { root, measures, proxies });
  await app.ready();
}

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });

/** A film a camera or an encoder would hand over: long groups of pictures, B-frames. */
function film(name: string, options: { size?: string; rate?: number; seconds?: number; sound?: boolean; pixels?: string; indexFirst?: boolean } = {}): string {
  const file = join(unit(), "assets", name);
  const { size = "320x180", rate = 25, seconds = 1, sound = true, pixels = "yuv420p", indexFirst = false } = options;
  ffmpeg(
    "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`,
    ...(sound ? ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", pixels, "-g", "250", "-bf", "2", ...(sound ? ["-c:a", "aac", "-ac", "1"] : []), ...(indexFirst ? ["-movflags", "+faststart"] : []), file,
  );
  return file;
}

/** The measure of `file`, held to its schema. */
async function measured(file: string, headers: Record<string, string> = {}) {
  const res = await get(`${EPISODE}/media/${file}`, headers);
  expect(res.statusCode, res.body).toBe(200);
  expect(validateLevelFiles("MediaMeasure", res.json())).toEqual([]);
  return { ...res.json(), etag: res.headers.etag as string };
}

/** The proxy asked for: its answer held to its schema. */
async function asked(file: string, status?: number) {
  const res = await get(`${EPISODE}/media/${file}?part=proxy`);
  if (status !== undefined) expect(res.statusCode, res.body).toBe(status);
  expect(validateLevelFiles("MediaProxy", res.json()), res.body).toEqual([]);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.body).not.toContain(root);
  return res.json();
}

function refused(res: { statusCode: number; body: string; json: () => any }, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(validateGatewayError(res.json())).toEqual([]);
  expect(res.json().error).toBe(code);
  expect(res.body).not.toContain(root);
  return res.json();
}

/** Where a proxy is on the disk, from the address the answer gave. */
const onDisk = (url: string): string => join(root, ...url.slice("/library/".length).split("/").map(decodeURIComponent));

/** A proxy's frames, as `K` for a key frame and the picture's type for any other. */
const frames = (file: string): string[] =>
  ffprobe("-select_streams", "v:0", "-show_entries", "frame=key_frame,pict_type", "-of", "csv=p=0", file).trim().split("\n").map((line) => {
    const [key, type] = line.split(",");
    return key === "1" ? "K" : type!.trim();
  });

const streams = (file: string): { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string; has_b_frames?: number; channels?: number; pix_fmt?: string }[] =>
  JSON.parse(ffprobe("-show_streams", "-of", "json", file)).streams;

/** An FFmpeg that waits for `gate` to be there before it is FFmpeg: what a test holds a making with. */
async function gated(gate: string): Promise<string> {
  const file = join(scratch, "gated-ffmpeg");
  await writeFile(file, `#!/bin/sh\nwhile [ ! -e '${gate}' ]; do sleep 0.02; done\nexec ffmpeg "$@"\n`);
  await chmod(file, 0o755);
  return file;
}

/** An FFmpeg that does `first`, a piece of shell, until `mended` is there; then it is FFmpeg. Its last argument, what it is to write, is `$out`. */
async function untilMended(mended: string, first: string): Promise<string> {
  const file = join(scratch, "failing-ffmpeg");
  await writeFile(file, `#!/bin/sh\nif [ ! -e '${mended}' ]; then\nfor out; do :; done\n${first}\nfi\nexec ffmpeg "$@"\n`);
  await chmod(file, 0o755);
  return file;
}

async function until(what: () => boolean | Promise<boolean>, ms = 30_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await what()) return true;
  return what();
}

/** The half-made proxies in the store. */
const partials = async (): Promise<string[]> => (existsSync(store()) ? (await readdir(store())).filter((name) => name.endsWith(".proxy.partial.mp4")) : []);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "gw-media-proxy-"));
  root = join(scratch, "library");
  outside = join(scratch, "outside");
  await mkdir(join(unit(), "assets"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await serve();
});

afterEach(async () => {
  await app?.close();
  measures?.stop();
  await proxies?.stop();
  await rm(scratch, { recursive: true, force: true });
});

describe.skipIf(!hasFfmpeg)("a proxy of a file of a level", () => {
  it("is made when it is asked for and not before, in the background, and the measure says where it stands and where it is", async () => {
    film("wide.mp4", { size: "1280x720", seconds: 2 });
    const before = await measured("assets/wide.mp4");
    const hex = before.hash.slice(7);
    expect(before.proxy).toEqual({ state: "absent", url: `/library/acme/.cache/media/${hex}/proxy.mp4` });
    // A measure asks for nothing: a grid of a thousand files starts no FFmpeg of this kind.
    await measured("assets/wide.mp4");
    expect(proxies.started).toBe(0);
    expect(proxies.load).toEqual({ making: 0, waiting: 0 });

    const first = await asked("assets/wide.mp4", 202);
    expect(["queued", "making"]).toContain(first.state);
    expect(first.url).toBe(before.proxy.url);
    await proxies.idle();

    const ready = await asked("assets/wide.mp4", 200);
    expect(ready).toEqual({ state: "ready", url: before.proxy.url });
    expect(settled).toEqual([{ project: "acme", hash: hex, state: "ready" }]);
    // The measure says so too, under another tag: a client that kept the first one is told.
    const after = await measured("assets/wide.mp4", { "if-none-match": before.etag });
    expect(after.proxy).toEqual(ready);
    expect(after.etag).not.toBe(before.etag);
    expect((await get(`${EPISODE}/media/assets/wide.mp4`, { "if-none-match": after.etag })).statusCode).toBe(304);

    // The proxy itself: 540 high, a key frame every 12 frames exactly, no B-frame, the source's rate, stereo AAC.
    const file = onDisk(ready.url);
    const [video, sound] = [streams(file).find((s) => s.codec_type === "video")!, streams(file).find((s) => s.codec_type === "audio")!];
    expect(video).toMatchObject({ codec_name: "h264", width: 960, height: 540, r_frame_rate: "25/1", avg_frame_rate: "25/1", has_b_frames: 0, pix_fmt: "yuv420p" });
    expect(sound).toMatchObject({ codec_name: "aac", channels: 2 });
    const shown = frames(file);
    expect(shown).toHaveLength(50);
    expect(shown.map((type, at) => (type === "K" ? at : -1)).filter((at) => at >= 0)).toEqual([0, 12, 24, 36, 48]);
    expect(new Set(shown)).toEqual(new Set(["K", "P"]));
    // The source had neither: long groups and B-frames are what the proxy is for.
    expect(frames(join(unit(), "assets", "wide.mp4")).filter((type) => type === "K")).toHaveLength(1);
    expect(frames(join(unit(), "assets", "wide.mp4"))).toContain("B");
    // Fast start: the index is before the pictures, so an element plays from a range.
    const bytes = await readFile(file);
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
    // Nothing beside the source, nothing half-made left.
    expect((await readdir(join(unit(), "assets"))).sort()).toEqual(["wide.mp4"]);
    expect(await partials()).toEqual([]);
  }, 120_000);

  it("never enlarges a small film, gives an odd size even ones, keeps its rate, and gives a silent film no sound", async () => {
    film("small.mp4", { size: "321x181", rate: 30, sound: false, pixels: "yuv444p" });
    await asked("assets/small.mp4", 202);
    await proxies.idle();
    const ready = await asked("assets/small.mp4", 200);
    expect(ready.state).toBe("ready");
    const made = streams(onDisk(ready.url));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ codec_type: "video", width: 320, height: 180, r_frame_rate: "30/1", has_b_frames: 0, pix_fmt: "yuv420p" });
    expect(frames(onDisk(ready.url)).map((type, at) => (type === "K" ? at : -1)).filter((at) => at >= 0)).toEqual([0, 12, 24]);
  }, 120_000);

  it("is kept by the file's bytes: asked again it is not made again, a copy of the file has it already, a changed file gets another", async () => {
    const file = film("take.mp4");
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    const first = await asked("assets/take.mp4", 200);
    expect(first.state).toBe("ready");
    expect(proxies.started).toBe(1);
    // The same bytes under another name: the proxy is theirs too.
    await copyFile(file, join(unit(), "assets", "take-copy.mp4"));
    expect(await asked("assets/take-copy.mp4", 200)).toEqual(first);
    expect(proxies.started).toBe(1);
    // Another gateway on the same library finds it kept.
    await serve();
    expect((await measured("assets/take.mp4")).proxy).toEqual(first);
    expect(await asked("assets/take.mp4", 200)).toEqual(first);
    expect(proxies.started).toBe(0);

    // Changed: another hash, so no proxy yet, and another one when asked.
    film("take.mp4", { rate: 24 });
    const changed = await measured("assets/take.mp4");
    expect(changed.proxy.state).toBe("absent");
    expect(changed.proxy.url).not.toBe(first.url);
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    const second = await asked("assets/take.mp4", 200);
    expect(second).toEqual({ state: "ready", url: changed.proxy.url });
    expect(streams(onDisk(second.url))[0]).toMatchObject({ r_frame_rate: "24/1" });
    expect(proxies.started).toBe(1);
    // The first is still what the copy's bytes have.
    expect((await measured("assets/take-copy.mp4")).proxy).toEqual(first);
  }, 120_000);

  it("makes one at a time: a second waits in the queue, each ask answers at once, and both are made", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await gated(gate) });
    film("one.mp4");
    film("two.mp4", { rate: 24 });
    const one = await asked("assets/one.mp4", 202);
    const two = await asked("assets/two.mp4", 202);
    expect(two.state).toBe("queued");
    expect(await until(() => proxies.load.making === 1)).toBe(true);
    expect(proxies.load).toEqual({ making: 1, waiting: 1 });
    // Asked again while it stands there: the same one, said as it is, nothing started twice.
    expect((await asked("assets/one.mp4", 202)).state).toBe("making");
    expect((await asked("assets/two.mp4", 202)).state).toBe("queued");
    expect((await measured("assets/one.mp4")).proxy).toMatchObject({ state: "making", url: one.url });
    expect((await measured("assets/two.mp4")).proxy).toMatchObject({ state: "queued", url: two.url });
    expect(proxies.load).toEqual({ making: 1, waiting: 1 });
    expect(existsSync(onDisk(one.url))).toBe(false);

    await writeFile(gate, "");
    await proxies.idle();
    expect(proxies.mostAtOnce).toBe(1);
    expect(proxies.started).toBe(2);
    expect(settled.map((s) => s.state)).toEqual(["ready", "ready"]);
    expect(settled.map((s) => s.hash)).toEqual([one.url, two.url].map((url) => url.split("/").at(-2)));
    expect((await asked("assets/one.mp4", 200)).state).toBe("ready");
    expect((await asked("assets/two.mp4", 200)).state).toBe("ready");
  }, 120_000);

  it("says how far a making is", async () => {
    film("long.mp4", { seconds: 4 });
    await asked("assets/long.mp4", 202);
    const seen: number[] = [];
    await until(async () => {
      const { proxy } = await measured("assets/long.mp4");
      if (proxy.state === "making" && typeof proxy.progress === "number") seen.push(proxy.progress);
      return proxy.state === "ready";
    });
    await proxies.idle();
    for (const progress of seen) {
      expect(progress).toBeGreaterThanOrEqual(0);
      expect(progress).toBeLessThanOrEqual(1);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  }, 120_000);

  it("says a film FFmpeg cannot decode failed, with why and no place on the machine, and does not make it again", async () => {
    const file = film("broken.mp4", { indexFirst: true });
    // Its index says a film, its pictures are noise: it measures, and does not decode.
    const bytes = await readFile(file);
    const pictures = bytes.indexOf("mdat") + 4;
    expect(pictures).toBeGreaterThan(4);
    for (let at = pictures; at < bytes.length; at += 1) bytes[at] = (at * 7) % 251;
    await writeFile(file, bytes);
    const before = await measured("assets/broken.mp4");
    expect(before.kind).toBe("film");

    await asked("assets/broken.mp4", 202);
    await proxies.idle();
    const failed = await asked("assets/broken.mp4", 200);
    expect(failed.state).toBe("failed");
    expect(failed.url).toBe(before.proxy.url);
    expect(failed.reason).toMatch(/^FFmpeg could not make it: /);
    expect(JSON.stringify([failed, settled])).not.toContain(scratch);
    expect(settled).toEqual([{ project: "acme", hash: before.hash.slice(7), state: "failed", reason: failed.reason }]);
    expect((await measured("assets/broken.mp4")).proxy).toEqual(failed);
    expect(existsSync(onDisk(failed.url))).toBe(false);
    expect(await partials()).toEqual([]);
    // The same bytes would fail the same way.
    await asked("assets/broken.mp4", 200);
    await proxies.idle();
    expect(proxies.started).toBe(1);
  }, 120_000);

  it("makes none of what a page shows as it is: a picture, a text, a sound a page plays; and a sound it does not play gets one, sound alone", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x36", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "voice.wav"));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "voice.aiff"));
    await writeFile(join(unit(), "assets", "notes.md"), "# Notes\n");
    for (const [name, reason] of [["plate.png", "a picture is shown as it is"], ["voice.wav", "a page plays this sound as it is"], ["notes.md", "it is not media"]] as const) {
      expect((await measured(`assets/${name}`)).proxy, name).toEqual({ state: "none", url: null, reason });
      expect(await asked(`assets/${name}`, 200), name).toEqual({ state: "none", url: null, reason });
    }
    expect(proxies.started).toBe(0);

    expect((await measured("assets/voice.aiff")).proxy.state).toBe("absent");
    await asked("assets/voice.aiff", 202);
    await proxies.idle();
    const ready = await asked("assets/voice.aiff", 200);
    expect(ready.state).toBe("ready");
    expect(streams(onDisk(ready.url)).map((s) => [s.codec_type, s.codec_name, s.channels])).toEqual([["audio", "aac", 2]]);
  }, 120_000);

  it("is refused as the measure is: a path out of the level, through a link out of it, by a dot name, or not there; and nothing is made", async () => {
    film("take.mp4");
    await copyFile(join(unit(), "assets", "take.mp4"), join(outside, "secret.mp4"));
    await copyFile(join(unit(), "assets", "take.mp4"), join(unit(), "assets", ".hidden.mp4"));
    await symlink(join(outside, "secret.mp4"), join(unit(), "assets", "linked.mp4"));
    await symlink(".hidden.mp4", join(unit(), "assets", "shown.mp4"));
    refused(await get(`${EPISODE}/media/..%2F..%2F..%2F..%2F..%2F..%2Foutside%2Fsecret.mp4?part=proxy`), 403, "FORBIDDEN");
    refused(await get(`${EPISODE}/media/assets/linked.mp4?part=proxy`), 403, "FORBIDDEN");
    refused(await get(`${EPISODE}/media/assets/.hidden.mp4?part=proxy`), 404, "NOT_FOUND");
    refused(await get(`${EPISODE}/media/assets/shown.mp4?part=proxy`), 404, "NOT_FOUND");
    refused(await get(`${EPISODE}/media/assets/nowhere.mp4?part=proxy`), 404, "NOT_FOUND");
    refused(await get(`${EPISODE}/media/assets?part=proxy`), 400, "BAD_REQUEST");
    await proxies.idle();
    expect(proxies.started).toBe(0);
    expect(measures.started).toBe(0);
    expect(existsSync(store())).toBe(false);
    expect(await readdir(outside)).toEqual(["secret.mp4"]);
  }, 60_000);

  it("keeps no proxy of a file that changed while it was made, and makes it when asked again", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await gated(gate) });
    const file = film("take.mp4");
    const first = await asked("assets/take.mp4", 202);
    expect(await until(() => proxies.load.making === 1)).toBe(true);
    await appendFile(file, "more");
    await writeFile(gate, "");
    await proxies.idle();
    expect(existsSync(onDisk(first.url))).toBe(false);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ state: "failed", reason: "take.mp4 changed while its proxy was made: ask again" });
    // The file is other bytes now: its own proxy is asked for, and made.
    const now = await measured("assets/take.mp4");
    expect(now.proxy.state).toBe("absent");
    expect(now.proxy.url).not.toBe(first.url);
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    expect((await asked("assets/take.mp4", 200)).state).toBe("ready");
  }, 120_000);

  it("ends the making when the gateway stops, leaves nothing half-made, and removes what a gateway that died left", async () => {
    const gate = join(scratch, "never");
    await serve({ ffmpegPath: await gated(gate) });
    film("one.mp4");
    film("two.mp4", { rate: 24 });
    const one = await asked("assets/one.mp4", 202);
    await asked("assets/two.mp4", 202);
    expect(await until(() => proxies.load.making === 1)).toBe(true);
    const marker = join(scratch, "gated-ffmpeg");
    expect(spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim()).not.toBe("");
    await proxies.stop();
    expect(proxies.load).toEqual({ making: 0, waiting: 0 });
    expect(spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim()).toBe("");
    expect(await partials()).toEqual([]);
    expect(settled).toEqual([]);
    expect(existsSync(onDisk(one.url))).toBe(false);

    // What a gateway that was killed left: a partial named by a process that is gone.
    const gone = spawnSync("true").pid!;
    const hex = one.url.split("/").at(-2)!;
    const abandoned = `.${hex}.${gone}.7.proxy.partial.mp4`;
    await writeFile(join(store(), abandoned), "half a film");
    await serve();
    expect((await asked("assets/one.mp4", 202)).state).not.toBe("failed");
    await proxies.idle();
    expect((await asked("assets/one.mp4", 200)).state).toBe("ready");
    expect(await partials()).toEqual([]);
  }, 120_000);

  it("ends a making past its time-out: no FFmpeg is left, nothing is kept, it is said failed, and another ask tries again", async () => {
    await serve({ ffmpegPath: await gated(join(scratch, "never")), timeoutMs: 100 });
    film("take.mp4");
    const first = await asked("assets/take.mp4", 202);
    await proxies.idle();
    expect(settled).toEqual([{ project: "acme", hash: first.url.split("/").at(-2), state: "failed", reason: "it took more than 0.1 s" }]);
    expect((await measured("assets/take.mp4")).proxy).toEqual({ state: "failed", url: first.url, reason: "it took more than 0.1 s" });
    expect(spawnSync("pgrep", ["-f", join(scratch, "gated-ffmpeg")], { encoding: "utf8" }).stdout.trim()).toBe("");
    expect(await partials()).toEqual([]);
    // A failure of the moment: asked again, it is tried again.
    expect(["queued", "making"]).toContain((await asked("assets/take.mp4", 202)).state);
    await proxies.idle();
    expect(proxies.started).toBe(2);
  }, 60_000);

  it("follows no link planted where a proxy is kept: it is not said ready, and no proxy is written through it", async () => {
    film("take.mp4");
    const before = await measured("assets/take.mp4");
    await writeFile(join(outside, "secret.mp4"), "outside");
    await symlink(join(outside, "secret.mp4"), onDisk(before.proxy.url));
    const proof = join(onDisk(before.proxy.url), "..", "proxy.json");
    await writeFile(join(outside, "secret.json"), "outside");
    await symlink(join(outside, "secret.json"), proof);
    expect((await measured("assets/take.mp4")).proxy.state).toBe("absent");
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    expect((await asked("assets/take.mp4", 200)).state).toBe("ready");
    for (const name of ["secret.mp4", "secret.json"]) expect(await readFile(join(outside, name), "utf8")).toBe("outside");
    expect((await lstat(proof)).isFile()).toBe(true);
    expect(streams(onDisk(before.proxy.url))[0]).toMatchObject({ codec_name: "h264" });
  }, 120_000);

  it("makes one of a file asked for twice at once", async () => {
    film("take.mp4");
    await measured("assets/take.mp4");
    const answers = await Promise.all([1, 2, 3, 4].map(() => asked("assets/take.mp4", 202)));
    expect(new Set(answers.map((answer) => answer.url)).size).toBe(1);
    await proxies.idle();
    expect(proxies.started).toBe(1);
    expect(settled).toHaveLength(1);
  }, 120_000);
});

describe.skipIf(!hasFfmpeg)("a proxy that could not be made for what passes", () => {
  afterEach(() => { Object.assign(doors, { busy: false, refused: null, once: null }); });

  /** Fails for `reason`, says it nowhere on the machine, leaves nothing, and is made at the next ask once `mend` was done. */
  async function passes(reason: RegExp | string, mend: () => Promise<unknown>, again = "assets/take.mp4"): Promise<void> {
    await proxies.idle();
    expect(settled).toEqual([{ project: "acme", hash: expect.any(String), state: "failed", reason: typeof reason === "string" ? reason : expect.stringMatching(reason) }]);
    expect(JSON.stringify(settled)).not.toContain(scratch);
    expect(await partials()).toEqual([]);
    await mend();
    // Asked again, by whoever asks next, and with no gateway started anew.
    expect(["queued", "making"]).toContain((await asked(again, 202)).state);
    await proxies.idle();
    expect((await asked(again, 200)).state).toBe("ready");
  }

  it("is made of a file moved while its proxy waited, by the name it has now", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await gated(gate) });
    film("other.mp4", { rate: 24 });
    const file = film("take.mp4");
    await asked("assets/other.mp4", 202);
    expect((await asked("assets/take.mp4", 202)).state).toBe("queued");
    await rename(file, join(unit(), "assets", "moved.mp4"));
    await writeFile(gate, "");
    await proxies.idle();
    expect(settled.shift()).toMatchObject({ state: "ready" });
    await passes("take.mp4 is not there any more: it was moved or taken away while its proxy waited or was made. Ask again, by the name it has now", async () => undefined, "assets/moved.mp4");
  }, 120_000);

  it("is made again after FFmpeg was killed, which is said", async () => {
    const mended = join(scratch, "mended");
    await serve({ ffmpegPath: await untilMended(mended, "kill -9 $$") });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    await passes("FFmpeg was ended by another before it was done (SIGKILL), as a machine short of memory does: ask again", () => writeFile(mended, ""));
  }, 120_000);

  it("is made again after FFmpeg was told to stop, which it says itself", async () => {
    const mended = join(scratch, "mended");
    await serve({ ffmpegPath: await untilMended(mended, "echo 'Exiting normally, received signal 15.' >&2; exit 255") });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    await passes(/^FFmpeg was ended by another before it was done \(signal 15\)/, () => writeFile(mended, ""));
  }, 120_000);

  it("is made once there is room on a disk that was full, which is said however late FFmpeg's word of it was", async () => {
    const mended = join(scratch, "mended");
    // As FFmpeg says it: once, and then lines of the encoder's.
    await serve({ ffmpegPath: await untilMended(mended, `printf half > "$out"; echo 'av_interleaved_write_frame(): No space left on device' >&2; for n in 1 2 3 4 5 6 7 8; do echo "[libx264] line $n" >&2; done; exit 228`) });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    await passes("the disk is full: make room on it, and ask again", () => writeFile(mended, ""));
  }, 120_000);

  it("is made once there is room on a disk that was full, though FFmpeg said nothing of it", async () => {
    const mended = join(scratch, "mended");
    await serve({ ffmpegPath: await untilMended(mended, "echo 'Conversion failed!' >&2; exit 1"), roomAt: async () => (existsSync(mended) ? 1e9 : 4096) });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    await passes("the disk is full: make room on it, and ask again", () => writeFile(mended, ""));
  }, 120_000);

  it("is made after the doors were busy with another change", async () => {
    film("take.mp4");
    await measured("assets/take.mp4");
    doors.busy = true;
    await asked("assets/take.mp4", 202);
    await passes("Something is moved in the library now: try again", async () => { doors.busy = false; });
  }, 120_000);

  it("keeps nothing of an FFmpeg that ended well and wrote nothing", async () => {
    const mended = join(scratch, "mended");
    await serve({ ffmpegPath: await untilMended(mended, `: > "$out"; exit 0`) });
    film("take.mp4");
    const { url } = await asked("assets/take.mp4", 202);
    await proxies.idle();
    expect(existsSync(onDisk(url))).toBe(false);
    await passes("FFmpeg ended well and wrote nothing: ask again", () => writeFile(mended, ""));
  }, 120_000);

  it("puts none where its project was, once that was moved while it was made, and makes it where the project is now", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await gated(gate) });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    expect(await until(() => proxies.load.making === 1)).toBe(true);
    await rename(join(root, "acme"), join(root, "moved"));
    await writeFile(gate, "");
    await proxies.idle();
    expect(settled).toEqual([{ project: "acme", hash: expect.any(String), state: "failed", reason: expect.stringMatching(/^take\.mp4 is not there any more: it was moved or taken away/) }]);
    // Nothing is made again at the name it had.
    expect(existsSync(join(root, "acme"))).toBe(false);
    const there = `${EPISODE.replace("acme", "moved")}/media/assets/take.mp4?part=proxy`;
    expect((await get(there)).statusCode).toBe(202);
    await proxies.idle();
    expect((await get(there)).json().state).toBe("ready");
  }, 120_000);

  it("is the engine's own to write, whoever asked and whatever it is part of", async () => {
    film("take.mp4");
    const before = await measured("assets/take.mp4");
    const ask = {
      root, file: join(unit(), "assets", "take.mp4"), store: store(), hex: before.hash.slice(7), name: "take.mp4", project: "acme",
      measure: JSON.parse(await readFile(join(store(), before.hash.slice(7), "measure.json"), "utf8")),
    };
    for (const by of ["agent", "human"] as const) {
      await rm(join(store(), ask.hex, "proxy.mp4"), { force: true });
      // With no look taken, which would refuse the agent any write of its own.
      await askedThrough({ by, entry: "GET /media" }, async () => {
        expect((await proxies.ask(ask)).state, by).toMatch(/queued|making/);
        await proxies.idle();
      });
      expect((await proxies.status(ask)).state, by).toBe("ready");
      await rm(join(store(), ask.hex), { recursive: true });
      expect((await askedThrough({ by, entry: "GET /media" }, () => measures.measure(ask.file, store()))).measure.kind, by).toBe("film");
    }
  }, 120_000);

  it("keeps no measure whose place was refused, by that way or another, and measures again when asked", async () => {
    const file = film("take.mp4");
    // The folder it is made in is asked for first, then its place.
    doors.refused = 1;
    await expect(measures.measure(file, store())).rejects.toMatchObject({ code: "FILE_BUSY" });
    expect(await readdir(store())).toEqual([]);
    doors.refused = null;
    expect((await measures.measure(file, store())).measure.kind).toBe("film");
  }, 60_000);

  it("writes a measure and its drawing of the sound through nothing that stands at their names while they are made", async () => {
    const file = film("take.mp4");
    const person = join(root, "acme", "settings.yaml");
    const beside = join(outside, "file");
    for (const name of ["measure.json", "peaks.json"]) {
      for (const [how, target] of [["ln -s", person], ["ln", person], ["ln -s", beside], ["ln -s", join(outside, "not-there")]] as const) {
        const said = `${name}: ${how} ${target}`;
        await writeFile(person, "agent: {}\n");
        await writeFile(beside, "outside");
        // Put there as the still is made, in the folder it is made in.
        const planted = join(scratch, "planted");
        const planting = join(scratch, "planting-ffmpeg");
        await rm(planted, { force: true });
        await writeFile(planting, `#!/bin/sh\nfor out; do :; done\ncase "$out" in */poster.jpg) if [ ! -e '${planted}' ]; then ${how} '${target}' "\${out%/*}/${name}" && : > '${planted}'; fi;; esac\nexec ffmpeg "$@"\n`);
        await chmod(planting, 0o755);
        const own = new MediaMeasures({ root, ffmpegPath: planting });
        await expect(own.measure(file, store()), said).rejects.toMatchObject({ code: "EEXIST" });
        expect(existsSync(planted), said).toBe(true);
        expect([await readFile(person, "utf8"), await readFile(beside, "utf8"), await readdir(outside)], said).toEqual(["agent: {}\n", "outside", ["file"]]);
        expect(await readdir(store()), said).toEqual([]);
        // Nothing stands there the next time.
        expect((await own.measure(file, store())).measure, said).toMatchObject({ kind: "film", peaks: true });
        await rm(store(), { recursive: true });
      }
    }
  }, 120_000);

  it("makes nothing again of a project that went between the look at its store and the measure", async () => {
    film("take.mp4");
    for (const part of ["", "?part=sheet", "?part=proxy"]) {
      doors.once = async () => { doors.once = null; await rename(join(root, "acme"), join(root, "moved")); };
      expect((await get(`${EPISODE}/media/assets/take.mp4${part}`)).statusCode, part).toBe(404);
      expect(await readdir(root), part).toEqual(["moved"]);
      expect(await readdir(join(root, "moved")), part).not.toContain(".cache");
      await rename(join(root, "moved"), join(root, "acme"));
    }
    // Nor where the file is still read, and its project is not.
    const elsewhere = join(outside, "take.mp4");
    await copyFile(join(unit(), "assets", "take.mp4"), elsewhere);
    await rename(join(root, "acme"), join(root, "moved"));
    await expect(measures.measure(elsewhere, store())).rejects.toThrow("is not there any more");
    expect(await readdir(root)).toEqual(["moved"]);
  }, 60_000);

  it("is made in the store of a project that is kept elsewhere, by a link in the library, and so is its measure", async () => {
    film("take.mp4");
    const far = join(outside, "acme");
    await cp(join(root, "acme"), far, { recursive: true });
    await rm(join(root, "acme"), { recursive: true });
    await symlink(far, join(root, "acme"));
    const { proxy } = await measured("assets/take.mp4");
    expect((await get(`${EPISODE}/media/assets/take.mp4?part=sheet`)).statusCode).toBe(200);
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    expect((await asked("assets/take.mp4", 200)).state).toBe("ready");
    expect((await readdir(join(far, ".cache", "media", proxy.url.split("/").at(-2)!))).sort()).toEqual(["measure.json", "peaks.json", "poster.jpg", "proxy.json", "proxy.mp4", "sheet.jpg"]);
  }, 60_000);

  it("is made in no store that is a link, inside the project or out of it, and no measure is", async () => {
    film("take.mp4");
    const inside = join(root, "acme", "elsewhere");
    await mkdir(join(inside, "media"), { recursive: true });
    await mkdir(join(outside, "media"), { recursive: true });
    for (const [to, status, code] of [[inside, 409, "ENGINE_FOLDER"], [outside, 403, "FORBIDDEN"]] as const) {
      await rm(join(root, "acme", ".cache"), { recursive: true, force: true });
      await symlink(to, join(root, "acme", ".cache"));
      refused(await get(`${EPISODE}/media/assets/take.mp4?part=proxy`), status, code);
      refused(await get(`${EPISODE}/media/assets/take.mp4`), status, code);
      expect(await readdir(join(to, "media"))).toEqual([]);
    }
    await rm(join(root, "acme", ".cache"));
    await mkdir(join(root, "acme", ".cache"));
    await symlink(join(inside, "media"), join(root, "acme", ".cache", "media"));
    const linked = await get(`${EPISODE}/media/assets/take.mp4?part=proxy`);
    refused(linked, 409, "ENGINE_FOLDER");
    // What a person is to do, and what they need not.
    expect(linked.json().message).toBe("the project's .cache/media is a link, or a file, where the engine keeps its work: no measure is kept there. Take it away in the project's own folder on the disk, outside the application, whose routes do not write there; then ask again: the engine makes the folder itself");
    await rm(join(root, "acme", ".cache", "media"));
    expect((await get(`${EPISODE}/media/assets/take.mp4`)).statusCode).toBe(200);
    await rm(join(root, "acme", ".cache", "media"), { recursive: true });
    await symlink(join(inside, "media"), join(root, "acme", ".cache", "media"));
    expect(await readdir(join(inside, "media"))).toEqual([]);
    expect([proxies.started, measures.started]).toEqual([0, 1]);
  }, 60_000);

  it("puts none through a link that took the place of the measure's folder meanwhile", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await gated(gate) });
    film("take.mp4");
    const { url } = await asked("assets/take.mp4", 202);
    const dir = join(onDisk(url), "..");
    await rename(dir, join(scratch, "aside"));
    await symlink(outside, dir);
    await writeFile(gate, "");
    await proxies.idle();
    expect(await readdir(outside)).toEqual([]);
    await passes("its measure was moved or cleaned away while its proxy was made: ask again", async () => { await rm(dir); await rename(join(scratch, "aside"), dir); });
  }, 120_000);

  it.each([["still away", false], ["back in its place", true]])("is made again after the store was moved once FFmpeg had its place, and is %s when FFmpeg ends", async (_where, back) => {
    const [begun, go, tried, end, mended] = ["begun", "go", "tried", "end", "mended"].map((name) => join(scratch, name));
    const waits = (file: string) => `while [ ! -e '${file}' ]; do sleep 0.02; done`;
    const file = join(scratch, "held-ffmpeg");
    await writeFile(file, `#!/bin/sh\n[ -e '${mended}' ] && exec ffmpeg "$@"\n: > '${begun}'\n${waits(go!)}\nffmpeg "$@"${back ? "" : " 2>/dev/null"}; code=$?\n: > '${tried}'\n${waits(end!)}\nexit $code\n`);
    // Away, FFmpeg says nothing of it: the store is looked for. Back, only its words are left.
    await chmod(file, 0o755);
    await serve({ ffmpegPath: file });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    expect(await until(() => existsSync(begun!))).toBe(true);
    const [cache, aside] = [join(root, "acme", ".cache"), join(scratch, "cache")];
    await rename(cache, aside);
    await writeFile(go!, "");
    expect(await until(() => existsSync(tried!))).toBe(true);
    if (back) await rename(aside, cache);
    await writeFile(end!, "");
    await passes("its measure was moved or cleaned away while its proxy was made: ask again", async () => {
      if (!back) await rename(aside, cache);
      await writeFile(mended!, "");
    });
  }, 120_000);

  it("is made under a name nobody is told and none can work out, as a measure's folder and a sheet are", async () => {
    // Each place FFmpeg is given, as it is given it; what it says of it goes to the client's reason.
    const places = join(scratch, "places");
    const mended = join(scratch, "mended");
    const file = join(scratch, "telling-ffmpeg");
    await writeFile(file, `#!/bin/sh\nfor out; do :; done\nprintf '%s\\n' "$out" >> '${places}'\ncase "$out" in *.proxy.partial.mp4) if [ ! -e '${mended}' ]; then echo "Error opening output $out: Invalid argument" >&2; exit 1; fi;; esac\nexec ffmpeg "$@"\n`);
    await chmod(file, 0o755);
    const answers: string[] = [];
    for (let turn = 0; turn < 2; turn += 1) {
      await rm(store(), { recursive: true, force: true });
      await serve({ ffmpegPath: file });
      measures = new MediaMeasures({ root, ffmpegPath: file });
      await app.close();
      app = Fastify();
      registerMediaRoutes(app, { root, measures, proxies });
      if (turn === 0) film("take.mp4");
      for (const part of ["", "?part=sheet", "?part=proxy"]) answers.push((await get(`${EPISODE}/media/assets/take.mp4${part}`)).body);
      await proxies.idle();
      answers.push((await get(`${EPISODE}/media/assets/take.mp4`)).body, JSON.stringify(settled));
      expect(settled.at(-1)).toMatchObject({ state: "failed", reason: expect.stringContaining("Error opening output what is being made: Invalid argument") });
    }
    const given = (await readFile(places, "utf8")).trim().split("\n").map((at) => at.slice(store().length + 1));
    const random = given.map((at) => /\.\d+\.\d+\.([0-9a-f]{32})\.(?:partial\/poster\.jpg|partial\.jpg|proxy\.partial\.mp4)$/.exec(at)?.[1]);
    // Of each turn: a measure's folder, a sheet, a proxy.
    expect(random).toHaveLength(6);
    expect(random, given.join("\n")).not.toContain(undefined);
    expect(new Set(random).size).toBe(6);
    for (const word of [...random, "partial"]) expect(answers.join("\n")).not.toContain(word);
    await writeFile(mended, "");
  }, 120_000);

  it("is not tried again when FFmpeg read the file and gave it up, and its reason names no place on the machine", async () => {
    await serve({ ffmpegPath: await untilMended(join(scratch, "never"), `echo "Error writing $out" >&2; exit 183`) });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    await proxies.idle();
    const failed = await asked("assets/take.mp4", 200);
    expect(failed.reason).toMatch(/^FFmpeg could not make it: .*Error writing what is being made$/);
    expect(failed.reason).toContain("take.mp4");
    expect(JSON.stringify([failed, settled])).not.toContain(scratch);
    expect(proxies.started).toBe(1);
  }, 60_000);
});

/** What a name of something half-made may have beside the process that makes it: a random part, or none, as an earlier version left it. */
const SHAPES = [["as it is named now", `.${"0a".repeat(16)}`], ["as an earlier version named it", ""]] as const;

describe.skipIf(!hasFfmpeg)("what is kept of a proxy", () => {
  /** An FFmpeg that never ends, and where it writes its process id. */
  async function endlessFfmpeg(): Promise<{ pid: string; endless: string }> {
    const pid = join(scratch, "pid");
    const endless = join(scratch, "endless-ffmpeg");
    await writeFile(endless, `#!/bin/sh\necho $$ > '${pid}.part'; mv '${pid}.part' '${pid}'\nwhile :; do sleep 0.05; done\n`);
    await chmod(endless, 0o755);
    return { pid, endless };
  }

  it.skipIf(process.platform === "win32")("holds nothing of a measure whose gateway was killed half-way, once another starts", async () => {
    const file = film("take.mp4");
    const { pid, endless } = await endlessFfmpeg();
    await mkdir(store(), { recursive: true });
    const gateway = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./media-measure-killed.worker.ts", import.meta.url)), root, file, store(), endless], { stdio: "ignore" });
    const ended = new Promise((resolve) => gateway.on("close", resolve));
    try {
      expect(await until(() => existsSync(pid))).toBe(true);
      const half = await readdir(store());
      expect(half).toEqual([expect.stringMatching(new RegExp(`^\\.[0-9a-f]{64}\\.${gateway.pid}\\.1\\.[0-9a-f]{32}\\.partial$`))]);
      // While it runs it is a live one's.
      await new MediaProxies().sweepAll(root);
      expect(await readdir(store())).toEqual(half);
      gateway.kill("SIGKILL");
      await ended;
      expect(await readdir(store())).toEqual(half);
      await new MediaProxies().sweepAll(root);
      expect(await readdir(store())).toEqual([]);
    } finally {
      gateway.kill("SIGKILL");
      if (existsSync(pid)) try { process.kill(Number(await readFile(pid, "utf8")), "SIGKILL"); } catch { /* gone */ }
    }
  }, 120_000);

  it.each(SHAPES)("holds no sheet half-made by one that is gone, %s, and leaves a live one's, its own measure under way, and what is kept", async (_named, random) => {
    const hex = "ab".repeat(32);
    const [dead, live] = [spawnSync("true").pid!, process.ppid].map((pid) => `.sheet.jpg.${pid}.2${random}.partial.jpg`);
    await mkdir(join(store(), hex), { recursive: true });
    for (const name of [dead!, live!, "poster.jpg"]) await writeFile(join(store(), hex, name), "x");
    await writeFile(join(outside, dead!), "x");
    await symlink(outside, join(store(), "cd".repeat(32)));
    const gate = join(scratch, "go");
    const own = new MediaMeasures({ root, ffmpegPath: await gated(gate) });
    const measuring = own.measure(film("take.mp4"), store());
    const halves = async () => (await readdir(store())).filter((name) => name.endsWith(".partial"));
    expect(await until(async () => (await halves()).length === 1)).toBe(true);
    await proxies.sweepAll(root);
    expect((await readdir(join(store(), hex))).sort()).toEqual([live!, "poster.jpg"].sort());
    expect(await readdir(outside)).toEqual([dead]);
    expect(await halves()).toHaveLength(1);
    await writeFile(gate, "");
    expect((await measuring).measure).toMatchObject({ kind: "film", poster: true });
    expect(await halves()).toEqual([]);
  }, 120_000);

  it("is ready only while the file at its name is the one that was made; another is made in its place", async () => {
    film("take.mp4");
    const { url } = await asked("assets/take.mp4", 202);
    await proxies.idle();
    const file = onDisk(url);
    const made = await readFile(file);
    const state = async () => (await measured("assets/take.mp4")).proxy.state;
    expect(await state()).toBe("ready");
    // As long, or not, and to a gateway that knew it as to one that did not.
    for (const other of [Buffer.from("not a film"), Buffer.alloc(made.length, 7)]) {
      await writeFile(file, other);
      expect(await state()).toBe("absent");
      await serve();
      expect(await state()).toBe("absent");
      await asked("assets/take.mp4", 202);
      await proxies.idle();
      expect(await state()).toBe("ready");
      expect(streams(file)[0]).toMatchObject({ codec_name: "h264" });
    }
    // The same bytes in another file, as in a library copied to another disk, are it.
    await copyFile(file, `${file}.copy`);
    await rename(`${file}.copy`, file);
    await serve();
    expect(await state()).toBe("ready");
    // With nothing that says what was made, it is not known to be it.
    await rm(join(file, "..", "proxy.json"));
    await serve();
    expect(await state()).toBe("absent");
  }, 120_000);

  it.skipIf(process.platform === "win32")("has no FFmpeg left at work once the gateway that made it was killed", async () => {
    const file = film("take.mp4");
    const { pid, endless } = await endlessFfmpeg();
    await mkdir(join(store(), "ab".repeat(32)), { recursive: true });
    const gateway = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./media-proxy-killed.worker.ts", import.meta.url)), root, file, store(), endless], { stdio: "ignore" });
    const ended = new Promise((resolve) => gateway.on("close", resolve));
    expect(await until(() => existsSync(pid))).toBe(true);
    const maker = Number(await readFile(pid, "utf8"));
    const runs = () => { try { process.kill(maker, 0); return true; } catch { return false; } };
    expect(runs()).toBe(true);
    gateway.kill("SIGKILL");
    await ended;
    try {
      expect(await until(() => !runs())).toBe(true);
    } finally {
      if (runs()) process.kill(maker, "SIGKILL");
    }
  }, 120_000);

  it.each(SHAPES)("holds nothing half-made that a gateway which is gone left, %s, and leaves what a live one is making", async (_named, random) => {
    const hex = "ab".repeat(32);
    const [dead, live, mine] = [spawnSync("true").pid!, process.ppid, process.pid].map((pid) => `.${hex}.${pid}.3${random}.proxy.partial.mp4`);
    const other = join(root, "other", ".cache", "media");
    for (const at of [store(), other]) {
      await mkdir(at, { recursive: true });
      for (const name of [dead!, live!, mine!, `.${hex}.partial`]) await writeFile(join(at, name), "half a film");
    }
    // A store that leads out of its project is not this library's to clean.
    await mkdir(join(root, "third", ".cache"), { recursive: true });
    await writeFile(join(outside, dead!), "half a film");
    await symlink(outside, join(root, "third", ".cache", "media"));
    await proxies.sweepAll(root);
    for (const at of [store(), other]) expect((await readdir(at)).sort()).toEqual([live!, `.${hex}.partial`].sort());
    expect(await readdir(outside)).toEqual([dead]);
  });

  it("takes no making of its own for one left, whenever it sweeps", async () => {
    const gate = join(scratch, "go");
    await serve({ ffmpegPath: await untilMended(gate, `printf half > "$out"; while [ ! -e '${gate}' ]; do sleep 0.02; done`) });
    film("take.mp4");
    await asked("assets/take.mp4", 202);
    expect(await until(async () => (await partials()).length === 1)).toBe(true);
    // As a sweep that began before it was there, and lists the folder now.
    (proxies as unknown as { swept: Set<string> }).swept.clear();
    await proxies.sweepAll(root);
    expect(await partials()).toHaveLength(1);
    await writeFile(gate, "");
    await proxies.idle();
    expect((await asked("assets/take.mp4", 200)).state).toBe("ready");
  }, 120_000);
});
