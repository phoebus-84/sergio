// ---------------------------------------------------------------------------
// A series episode in the web studio (avg-goz)
// ---------------------------------------------------------------------------
// The layout sheet and its review, and the narration takes, over HTTP — on a
// bare Fastify with a hook standing in for the auth middleware (a test header
// decides the principal), as take-routes.test.ts does. The sheet is laid out
// as makeLayoutSheet leaves it: sheet.json naming the grid and the stills by
// hash, and the timeline it pictured.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSheetReview, verifySheetReview } from "@studio/contracts/src/sheet-reviews.mjs";
import { registerSeriesEpisodeRoutes } from "../src/routes/series-episode.js";

const KEY = "operator-key-for-series-episode-routes";
const REF = { channel: "dentro-i-versi", series: "long", episode: "il-lampo" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const sha = (bytes: string | Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function library() {
  const root = mkdtempSync(join(tmpdir(), "gw-series-episode-"));
  roots.push(root);
  const dirOf = (ref: typeof REF) => join(root, ref.channel, "series", ref.series, "episodes", ref.episode);
  const write = (ref: typeof REF, path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(dirOf(ref), path)), { recursive: true });
    writeFileSync(join(dirOf(ref), path), content);
  };
  return { root, dir: dirOf(REF), dirOf, write };
}

async function appOn(root: string) {
  const app = Fastify();
  app.addHook("preHandler", async (req) => {
    (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerSeriesEpisodeRoutes(app, { libraryRoot: root, operatorKey: KEY });
  await app.ready();
  return app;
}

/** A spec, a timeline, and a sheet of it: the grid and two stills. */
function laySheet(lib: ReturnType<typeof library>, grid = "grid pixels") {
  lib.write(REF, "episode-spec.json", "{}");
  lib.write(REF, "artifacts/edit-timeline.json", "timeline");
  lib.write(REF, "artifacts/layout-sheet/sheet.jpg", grid);
  lib.write(REF, "artifacts/layout-sheet/frames/000.jpg", "still 0");
  lib.write(REF, "artifacts/layout-sheet/frames/001.jpg", "still 1");
  lib.write(REF, "artifacts/layout-sheet/sheet.json", JSON.stringify({
    createdAt: "2026-10-08T18:24:18.796Z",
    inputsHash: sha("inputs"),
    scale: 0.25,
    timeline: { path: "artifacts/edit-timeline.json", hash: sha("timeline") },
    rules: { source: "dentro-i-versi-long@1.2.0" },
    sheet: { path: "sheet.jpg", hash: sha(grid), columns: 2, rows: 1 },
    frames: [
      { index: 0, frame: 0, seconds: 0, label: "first", path: "frames/000.jpg", hash: sha("still 0") },
      { index: 1, frame: 36, seconds: 1.2, label: "block-portale · start+1.2s", path: "frames/001.jpg", hash: sha("still 1") },
    ],
  }));
  return sha(grid);
}

describe("GET layout-sheet", () => {
  it("says a non-spec episode is not spec-driven, and a spec-driven one has no sheet yet", async () => {
    const lib = library();
    lib.write(REF, "artifacts/episode.json", "{}");
    const app = await appOn(lib.root);
    expect((await app.inject({ url: `${BASE}/layout-sheet` })).json()).toMatchObject({ specDriven: false, sheet: null });
    lib.write(REF, "episode-spec.json", "{}");
    expect((await app.inject({ url: `${BASE}/layout-sheet` })).json()).toMatchObject({ specDriven: true, sheet: null, review: { state: "no-sheet" } });
  });

  it("lists the sheet's stills with their times and labels, unreviewed, and says when the timeline moved", async () => {
    const lib = library();
    const hash = laySheet(lib);
    const app = await appOn(lib.root);
    const body = (await app.inject({ url: `${BASE}/layout-sheet` })).json();
    expect(body.sheet.grid).toEqual({ path: "artifacts/layout-sheet/sheet.jpg", hash });
    expect(body.sheet.frames).toEqual([
      { index: 0, frame: 0, seconds: 0, label: "first", path: "artifacts/layout-sheet/frames/000.jpg" },
      { index: 1, frame: 36, seconds: 1.2, label: "block-portale · start+1.2s", path: "artifacts/layout-sheet/frames/001.jpg" },
    ]);
    expect(body.timelineChanged).toBe(false);
    expect(body.review.state).toBe("unreviewed");
    lib.write(REF, "artifacts/edit-timeline.json", "another timeline");
    expect((await app.inject({ url: `${BASE}/layout-sheet` })).json().timelineChanged).toBe(true);
  });
});

describe("GET layout-sheet: what sheet.json may say", () => {
  it("does not call the timeline changed when the render would rebuild it, or there is none yet", async () => {
    const lib = library();
    laySheet(lib);
    const report = JSON.parse(readFileSync(join(lib.dir, "artifacts/layout-sheet/sheet.json"), "utf-8"));
    lib.write(REF, "artifacts/layout-sheet/sheet.json", JSON.stringify({ ...report, rebuilt: "the stored timeline is stale: the narration changed" }));
    lib.write(REF, "artifacts/edit-timeline.json", "the stale stored timeline");
    const app = await appOn(lib.root);
    expect((await app.inject({ url: `${BASE}/layout-sheet` })).json().timelineChanged).toBe(false);
    rmSync(join(lib.dir, "artifacts/edit-timeline.json"));
    lib.write(REF, "artifacts/layout-sheet/sheet.json", JSON.stringify(report));
    expect((await app.inject({ url: `${BASE}/layout-sheet` })).json().timelineChanged).toBe(false);
  });

  it("refuses a sheet.json naming files outside the sheet, or another timeline", async () => {
    const lib = library();
    laySheet(lib);
    const report = JSON.parse(readFileSync(join(lib.dir, "artifacts/layout-sheet/sheet.json"), "utf-8"));
    const app = await appOn(lib.root);
    for (const bad of [
      { ...report, frames: [{ ...report.frames[0], path: "../../../../secret.jpg" }] },
      { ...report, sheet: { ...report.sheet, path: "../sheet.jpg" } },
      { ...report, timeline: { ...report.timeline, path: "../../../../other.json" } },
    ]) {
      lib.write(REF, "artifacts/layout-sheet/sheet.json", JSON.stringify(bad));
      const body = (await app.inject({ url: `${BASE}/layout-sheet` })).json();
      expect([body.sheet, body.review.state]).toEqual([null, "invalid"]);
    }
  });
});

describe("POST layout-sheet/review", () => {
  it("refuses the agent, and writes nothing", async () => {
    const lib = library();
    const hash = laySheet(lib);
    const app = await appOn(lib.root);
    const res = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, payload: { decision: "approved", sheetHash: hash } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("operator-only");
    expect(existsSync(join(lib.dir, "artifacts/layout-sheet/review.json"))).toBe(false);
  });

  it("signs the operator's approval of exactly the sheet shown, verifiable with the key", async () => {
    const lib = library();
    const hash = laySheet(lib);
    const app = await appOn(lib.root);
    const res = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, headers: { "x-test-principal": "operator" }, payload: { decision: "approved", sheetHash: hash } });
    expect(res.statusCode, res.body).toBe(200);
    const review = JSON.parse(readFileSync(join(lib.dir, "artifacts/layout-sheet/review.json"), "utf-8"));
    const sheetJson = readFileSync(join(lib.dir, "artifacts/layout-sheet/sheet.json"));
    const verdict = verifySheetReview({ review, key: KEY, episode: "dentro-i-versi/long/il-lampo", inputsHash: sha("inputs"), sheetHash: hash, reportHash: sha(sheetJson) });
    expect([verdict.state, verdict.verified]).toEqual(["approved", true]);
    const after = (await app.inject({ url: `${BASE}/layout-sheet` })).json();
    expect([after.review.state, after.review.verified]).toEqual(["approved", true]);
    // when, and by whom, from the signed review itself
    expect(after.review.at).toBe(review.at);
    expect(after.review.actor).toBe("human");
  });

  it("refuses a sheet that changed since it was shown, and a rejection without a note; records one with a note", async () => {
    const lib = library();
    laySheet(lib);
    const app = await appOn(lib.root);
    const operator = { "x-test-principal": "operator" };
    const stale = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, headers: operator, payload: { decision: "approved", sheetHash: sha("an older grid") } });
    expect([stale.statusCode, stale.json().error]).toEqual([409, "sheet-changed"]);
    const hash = sha("grid pixels");
    const bare = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, headers: operator, payload: { decision: "rejected", sheetHash: hash, note: "  " } });
    expect([bare.statusCode, bare.json().error]).toEqual([400, "note-required"]);
    const rejected = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, headers: operator, payload: { decision: "rejected", sheetHash: hash, note: "the hand covers the gloss at 4:43" } });
    expect(rejected.statusCode, rejected.body).toBe(200);
    const after = (await app.inject({ url: `${BASE}/layout-sheet` })).json();
    expect(after.review.state).toBe("rejected");
    expect(after.review.note).toBe("the hand covers the gloss at 4:43");
  });
});

describe("GET narration-takes", () => {
  it("answers empty lists without takes.json", async () => {
    const lib = library();
    lib.write(REF, "episode-spec.json", "{}");
    const app = await appOn(lib.root);
    expect((await app.inject({ url: `${BASE}/narration-takes` })).json()).toEqual({ specDriven: true, units: [], takes: [], sources: [] });
  });

  it("gives each take its audio's place and its words, and the pinned source's takes", async () => {
    const lib = library();
    const SOURCE = { ...REF, series: "short" };
    lib.write(REF, "episode-spec.json", "{}");
    lib.write(REF, "artifacts/timing/apertura.json", JSON.stringify({ words: [{ text: "Un", start: 0, end: 0.24 }, { text: "lampo", start: 0.3, end: 0.7 }] }));
    lib.write(REF, "artifacts/narration/takes.json", JSON.stringify({
      takes: [
        { id: "apertura", text: "Un lampo.", language: "it", role: "guida", voice: { provider: "qwen3-tts-local", voiceId: "serena" }, audio: { path: "assets/takes/apertura.1a2efe80.wav", durationSeconds: 20.24 }, timing: { path: "artifacts/timing/apertura.json" } },
        { id: "epoca", text: "L'Italia.", voice: { provider: "qwen3-tts-local", voiceId: "serena" }, audio: { path: "assets/takes/epoca.9dc43e40.wav", durationSeconds: 64 } },
      ],
      units: [{ id: "lesson", sequence: [{ take: "apertura" }, { take: "epoca", pauseBefore: 1 }] }],
    }));
    lib.write(REF, "source/pins/fonte.json", JSON.stringify({ id: "fonte", source: { kind: "episode", series: "short", episode: "il-lampo" } }));
    lib.write(SOURCE, "artifacts/narration/takes.json", JSON.stringify({
      takes: [{ id: "recita", text: "E cielo e terra", voice: { provider: "qwen3-tts-local", voiceId: "ryan" }, audio: { path: "assets/takes/recita.d8c20d6f.wav", durationSeconds: 27.68 } }],
      units: [{ id: "recital", sequence: [{ take: "recita" }] }],
    }));
    const app = await appOn(lib.root);
    const body = (await app.inject({ url: `${BASE}/narration-takes` })).json();
    expect(body.units).toEqual([{ id: "lesson", sequence: [{ take: "apertura" }, { take: "epoca", pauseBefore: 1 }] }]);
    expect(body.takes[0]).toEqual({
      id: "apertura", text: "Un lampo.", language: "it", role: "guida", voice: { provider: "qwen3-tts-local", voiceId: "serena" }, durationSeconds: 20.24,
      audio: { ...REF, path: "assets/takes/apertura.1a2efe80.wav" },
      words: [{ text: "Un", start: 0, end: 0.24 }, { text: "lampo", start: 0.3, end: 0.7 }],
    });
    expect(body.takes[1].words).toBeNull();
    expect(body.sources).toEqual([{
      pin: "fonte", episode: SOURCE,
      units: [{ id: "recital", sequence: [{ take: "recita" }] }],
      takes: [{ id: "recita", text: "E cielo e terra", voice: { provider: "qwen3-tts-local", voiceId: "ryan" }, durationSeconds: 27.68, audio: { ...SOURCE, path: "assets/takes/recita.d8c20d6f.wav" }, words: null }],
    }]);
  });
});

describe("channel sources and audio edits (avg-8hs.5)", () => {
  /** A file of the channel source `novembre`. */
  const writeSource = (root: string, path: string, content: string) => {
    const full = join(root, REF.channel, "sources", "novembre", path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const record = (path: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "AudioEdit", recipe: {}, resolved: {}, inputs: {},
    output: { path, hash: sha(path), durationSeconds: 28.8 },
    placements: [{ track: "voice", clip: "r", source: "assets/takes/recita.wav", in: 0, out: 10, start: 0, end: 10, fadeIn: 0, fadeOut: 0, take: "recita" }],
    report: { loudness: { integrated: -16, range: 3, truePeak: -1.2 }, normalization: "gain", clipped: 0, headTrim: 0.1, joins: [], concerns: [] },
    words: [{ text: "Gemmea", start: 0.1, end: 0.6 }], createdAt: "2026-10-14T10:00:00.000Z", ...extra,
  });

  it("gives the takes of a pinned channel source, addressed in the channel", async () => {
    const lib = library();
    lib.write(REF, "episode-spec.json", "{}");
    lib.write(REF, "source/pins/fonte.json", JSON.stringify({ id: "fonte", source: { kind: "channel-source", name: "novembre" } }));
    writeSource(lib.root, "artifacts/narration/takes.json", JSON.stringify({
      takes: [{ id: "recita", text: "Gemmea l'aria", voice: { provider: "qwen-local" }, audio: { path: "assets/takes/recita.1ac662cf.wav", durationSeconds: 28.8 } }],
      units: [{ id: "recital", sequence: [{ take: "recita" }] }],
    }));
    const app = await appOn(lib.root);
    const body = (await app.inject({ url: `${BASE}/narration-takes` })).json();
    expect(body.sources).toEqual([{
      pin: "fonte", source: { channel: REF.channel, name: "novembre" },
      units: [{ id: "recital", sequence: [{ take: "recita" }] }],
      takes: [{ id: "recita", text: "Gemmea l'aria", voice: { provider: "qwen-local" }, durationSeconds: 28.8, audio: { channel: REF.channel, source: "novembre", path: "assets/takes/recita.1ac662cf.wav" }, words: null }],
    }]);
  });

  it("lists the audio edits of the episode and of its pinned sources, with their peaks", async () => {
    const lib = library();
    lib.write(REF, "episode-spec.json", "{}");
    lib.write(REF, "assets/sounds/letto.wav.edit.json", record("assets/sounds/letto.wav"));
    lib.write(REF, "assets/sounds/letto.wav.peaks.json", JSON.stringify({ window: 0.01, peaks: [[-0.1, 0.1]] }));
    lib.write(REF, "assets/sounds/broken.wav.edit.json", "{ not json");
    lib.write(REF, "source/pins/fonte.json", JSON.stringify({ id: "fonte", source: { kind: "channel-source", name: "novembre" } }));
    writeSource(lib.root, "assets/takes/recita-pause.wav.edit.json", record("assets/takes/recita-pause.wav"));
    const app = await appOn(lib.root);
    const body = (await app.inject({ url: `${BASE}/audio-edits` })).json();
    expect(body.edits.map((e: any) => [e.where, e.recordPath, e.peaks?.peaks?.length ?? null])).toEqual([
      [{ kind: "episode", ...REF }, "assets/sounds/letto.wav.edit.json", 1],
      [{ kind: "source", channel: REF.channel, source: "novembre", pin: "fonte" }, "assets/takes/recita-pause.wav.edit.json", null],
    ]);
    expect(body.edits[0].record.report.normalization).toBe("gain");
    expect(body.invalid).toEqual(["assets/sounds/broken.wav.edit.json"]);
  });
});

/**
 * A pipe where the engine's own file was, and a process that gives the file's
 * content to whoever reads it: a gateway that waits on it is let go, and answers
 * as if the file were there, which a test sees. Nothing is timed.
 */
function pipeAt(file: string): () => Promise<void> {
  const content = readFileSync(file);
  rmSync(file);
  execFileSync("mkfifo", [file]);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../contracts/scripts/lib/fed-pipe.mjs", import.meta.url)), file, content.toString("base64")], { stdio: "ignore" });
  const over = new Promise<void>((resolve) => { child.on("close", () => resolve()); });
  return () => { child.kill("SIGKILL"); return over; };
}

describe.skipIf(process.platform === "win32")("a pipe where a file of the unit should be is not read, and holds nobody", () => {
  /** The answer of a route once `file` is a pipe; another request, asked just after, is answered too. */
  async function withPipe(lib: ReturnType<typeof library>, file: string, route: string) {
    const app = await appOn(lib.root);
    const stop = pipeAt(join(lib.dir, file));
    try {
      const [asked, other] = await Promise.all([app.inject({ url: `${BASE}/${route}` }), app.inject({ url: `${BASE.replace("il-lampo", "another")}/${route}` })]);
      expect([asked.statusCode, other.statusCode], asked.body).toEqual([200, 200]);
      return asked.json();
    } finally {
      await stop();
      await app.close();
    }
  }
  const TAKE = { id: "t1", text: "A line.", voice: { provider: "a" }, audio: { path: "assets/takes/t1.wav", durationSeconds: 1 }, timing: { path: "artifacts/timing/t1.json" } };
  const takes = (lib: ReturnType<typeof library>) => {
    lib.write(REF, "artifacts/narration/takes.json", JSON.stringify({ takes: [TAKE], units: [{ id: "u" }] }));
    lib.write(REF, "artifacts/timing/t1.json", JSON.stringify({ words: [{ text: "A", start: 0, end: 1 }] }));
  };

  it("sheet.json: there is no sheet, and something is in its way", async () => {
    const lib = library();
    laySheet(lib);
    expect(await withPipe(lib, "artifacts/layout-sheet/sheet.json", "layout-sheet")).toEqual({ specDriven: true, sheet: null, timelineChanged: false, review: { state: "invalid", message: expect.stringContaining("is no file") } });
  });

  it("what the sheet names: the grid is not the one described, the review is none, and the timeline has changed", async () => {
    for (const [file, said] of [
      ["artifacts/layout-sheet/sheet.jpg", { timelineChanged: false, review: { state: "no-sheet", message: expect.stringContaining("is not the one") } }],
      ["artifacts/layout-sheet/review.json", { timelineChanged: false, review: { state: "invalid" } }],
      ["artifacts/edit-timeline.json", { timelineChanged: true, review: { state: "approved" } }],
    ] as const) {
      const lib = library();
      const hash = laySheet(lib);
      const app = await appOn(lib.root);
      const signed = await app.inject({ method: "POST", url: `${BASE}/layout-sheet/review`, headers: { "x-test-principal": "operator" }, payload: { decision: "approved", sheetHash: hash } });
      expect(signed.statusCode, signed.body).toBe(200);
      await app.close();
      expect(await withPipe(lib, file, "layout-sheet"), file).toMatchObject(said);
    }
  });

  it("the settings that say whose reading of a sheet counts, a series' or a channel's: only a person's does", async () => {
    for (const settings of ["../../settings.yaml", "../../../../settings.yaml"]) {
      const lib = library();
      const hash = laySheet(lib);
      lib.write(REF, settings, "sheet:\n  approval: auto\n");
      const report = readFileSync(join(lib.dir, "artifacts/layout-sheet/sheet.json"));
      // The agent's reading, which these settings let count.
      lib.write(REF, "artifacts/layout-sheet/review.json", JSON.stringify(buildSheetReview({
        episode: `${REF.channel}/${REF.series}/${REF.episode}`, inputsHash: sha("inputs"), sheet: { path: "sheet.jpg", hash }, report: { path: "sheet.json", hash: sha(report) }, decision: "approved", at: "2026-12-24T10:00:00.000Z", origin: "policy",
      })));
      const app = await appOn(lib.root);
      expect((await app.inject({ url: `${BASE}/layout-sheet` })).json()).toMatchObject({ review: { state: "approved" } });
      await app.close();
      expect(await withPipe(lib, settings, "layout-sheet"), settings).toMatchObject({ review: { state: "invalid" } });
    }
  });

  it("takes.json: there are no takes, as when it is missing; a take's timing: it has no words", async () => {
    const lib = library();
    takes(lib);
    expect(await withPipe(lib, "artifacts/timing/t1.json", "narration-takes")).toMatchObject({ takes: [{ id: "t1", words: null }] });
    expect(await withPipe(lib, "artifacts/narration/takes.json", "narration-takes")).toMatchObject({ units: [], takes: [] });
  });

  it("an edit's record is named among those that cannot be read, and an edit whose peaks are no file has none", async () => {
    const lib = library();
    lib.write(REF, "assets/sounds/mix.wav.edit.json", JSON.stringify({ kind: "AudioEdit", output: { path: "assets/sounds/mix.wav" } }));
    lib.write(REF, "assets/sounds/mix.wav.peaks.json", JSON.stringify({ peaks: [1] }));
    expect(await withPipe(lib, "assets/sounds/mix.wav.peaks.json", "audio-edits")).toMatchObject({ edits: [{ peaks: null }], invalid: [] });
    expect(await withPipe(lib, "assets/sounds/mix.wav.edit.json", "audio-edits")).toEqual({ edits: [], invalid: ["assets/sounds/mix.wav.edit.json"] });
    // A folder of that name is named so too.
    rmSync(join(lib.dir, "assets/sounds/mix.wav.edit.json"));
    mkdirSync(join(lib.dir, "assets/sounds/mix.wav.edit.json"));
    const app = await appOn(lib.root);
    expect((await app.inject({ url: `${BASE}/audio-edits` })).json()).toEqual({ edits: [], invalid: ["assets/sounds/mix.wav.edit.json"] });
  });
});
