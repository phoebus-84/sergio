// The library's listing and a film's tree, as the gateway serves them, are
// what @studio/contracts says they are (#184, ADR-0063): every answer below
// comes from a real gateway over a scratch library and is held to the
// schema its route has in LIBRARY_ROUTES. A field the gateway starts or stops
// sending fails here before a client that validates at its edge sees it.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { LIBRARY_ROUTES, validateLibraryAnswer, type LibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { assembleCut, createFilm, createScene, createShot, editCut, renderUnit, sceneUnit, shotUnit } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const CHANNEL = "open-source-atlas";
const SERIES = "runtime-guides";
const FILM = "the-long-shift";

type Route = keyof typeof LIBRARY_ROUTES;

/** A gateway over `root`, its credentials kept outside the library as createGateway requires. */
async function gatewayOver(root: string) {
  const keys = mkdtempSync(join(tmpdir(), "gw-library-answers-keys-"));
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const gateway: GatewayInstance = await createGateway(config, token);
  const base = await gateway.start();
  const request = (path: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) } });

  /** The route's answer at `path`, held to the route's schema. */
  async function answer(route: Route, path: string) {
    const response = await request(path);
    expect(response.status, path).toBe(200);
    const body = await response.json();
    expect(validateLibraryAnswer(LIBRARY_ROUTES[route] as LibraryAnswer, body), path).toEqual([]);
    return body;
  }

  return {
    answer,
    request,
    stop: async () => {
      await gateway.stop();
      rmSync(keys, { recursive: true, force: true });
    },
  };
}

/** A channel with one series of episodes in several states, and the shells of a series and a channel. */
function channel(root: string): void {
  const episodes = join(root, CHANNEL, "series", SERIES, "episodes");
  const tour = join(episodes, "pipeline-runtime-tour");
  mkdirSync(join(tour, "artifacts", "narration"), { recursive: true });
  mkdirSync(join(tour, "assets", "images"), { recursive: true });
  mkdirSync(join(tour, "output"), { recursive: true });
  writeFileSync(join(tour, "artifacts", "script.md"), "# Script\n");
  writeFileSync(join(tour, "artifacts", "narration", "narration-manifest.json"), JSON.stringify({
    entries: [
      { segmentId: "s1", wav: { path: "artifacts/narration/s1.wav", durationSeconds: 2.5 }, pauseAfterMs: 300, acceptedAttemptId: "att-1" },
      { segmentId: "s2", wav: { path: "artifacts/narration/s2.wav", durationSeconds: 3 } },
    ],
  }));
  writeFileSync(join(tour, "artifacts", "narration", "s1.wav"), "RIFF");
  writeFileSync(join(tour, "assets", "images", "s1.png"), "png");
  writeFileSync(join(tour, "artifacts", "captions.srt"), "1\n00:00:00,000 --> 00:00:02,000\nThe runtime keeps the state.\n\n2\n00:00:02,800 --> 00:00:05,000\nIt never guesses.\n");
  writeFileSync(join(tour, "output", "final.mp4"), "mp4");
  writeFileSync(join(tour, "output", "current.json"), JSON.stringify({ path: "final.mp4" }));
  writeFileSync(join(tour, "artifacts", "qa-report.json"), JSON.stringify({ approved: false, checks: [] }));

  // Scenes as an older episode kept them: an episode.json and a sidecar per narration.
  const legacy = join(episodes, "legacy-narration");
  mkdirSync(join(legacy, "artifacts", "narration"), { recursive: true });
  writeFileSync(join(legacy, "artifacts", "episode.json"), JSON.stringify({ scenes: [{ id: "s1", title: "Opening", transition: { type: "fade" } }] }));
  writeFileSync(join(legacy, "artifacts", "narration", "s1.json"), JSON.stringify({ duration_sec: 4, voice: "narrator", job_id: "job-1" }));

  mkdirSync(join(episodes, "empty"), { recursive: true });
  mkdirSync(join(root, CHANNEL, "series", "empty-series"), { recursive: true });
  mkdirSync(join(root, "bare-channel"), { recursive: true });
}

/**
 * A film whose shots stand in every state a library can hold: no cut, a cut,
 * an invalid cut, an invalid manifest, one its scene names that is not there,
 * and (where ffmpeg is) rendered, stale and previewed.
 */
async function film(root: string): Promise<void> {
  createFilm(root, { slug: FILM, title: "The Long Shift", logline: "A night nurse finds the ward one hour behind.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: FILM, slug: "010-car-park", title: "Car park", sequence: "arrival", act: "I" });
  createScene(root, { film: FILM, slug: "020-ward", title: "Ward", sequence: "arrival" });
  createScene(root, { film: FILM, slug: "030-corridor", title: "Corridor", sequence: "the-hour", act: "II" });
  for (const [scene, shot, title, source] of [
    ["010-car-park", "010-wide", "The car park, empty", "footage"],
    ["010-car-park", "020-close", "She looks up", "generated"],
    ["010-car-park", "030-insert", "The clock", "graphics"],
    ["020-ward", "010-door", "The door", "footage"],
    ["020-ward", "020-bed", "The bed", "footage"],
    ["020-ward", "030-broken", "Broken cut", "footage"],
    ["030-corridor", "010-word", "A revision in words", "footage"],
    ["030-corridor", "020-half", "Half a revision", "footage"],
    ["030-corridor", "030-none", "No revision", "footage"],
    ["030-corridor", "040-zero", "Revision zero", "footage"],
  ] as const) createShot(root, { film: FILM, scene, slug: shot, title, source });
  const color = (id: string, hex: string, duration = 12) => [{ op: "add-clip" as const, track: "v1", clip: { id, source: { color: hex }, duration } }];
  editCut(root, shotUnit(FILM, "010-car-park", "010-wide"), color("c", "#203050"));
  editCut(root, shotUnit(FILM, "010-car-park", "020-close"), color("c", "#305020"));
  editCut(root, shotUnit(FILM, "010-car-park", "030-insert"), color("c", "#502030"));
  editCut(root, shotUnit(FILM, "020-ward", "010-door"), color("c", "#505050"));
  writeFileSync(join(root, FILM, "scenes", "020-ward", "shots", "030-broken", "artifacts", "cut.json"), "{ not json");
  // Cuts broken from outside that are still read, their tracks being a list (#249).
  for (const [shot, revision] of [["010-word", "two"], ["020-half", 1.5], ["030-none", undefined], ["040-zero", 0]] as const) {
    writeFileSync(join(root, FILM, "scenes", "030-corridor", "shots", shot, "artifacts", "cut.json"), JSON.stringify({ revision, tracks: [] }));
  }
  if (hasFfmpeg) {
    await renderUnit(root, shotUnit(FILM, "010-car-park", "010-wide"), { quality: "final", cascade: false });
    await renderUnit(root, shotUnit(FILM, "010-car-park", "020-close"), { quality: "final", cascade: false });
    editCut(root, shotUnit(FILM, "010-car-park", "020-close"), color("d", "#000000", 6));
    await renderUnit(root, shotUnit(FILM, "010-car-park", "030-insert"), { quality: "preview", cascade: false });
  }
  await assembleCut(root, sceneUnit(FILM, "010-car-park"));
  writeFileSync(join(root, FILM, "scenes", "020-ward", "shots", "020-bed", "shot.yaml"),
    "apiVersion: studio.video/v1alpha1\nkind: Shot\nslug: 020-bed\ntitle: The bed\nsource: telepathy\nsize: enormous\n");
  writeFileSync(join(root, FILM, "scenes", "020-ward", "scene.yaml"),
    "apiVersion: studio.video/v1alpha1\nkind: Scene\nslug: 020-ward\ntitle: Ward\nshots: [010-door, 020-bed, 030-broken, 040-gone]\n");
}

// createGateway reads AVG_LIBRARY_ROOT before its config: these tests name their own library.
const savedRoot = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => { delete process.env.AVG_LIBRARY_ROOT; });
afterAll(() => { if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot; });

describe("an empty library", () => {
  it("lists no channels and no films, each as its schema says", async () => {
    const root = mkdtempSync(join(tmpdir(), "gw-library-answers-empty-"));
    const gateway = await gatewayOver(root);
    try {
      expect(await gateway.answer("GET /api/channels", "/api/channels")).toEqual([]);
      expect(await gateway.answer("GET /api/films", "/api/films")).toEqual([]);
      // A channel the library does not hold is not one with no episode (#200): it was answered [].
      const missing = await gateway.request(`/api/channels/${CHANNEL}/series/${SERIES}/episodes`);
      expect(missing.status).toBe(404);
      const refusal = await missing.json();
      expect(validateLibraryAnswer("LibraryRefusal", refusal)).toEqual([]);
      expect(refusal).toMatchObject({ error: "CHANNEL_NOT_FOUND", details: { level: "channel", unit: CHANNEL } });
    } finally {
      await gateway.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a library with a channel and a film", () => {
  let root: string;
  let gateway: Awaited<ReturnType<typeof gatewayOver>>;
  const episode = (series: string, slug: string) => `/api/channels/${CHANNEL}/series/${series}/episodes/${slug}`;
  const unit = (scene: string, shot: string) => `/api/channels/${FILM}/series/${scene}/episodes/${shot}`;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gw-library-answers-"));
    channel(root);
    await film(root);
    gateway = await gatewayOver(root);
  }, 60_000);

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("lists the channels and the film among them, as GET /api/channels' schema says", async () => {
    const channels = await gateway.answer("GET /api/channels", "/api/channels");
    expect(channels.map((c: { slug: string; kind: string }) => [c.slug, c.kind])).toEqual([
      ["bare-channel", "channel"], [CHANNEL, "channel"], [FILM, "film"],
    ]);
  });

  it("lists a channel's series and a film's scenes, as the series list's schema says", async () => {
    expect(await gateway.answer("GET /api/channels/:channel/series", `/api/channels/${CHANNEL}/series`)).toHaveLength(2);
    expect(await gateway.answer("GET /api/channels/:channel/series", "/api/channels/bare-channel/series")).toEqual([]);
    const scenes = await gateway.answer("GET /api/channels/:channel/series", `/api/channels/${FILM}/series`);
    expect(scenes.map((s: { slug: string; act: string | null }) => [s.slug, s.act])).toEqual([["010-car-park", "I"], ["020-ward", "I"], ["030-corridor", "II"]]);
  });

  it("lists a series' episodes and a scene's shots, as the episode list's schema says", async () => {
    const episodes = await gateway.answer("GET /api/channels/:channel/series/:series/episodes", `/api/channels/${CHANNEL}/series/${SERIES}/episodes`);
    expect(episodes.map((e: { slug: string }) => e.slug).sort()).toEqual(["empty", "legacy-narration", "pipeline-runtime-tour"]);
    expect(await gateway.answer("GET /api/channels/:channel/series/:series/episodes", `/api/channels/${CHANNEL}/series/empty-series/episodes`)).toEqual([]);
    for (const scene of ["010-car-park", "020-ward", "030-corridor"]) {
      await gateway.answer("GET /api/channels/:channel/series/:series/episodes", `/api/channels/${FILM}/series/${scene}/episodes`);
    }
  });

  it("reads an episode in detail, with scenes from either form of narration, as the detail's schema says", async () => {
    const tour = await gateway.answer("GET /api/channels/:channel/series/:series/episodes/:episode", episode(SERIES, "pipeline-runtime-tour"));
    expect(tour.scenes).toHaveLength(2);
    expect(tour.render).not.toBeNull();
    expect(tour.qaReport).toEqual({ approved: false, checks: [] });
    const legacy = await gateway.answer("GET /api/channels/:channel/series/:series/episodes/:episode", episode(SERIES, "legacy-narration"));
    expect(legacy.scenes[0].narration).toMatchObject({ source: "legacy-sidecar" });
    await gateway.answer("GET /api/channels/:channel/series/:series/episodes/:episode", episode(SERIES, "empty"));
  });

  it("refuses an episode that is not there 404 EPISODE_NOT_FOUND, as LibraryRefusal says (#200): it was answered null", async () => {
    const res = await gateway.request(episode(SERIES, "nowhere"));
    expect(res.status).toBe(404);
    const refusal = await res.json();
    expect(validateLibraryAnswer("LibraryRefusal", refusal)).toEqual([]);
    expect(refusal).toMatchObject({ error: "EPISODE_NOT_FOUND", details: { level: "episode", unit: `${CHANNEL}/${SERIES}/nowhere` } });
  });

  it("reads each of a film's units in detail, as the detail's schema says", async () => {
    for (const [scene, shot] of [["010-car-park", "010-wide"], ["010-car-park", "020-close"], ["010-car-park", "030-insert"], ["020-ward", "010-door"], ["020-ward", "020-bed"], ["020-ward", "030-broken"], ["010-car-park", "_"], ["020-ward", "_"], ["_", "_"]] as const) {
      await gateway.answer("GET /api/channels/:channel/series/:series/episodes/:episode", unit(scene, shot));
    }
    expect(await gateway.answer("GET /api/channels/:channel/series/:series/episodes/:episode", unit("020-ward", "030-broken"))).toMatchObject({ blocked: true });
  });

  it("lists the films, as GET /api/films' schema says", async () => {
    expect(await gateway.answer("GET /api/films", "/api/films")).toEqual([
      { slug: FILM, title: "The Long Shift", logline: "A night nurse finds the ward one hour behind.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } },
    ]);
  });

  it("draws the film's tree with its shots in every state, as the tree's schema says", async () => {
    const tree = await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`);
    const states = tree.scenes.flatMap((scene: { shots: { status: { state: string } }[] }) => scene.shots.map((shot) => shot.status.state));
    expect(states).toEqual(expect.arrayContaining(["no-cut", "invalid-cut", "not-rendered"]));
    expect(tree.scenes[1].missingShots).toEqual(["040-gone"]);
    expect(tree.scenes[1].shots[1].manifestProblems.length).toBeGreaterThan(0);
    if (hasFfmpeg) expect(states).toEqual(expect.arrayContaining(["current", "stale", "preview"]));
  });

  it("lists what waits for a review in the film, as its schema says (#209)", async () => {
    const answer = await gateway.answer("GET /api/films/:film/reviews/waiting", `/api/films/${FILM}/reviews/waiting`);
    expect(answer).toEqual({ waiting: [], unread: [] });
    expect((await gateway.request("/api/films/no-such-film/reviews/waiting")).status).toBe(404);
  });

  it("says no revision for a cut that cannot be used and holds none that is a whole number, as the tree's schema says (#249)", async () => {
    const tree = await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`);
    const corridor = tree.scenes.find((scene: { slug: string }) => scene.slug === "030-corridor");
    expect(corridor.shots.map((shot: { slug: string; status: { state: string; cut: { exists: boolean; revision: unknown } } }) => [shot.slug, shot.status.state, shot.status.cut.exists, shot.status.cut.revision]))
      .toEqual([["010-word", "invalid-cut", true, null], ["020-half", "invalid-cut", true, null], ["030-none", "invalid-cut", true, null], ["040-zero", "invalid-cut", true, null]]);
  });

  it("draws the tree while another process renders the film, or is taking its lease, as the tree's schema says", async () => {
    const lease = join(root, FILM, ".cut", "render.lease.json");
    mkdirSync(join(root, FILM, ".cut"), { recursive: true });
    try {
      writeFileSync(lease, JSON.stringify({ token: "t", unit: `${FILM}/010-car-park/_`, quality: "preview", startedAt: new Date().toISOString(), pid: process.pid, host: hostname() }));
      expect((await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`)).rendering).toMatchObject({ unit: `${FILM}/010-car-park/_`, progress: null });
      // Half a lease: its writer has created the file and not yet filled it.
      writeFileSync(lease, "");
      expect((await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`)).rendering).toEqual({ unit: null, quality: null, startedAt: null, progress: null });
      // A lease written by hand, held and live, with no quality and no start: none of the three, not some (#201).
      writeFileSync(lease, JSON.stringify({ token: "t", unit: `${FILM}/010-car-park/_`, pid: process.pid, host: hostname() }));
      expect((await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`)).rendering).toEqual({ unit: null, quality: null, startedAt: null, progress: null });
    } finally {
      rmSync(lease, { force: true });
    }
  });

  it.skipIf(!hasFfmpeg)("draws the tree while the gateway renders, as the tree's schema says", async () => {
    const started = await gateway.request(`/api/films/${FILM}/units/010-car-park/_/cut/render`, { method: "POST", body: JSON.stringify({ quality: "preview", force: true }) });
    expect(started.status).toBe(202);
    await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`);
    await gateway.request(`/api/films/${FILM}/render`, { method: "DELETE" });
    // Until the render has stopped: the library is removed after.
    for (let i = 0; i < 200; i += 1) {
      const tree = await gateway.answer("GET /api/films/:film/tree", `/api/films/${FILM}/tree`);
      if (tree.rendering === null) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("the render did not stop");
  }, 30_000);
});

describe("a film whose film.yaml breaks its schema (#202)", () => {
  it("is listed under its slug with what of its manifest holds, as GET /api/films' schema says", async () => {
    const root = mkdtempSync(join(tmpdir(), "gw-library-answers-odd-"));
    createFilm(root, { slug: "odd-film", title: "Odd", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    writeFileSync(join(root, "odd-film", "film.yaml"), "title: 1984\nlogline:\n  - one\n  - two\n");
    createFilm(root, { slug: "blank-film", title: "Blank", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    writeFileSync(join(root, "blank-film", "film.yaml"), "apiVersion: studio.video/v1alpha1\nkind: Film\nslug: blank-film\ntitle: \"\"\nlogline: A line.\nformat: hd-24\n");
    createFilm(root, { slug: "half-format", title: "Half a format", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    writeFileSync(join(root, "half-format", "film.yaml"), "apiVersion: studio.video/v1alpha1\nkind: Film\nslug: half-format\ntitle: Half a format\nformat:\n  id: tiny-24\n  width: 160\n");
    const gateway = await gatewayOver(root);
    try {
      expect(await gateway.answer("GET /api/films", "/api/films")).toEqual([
        { slug: "blank-film", title: null, logline: "A line.", format: null },
        { slug: "half-format", title: "Half a format", logline: null, format: null },
        { slug: "odd-film", title: null, logline: null, format: null },
      ]);
      // Its tree says what is wrong with it, as before.
      const tree = await gateway.answer("GET /api/films/:film/tree", "/api/films/odd-film/tree");
      expect(tree.manifestProblems.length).toBeGreaterThan(0);
    } finally {
      await gateway.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
