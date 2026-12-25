// A file of a level, measured to be drawn small (#220): the real routes over a
// scratch library, with media FFmpeg makes here. The measure is made at the
// first ask and kept by the file's hash under the project's .cache/media/; a
// second ask measures nothing, a changed file is measured again. The file is
// found and refused as the file route finds and refuses it; what cannot be
// measured is answered in the one shape; a measure that is ended, by its
// time-out or by its client going away, leaves no FFmpeg and nothing kept.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerMediaRoutes } from "../src/routes/media.js";
import { MediaMeasures, type MediaMeasuresOptions } from "../src/workspace/media-measures.js";
import { MediaProxies } from "../src/workspace/media-proxies.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

const EPISODE = "/api/channels/acme/series/s1/episodes/ep-01";
let root: string;
let outside: string;
let app: FastifyInstance;
let measures: MediaMeasures;
const unit = () => join(root, "acme", "series", "s1", "episodes", "ep-01");
const store = () => join(root, "acme", ".cache", "media");

async function serve(options: MediaMeasuresOptions = {}): Promise<void> {
  await app?.close();
  app = Fastify();
  measures = new MediaMeasures({ root, ...options });
  registerEditorRoutes(app, { root });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  for (const [level, prefix] of [["channel", "/api/channels/:channel"], ["series", "/api/channels/:channel/series/:series"], ["episode", EPISODE.replace("acme", ":channel").replace("s1", ":series").replace("ep-01", ":episode")]] as const) {
    registerWorkspaceFileRoutes(app, { root, level, prefix });
  }
  registerMediaRoutes(app, { root, measures, proxies: new MediaProxies() });
  await app.ready();
}

const get = (url: string) => app.inject({ method: "GET", url });

/** The measure of `file`, held to its schema. */
async function measured(file: string, at = EPISODE) {
  const res = await get(`${at}/media/${file}`);
  expect(res.statusCode, res.body).toBe(200);
  expect(validateLevelFiles("MediaMeasure", res.json())).toEqual([]);
  return res.json();
}

/** A refusal, held to the one shape. */
function refused(res: { statusCode: number; body: string; json: () => any }, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(validateGatewayError(res.json())).toEqual([]);
  expect(res.json().error).toBe(code);
  expect(res.body).not.toContain(root);
  return res.json();
}

/** The processes whose command line holds `marker`. */
const running = (marker: string): string[] =>
  spawnSync("pgrep", ["-af", marker], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.trim() !== "" && !line.includes("pgrep"));

async function until(what: () => boolean, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (what()) return true;
  return what();
}

/** An FFprobe that would sleep a minute: what only an ended measure stops. Its sleep is named by `marker`. */
async function slowProbe(marker: string): Promise<string> {
  const file = join(root, "..", `slow-ffprobe-${marker}`);
  await writeFile(file, `#!/bin/sh\nexec sleep ${marker}\n`);
  await chmod(file, 0o755);
  return file;
}

/** An FFprobe that would sleep a minute and is deaf to SIGTERM: an ended measure of it settles only at the SIGKILL that follows, 3 s later. */
async function deafProbe(marker: string): Promise<string> {
  const file = join(root, "..", `deaf-ffprobe-${marker}`);
  await writeFile(file, `#!/bin/sh\ntrap '' TERM\nexec sleep ${marker}\n`);
  await chmod(file, 0o755);
  return file;
}

/** What is kept under the project, and any half-made measure. */
const kept = async (): Promise<string[]> => (existsSync(store()) ? (await readdir(store())).sort() : []);

beforeEach(async () => {
  const scratch = await mkdtemp(join(tmpdir(), "gw-media-measure-"));
  root = join(scratch, "library");
  outside = join(scratch, "outside");
  await mkdir(join(unit(), "assets"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await serve();
});

afterEach(async () => {
  await app?.close();
  measures?.stop();
  await rm(join(root, ".."), { recursive: true, force: true });
});

describe.skipIf(!hasFfmpeg)("a file of a level, measured to be drawn small", () => {
  it("gives a sound's length and peaks, a film's length, size and poster, measures nothing twice, and measures a changed file again (#220)", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", join(unit(), "assets", "take.wav"));
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(unit(), "assets", "sky.mp4"));

    const sound = await measured("assets/take.wav");
    expect(sound).toMatchObject({ kind: "sound", hasSound: true, width: null, posterUrl: null, sheetUrl: null });
    expect(sound.durationSeconds).toBeCloseTo(2, 1);
    expect(sound.peaksUrl).toBe(`${EPISODE}/media/assets/take.wav?part=peaks`);
    const peaks = await get(sound.peaksUrl);
    expect(peaks.statusCode).toBe(200);
    expect(validateLevelFiles("MediaPeaks", peaks.json())).toEqual([]);
    expect(peaks.json().window).toBe(0.01);
    expect(peaks.json().peaks).toHaveLength(200);
    expect(Math.max(...peaks.json().peaks.map(([, hi]: number[]) => hi))).toBeGreaterThan(0.05);

    const film = await measured("assets/sky.mp4");
    expect(film).toMatchObject({ kind: "film", width: 320, height: 180, fps: 24, hasSound: true });
    expect(film.durationSeconds).toBeCloseTo(2, 1);
    expect(film.bytes).toBeGreaterThan(1000);
    const poster = await get(film.posterUrl);
    expect(poster.statusCode).toBe(200);
    expect(poster.headers["content-type"]).toBe("image/jpeg");
    expect(poster.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const sheet = await get(film.sheetUrl);
    expect(sheet.statusCode).toBe(200);
    expect(sheet.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(measures.started).toBe(3); // the sound, the film, the film's sheet

    // Asked again: read from what is kept.
    expect(await measured("assets/take.wav")).toEqual(sound);
    expect(await measured("assets/sky.mp4")).toEqual(film);
    expect((await get(film.sheetUrl)).statusCode).toBe(200);
    expect(measures.started).toBe(3);
    // A gateway started again reads what the last one kept.
    await serve();
    expect(await measured("assets/sky.mp4")).toEqual(film);
    expect(measures.started).toBe(0);

    // Kept under the project by the hash, never beside the file, and never in a listing.
    expect((await readdir(join(unit(), "assets"))).sort()).toEqual(["sky.mp4", "take.wav"]);
    expect(await kept()).toEqual([film.hash.slice(7), sound.hash.slice(7)].sort());
    const listing = await get("/api/channels/acme/files?recursive=true");
    expect(listing.body).not.toContain(".cache");

    // The file changes: it is another file, measured again.
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3", join(unit(), "assets", "take.wav"));
    const longer = await measured("assets/take.wav");
    expect(longer.hash).not.toBe(sound.hash);
    expect(longer.durationSeconds).toBeCloseTo(3, 1);
    expect(measures.started).toBe(1);
  });

  it("measures again what was kept but cleaned by hand: a poster, peaks or a sheet that is gone or empty", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(unit(), "assets", "sky.mp4"));
    const film = await measured("assets/sky.mp4");
    const dir = join(store(), film.hash.slice(7));
    expect((await get(film.sheetUrl)).statusCode).toBe(200);
    expect(measures.started).toBe(2);

    await rm(join(dir, "poster.jpg"));
    const poster = await get(film.posterUrl);
    expect(poster.statusCode, poster.body).toBe(200);
    expect(poster.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(measures.started).toBe(3);

    await writeFile(join(dir, "peaks.json"), "");
    expect(await measured("assets/sky.mp4")).toMatchObject({ peaksUrl: film.peaksUrl, posterUrl: film.posterUrl });
    expect((await get(film.peaksUrl)).json().peaks.length).toBeGreaterThan(0);
    expect(measures.started).toBe(4);

    await writeFile(join(dir, "sheet.jpg"), "");
    const sheet = await get(film.sheetUrl);
    expect(sheet.statusCode).toBe(200);
    expect(sheet.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(measures.started).toBe(5);
  });

  it("lists no poster FFmpeg did not make, and refuses it as not there", async () => {
    // An FFmpeg that says it made a still and made none.
    const liar = join(root, "..", "ffmpeg-makes-nothing");
    await writeFile(liar, "#!/bin/sh\nexit 0\n");
    await chmod(liar, 0o755);
    await serve({ ffmpegPath: liar });
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    const plate = await measured("assets/plate.png");
    expect(plate).toMatchObject({ kind: "picture", posterUrl: null });
    expect(await readdir(join(store(), plate.hash.slice(7)))).toEqual(["measure.json"]);
    const none = refused(await get(`${EPISODE}/media/assets/plate.png?part=poster`), 404, "NOT_FOUND");
    expect(none.details).toEqual({ path: "assets/plate.png", part: "poster" });
  });

  it("answers a part gone between its measure and its read as not there, in the one shape, and does not hang", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    await measured("assets/plate.png");
    // Cleaned by hand just after the measure was read.
    const read = measures.measure.bind(measures);
    measures.measure = async (...args) => {
      const done = await read(...args);
      await rm(join(done.dir, "poster.jpg"), { force: true });
      return done;
    };
    const gone = refused(await get(`${EPISODE}/media/assets/plate.png?part=poster`), 404, "NOT_FOUND");
    expect(gone.details).toEqual({ path: "assets/plate.png", part: "poster" });
    expect(gone.message).not.toMatch(/ENOENT|\.cache/);
  });

  it("follows no link planted in the cache: a hash folder or a part that is a link is measured again, and nothing outside is read or written", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180", "-frames:v", "1", join(unit(), "assets", "other.png"));
    const hexOf = (name: string) => createHash("sha256").update(readFileSync(join(unit(), "assets", name))).digest("hex");
    const planted = Buffer.from([0xff, 0xd8, 0x70, 0x6c, 0x61, 0x6e, 0x74, 0x65, 0x64]);
    const lie = (hex: string) => JSON.stringify({ hash: `sha256:${hex}`, kind: "picture", bytes: 1, durationSeconds: null, width: 1, height: 1, fps: null, hasSound: false, poster: true, peaks: false, measuredAt: "2026-01-01T00:00:00.000Z" });
    await mkdir(store(), { recursive: true });
    // The hash folder is a link to a folder outside.
    await writeFile(join(outside, "measure.json"), lie(hexOf("plate.png")));
    await writeFile(join(outside, "poster.jpg"), planted);
    await symlink(outside, join(store(), hexOf("plate.png")));
    // A part is a link to a file outside.
    await mkdir(join(store(), hexOf("other.png")));
    await writeFile(join(store(), hexOf("other.png"), "measure.json"), lie(hexOf("other.png")));
    await symlink(join(outside, "poster.jpg"), join(store(), hexOf("other.png"), "poster.jpg"));

    for (const name of ["plate.png", "other.png"]) {
      const res = await get(`${EPISODE}/media/assets/${name}?part=poster`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.rawPayload.equals(planted), name).toBe(false);
      const dir = join(store(), hexOf(name));
      expect(lstatSync(dir).isDirectory()).toBe(true);
      expect(lstatSync(join(dir, "poster.jpg")).isFile()).toBe(true);
    }
    expect(measures.started).toBe(2);
    expect((await readdir(outside)).sort()).toEqual(["measure.json", "poster.jpg"]);
    expect(readFileSync(join(outside, "poster.jpg")).equals(planted)).toBe(true);
  });

  it("tags an answer and each part by the file's hash, answers 304 to a tag it gave, and starts no measure for it while the kept one stands", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(unit(), "assets", "sky.mp4"));
    await writeFile(join(unit(), "assets", "notes.txt"), "a text\n");
    const first = await get(`${EPISODE}/media/assets/sky.mp4`);
    const hex = first.json().hash.slice(7);
    expect(first.headers.etag).toBe(`W/"${hex}"`);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const ask = (url: string, tag: string) => app.inject({ method: "GET", url, headers: { "if-none-match": tag } });

    const same = await ask(`${EPISODE}/media/assets/sky.mp4`, `W/"${hex}"`);
    expect(same.statusCode).toBe(304);
    expect(same.body).toBe("");
    expect(same.headers.etag).toBe(`W/"${hex}"`);
    expect(same.headers["cache-control"]).toBe("private, no-cache");
    for (const part of ["poster", "peaks", "sheet"]) {
      const res = await get(`${EPISODE}/media/assets/sky.mp4?part=${part}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe(`W/"${hex}-${part}"`);
      expect(res.headers["cache-control"]).toBe("private, no-cache");
      expect((await ask(`${EPISODE}/media/assets/sky.mp4?part=${part}`, `"other", W/"${hex}-${part}"`)).statusCode).toBe(304);
      // Another part's tag is not this part's.
      expect((await ask(`${EPISODE}/media/assets/sky.mp4?part=${part}`, `W/"${hex}"`)).statusCode).toBe(200);
    }
    expect(measures.started).toBe(2); // the film, its sheet
    // The kept measure gone: a tag the client holds starts the measure again before it is answered.
    await rm(join(store(), hex), { recursive: true });
    expect((await ask(`${EPISODE}/media/assets/sky.mp4`, `W/"${hex}"`)).statusCode).toBe(304);
    expect(measures.started).toBe(3);
    expect(await kept()).toEqual([hex]);
    // A text is tagged too, and nothing of it is kept.
    const text = await get(`${EPISODE}/media/assets/notes.txt`);
    expect((await ask(`${EPISODE}/media/assets/notes.txt`, text.headers.etag as string)).statusCode).toBe(304);
    expect(measures.started).toBe(3);
  });

  it("follows no measure.json planted as a link: the file's own measure is made and kept, and the outside file is untouched", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    const hex = createHash("sha256").update(readFileSync(join(unit(), "assets", "take.wav"))).digest("hex");
    const lie = JSON.stringify({ hash: `sha256:${hex}`, kind: "sound", bytes: 1, durationSeconds: 777, width: null, height: null, fps: null, hasSound: true, poster: false, peaks: false, measuredAt: "2026-01-01T00:00:00.000Z" });
    await writeFile(join(outside, "measure.json"), lie);
    await mkdir(join(store(), hex), { recursive: true });
    await symlink(join(outside, "measure.json"), join(store(), hex, "measure.json"));

    const take = await measured("assets/take.wav");
    expect(take.durationSeconds).toBeCloseTo(1, 1);
    expect(measures.started).toBe(1);
    expect(readFileSync(join(outside, "measure.json"), "utf-8")).toBe(lie);
    expect(lstatSync(join(store(), hex, "measure.json")).isFile()).toBe(true);
    expect(await measured("assets/take.wav")).toEqual(take);
    expect(measures.started).toBe(1);
  });

  it("measures a file at the level it is asked of, and a film's unit as an episode", async () => {
    await mkdir(join(root, "acme", "series", "s1", "music"), { recursive: true });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=1", join(root, "acme", "series", "s1", "music", "bed.wav"));
    const bed = await measured("music/bed.wav", "/api/channels/acme/series/s1");
    expect(bed.peaksUrl).toBe("/api/channels/acme/series/s1/media/music/bed.wav?part=peaks");
    expect((await measured("series/s1/music/bed.wav", "/api/channels/acme")).hash).toBe(bed.hash);
    expect(measures.started).toBe(1);
  });

  it("gives a still picture's size and a poster, and no length or peaks", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    const plate = await measured("assets/plate.png");
    expect(plate).toMatchObject({ kind: "picture", width: 640, height: 360, durationSeconds: null, fps: null, hasSound: false, peaksUrl: null, sheetUrl: null });
    const poster = await get(plate.posterUrl);
    expect(poster.statusCode).toBe(200);
    refused(await get(`${EPISODE}/media/assets/plate.png?part=peaks`), 404, "NOT_FOUND");
  });

  it("answers `other` for a text without FFmpeg and keeps nothing of it, and for a file FFmpeg cannot read, and keeps that", async () => {
    await writeFile(join(unit(), "assets", "notes.txt"), "a text, which FFmpeg would read as a terminal's screen\n");
    await writeFile(join(unit(), "assets", "broken.mp4"), Buffer.alloc(4096, 7));
    expect(await measured("assets/notes.txt")).toMatchObject({ kind: "other", reason: "not a media file", posterUrl: null, peaksUrl: null });
    expect(await kept()).toEqual([]);
    const broken = await measured("assets/broken.mp4");
    expect(broken).toMatchObject({ kind: "other", durationSeconds: null });
    expect(broken.reason).not.toContain(root);
    expect(measures.started).toBe(1);
    await measured("assets/broken.mp4");
    expect(measures.started).toBe(1);
  });

  it("keeps by a file's bytes only: a copy named as a text does not make the same bytes `other`", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    await writeFile(join(unit(), "assets", "take.txt"), readFileSync(join(unit(), "assets", "take.wav")));
    const asText = await measured("assets/take.txt");
    expect(asText).toMatchObject({ kind: "other", reason: "not a media file" });
    const asSound = await measured("assets/take.wav");
    expect(asSound).toMatchObject({ kind: "sound", hash: asText.hash });
    expect(asSound.peaksUrl).not.toBeNull();
    expect(await measured("assets/take.txt")).toMatchObject({ kind: "other", reason: "not a media file" });
    expect(await measured("assets/take.wav")).toEqual(asSound);
  });

  it("draws a long sound with no more peaks than it is allowed, over a wider window", async () => {
    await serve({ peaksAtMost: 50 });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", join(unit(), "assets", "take.wav"));
    const peaks = (await get(`${EPISODE}/media/assets/take.wav?part=peaks`)).json();
    expect(peaks.window).toBe(0.04);
    expect(peaks.peaks).toHaveLength(50);
  });

  it("refuses what is not there, a folder, and a path out of the level as the file route does, and measures nothing", async () => {
    const missing = refused(await get(`${EPISODE}/media/assets/nowhere.wav`), 404, "NOT_FOUND");
    expect(missing.details).toEqual({ path: "assets/nowhere.wav" });
    refused(await get(`${EPISODE}/media/assets`), 400, "BAD_REQUEST");
    // Out by its text: refused as `file/*` refuses it.
    const byText = refused(await get(`${EPISODE}/media/..%2F..%2F..%2F..%2Fsecret.wav`), 403, "FORBIDDEN");
    const fileRoute = refused(await get(`${EPISODE}/file/..%2F..%2F..%2F..%2Fsecret.wav`), 403, "FORBIDDEN");
    expect(byText.message).toBe(fileRoute.message);
    // Out through a link: the link's target is out of the library.
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(outside, "secret.wav"));
    await symlink(join(outside, "secret.wav"), join(unit(), "assets", "secret.wav"));
    const byLink = refused(await get(`${EPISODE}/media/assets/secret.wav`), 403, "FORBIDDEN");
    expect(byLink.details).toEqual({ path: "assets/secret.wav" });
    expect(measures.started).toBe(0);
    expect(await kept()).toEqual([]);
  });

  it("answers a path through a dot name, as asked or where a link leads, as not there, and measures nothing", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", ".hidden.wav"));
    await mkdir(join(root, "acme", ".git"), { recursive: true });
    await writeFile(join(root, "acme", ".git", "config"), "[core]\n");
    await symlink(".hidden.wav", join(unit(), "assets", "shown.wav"));
    // A measure kept already: its cache is no file of the level either.
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x36", "-frames:v", "1", join(unit(), "assets", "plate.png"));
    const plate = await measured("assets/plate.png");
    expect(measures.started).toBe(1);
    for (const [at, file] of [
      ["/api/channels/acme", ".git/config"],
      [EPISODE, "assets/.hidden.wav"],
      [EPISODE, "assets/shown.wav"],
      ["/api/channels/acme", `.cache/media/${plate.hash.slice(7)}/poster.jpg`],
      ["/api/channels/acme", `.cache/media/${plate.hash.slice(7)}/measure.json`],
    ] as const) {
      const hidden = refused(await get(`${at}/media/${file}`), 404, "NOT_FOUND");
      expect(hidden.details, file).toEqual({ path: file });
    }
    expect(measures.started).toBe(1);
    expect(measures.hashed).toBe(1);
  });

  it("keeps no measure through a .cache that leads out of the project", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    await symlink(outside, join(root, "acme", ".cache"));
    refused(await get(`${EPISODE}/media/assets/take.wav`), 403, "FORBIDDEN");
    expect(await readdir(outside)).toEqual([]);
  });

  it("starts one measure for two asks at once, and both have it", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", join(unit(), "assets", "take.wav"));
    const [a, b] = await Promise.all([get(`${EPISODE}/media/assets/take.wav`), get(`${EPISODE}/media/assets/take.wav`)]);
    expect(a.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(measures.started).toBe(1);
  });

  it("says, in the one shape, that FFmpeg is not on the machine", async () => {
    await serve({ ffprobePath: join(root, "no-ffprobe-here") });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    const missing = refused(await get(`${EPISODE}/media/assets/take.wav`), 503, "FFMPEG_UNAVAILABLE");
    // Said as it is: the gateway looks for them on its PATH, and reads no FFMPEG_PATH for them.
    expect(missing.message).toMatch(/PATH/);
    expect(missing.message).not.toMatch(/FFMPEG_PATH|FFPROBE_PATH/);
    expect(await kept()).toEqual([]);
  });

  it("ends a measure past its time-out: no FFmpeg is left, nothing is kept, and it may be asked again", async () => {
    const marker = `61.${process.pid}1`;
    await serve({ ffprobePath: await slowProbe(marker), timeoutMs: 300 });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    const late = refused(await get(`${EPISODE}/media/assets/take.wav`), 503, "MEASURE_TIMEOUT");
    expect(late.retryable).toBe(true);
    expect(await until(() => running(`sleep ${marker}`).length === 0)).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it("ends the measure of a client that went away, when no one else waits for it", async () => {
    const marker = `62.${process.pid}2`;
    await serve({ ffprobePath: await slowProbe(marker) });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const request = http.get({ host: "127.0.0.1", port, path: `${EPISODE}/media/assets/take.wav` });
    request.on("error", () => undefined);
    expect(await until(() => running(`sleep ${marker}`).length > 0)).toBe(true);
    request.destroy();
    expect(await until(() => running(`sleep ${marker}`).length === 0)).toBe(true);
    expect(await until(() => measures.load.running === 0)).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it("runs no more measures at once than its ceiling, and one that waits starts nothing until its turn", async () => {
    const marker = `63.${process.pid}3`;
    await serve({ ffprobePath: await slowProbe(marker), atOnce: 1 });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "a.wav"));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=1", join(unit(), "assets", "b.wav"));
    await mkdir(store(), { recursive: true });
    const stop = new AbortController();
    const asks = ["a.wav", "b.wav"].map((name) => measures.measure(join(unit(), "assets", name), store(), { signal: stop.signal }).catch((e: unknown) => e));
    // One runs and one waits while the files are read for their hashes too: the measure is there once its FFprobe is.
    expect(await until(() => running(`sleep ${marker}`).length > 0 && measures.load.waiting === 1)).toBe(true);
    expect(measures.load).toEqual({ running: 1, waiting: 1 });
    expect(running(`sleep ${marker}`)).toHaveLength(1);
    stop.abort();
    const ended = await Promise.all(asks);
    expect(ended.map((e) => (e as { code?: string }).code)).toEqual(["gone", "gone"]);
    expect(await until(() => running(`sleep ${marker}`).length === 0)).toBe(true);
    expect(await until(() => measures.load.running === 0 && measures.load.waiting === 0)).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it("reads one hash of a file at a time, waits its turn under the ceiling, and ends it when its asker goes or the gateway stops", async () => {
    const marker = `64.${process.pid}4`;
    await serve({ ffprobePath: await slowProbe(marker), atOnce: 1 });
    // Changed just now: its hash is not remembered, but two asks at once read it once.
    await writeFile(join(unit(), "assets", "fresh.txt"), "fresh\n");
    const fresh = join(unit(), "assets", "fresh.txt");
    const [a, b] = await Promise.all([measures.hashOf(fresh), measures.hashOf(fresh)]);
    expect(a).toBe(b);
    expect(measures.hashed).toBe(1);
    await measures.hashOf(fresh);
    expect(measures.hashed).toBe(2);

    // A sparse file of 4 GB: its hash would take seconds, and takes no disk.
    const big = join(unit(), "assets", "big.bin");
    await writeFile(big, "");
    await truncate(big, 4 * 1024 ** 3);
    const leaving = new AbortController();
    const asked = measures.hashOf(big, leaving.signal).catch((e: unknown) => e);
    expect(await until(() => measures.load.running === 1)).toBe(true);
    leaving.abort();
    expect(((await asked) as { code?: string }).code).toBe("gone");
    expect(await until(() => measures.load.running === 0, 1000)).toBe(true);

    // A measure holds the only turn: a hash waits for it, reading nothing.
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    await mkdir(store(), { recursive: true });
    const measuring = measures.measure(join(unit(), "assets", "take.wav"), store()).catch((e: unknown) => e);
    expect(await until(() => running(`sleep ${marker}`).length === 1)).toBe(true);
    const waiting = measures.hashOf(big).catch((e: unknown) => e);
    expect(await until(() => measures.load.waiting === 1)).toBe(true);
    expect(measures.hashed).toBe(4); // fresh twice, big, take.wav: big's second read has not started
    measures.stop();
    expect(((await waiting) as { code?: string }).code).toBe("stopping");
    expect(((await measuring) as { code?: string }).code).toBe("stopping");
    expect(measures.hashed).toBe(4);
    expect(await until(() => measures.load.running === 0 && measures.load.waiting === 0)).toBe(true);
  });

  it("ends the hash of a client that went away while it was read, and measures nothing", async () => {
    const marker = `65.${process.pid}5`;
    await serve({ ffprobePath: await slowProbe(marker) });
    const big = join(unit(), "assets", "big.wav");
    await writeFile(big, "");
    await truncate(big, 4 * 1024 ** 3);
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const request = http.get({ host: "127.0.0.1", port, path: `${EPISODE}/media/assets/big.wav` });
    request.on("error", () => undefined);
    expect(await until(() => measures.load.running === 1)).toBe(true);
    request.destroy();
    // Read whole, its hash would take seconds more.
    expect(await until(() => measures.load.running === 0, 1000)).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(running(`sleep ${marker}`)).toEqual([]);
    expect(measures.started).toBe(0);
    expect(await kept()).toEqual([]);
  });

  it("starts a fresh measure for a client that asks just after the last one left, never handing it the other's cancellation", async () => {
    const marker = `66.${process.pid}6`;
    await serve({ ffprobePath: await deafProbe(marker) });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    await mkdir(store(), { recursive: true });
    const take = join(unit(), "assets", "take.wav");
    const first = new AbortController();
    const left = measures.measure(take, store(), { signal: first.signal }).catch((e: unknown) => e);
    expect(await until(() => running(`sleep ${marker}`).length === 1)).toBe(true);
    first.abort();
    await left;
    // The first measure's FFprobe has not ended yet: it waits for its SIGKILL.
    const second = new AbortController();
    const asked = measures.measure(take, store(), { signal: second.signal }).catch((e: unknown) => e);
    expect(await until(() => measures.started === 2, 2000)).toBe(true);
    // Both run, by the measures' own count: the second's FFprobe is a process a while after it is started.
    expect(measures.load.running).toBe(2);
    second.abort();
    await asked;
    // An asker that left is told so at once. The measures have ended when none runs: what each made is removed by then, some time after its FFprobe is gone.
    expect(await until(() => measures.load.running === 0, 10_000)).toBe(true);
    expect(running(`sleep ${marker}`)).toEqual([]);
    expect(await kept()).toEqual([]);
  });

  it("answers a measure the gateway's stop ended as the gateway stopping, in the one shape", async () => {
    const marker = `67.${process.pid}7`;
    await serve({ ffprobePath: await slowProbe(marker) });
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", join(unit(), "assets", "take.wav"));
    const asked = get(`${EPISODE}/media/assets/take.wav`);
    expect(await until(() => running(`sleep ${marker}`).length === 1)).toBe(true);
    measures.stop();
    const stopping = refused(await asked, 503, "GATEWAY_NOT_READY");
    expect(stopping.retryable).toBe(true);
    expect(await until(() => running(`sleep ${marker}`).length === 0)).toBe(true);
  });
});
