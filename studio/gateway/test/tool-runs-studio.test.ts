// The studio's own tools behind the gateway's routes (ADR-0085): the picture
// tools with what a person chooses (ADR-0086), and what a call would cost,
// asked first. The provider is faked at fetch: no picture is made, and
// anything else asked of the network fails the test.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { filmGrabFetch } from "@av/reference-stills/testing";
import { createFilm, createScene, createShot, ingestFootage } from "@studio/film";
import { decideSpec, specEpisode } from "@studio/episode/testing";
import { createCharacter } from "@studio/cast";
import { BIPED, rigGlb } from "../../agent/tests/fixtures/rig-glb.js";
import { validateMeaningAnswer } from "@studio/contracts/src/media-meaning.mjs";
import { validateCostEstimate } from "@studio/contracts/src/cost-estimate.mjs";
import { validateImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import type { EventSubscriber } from "../src/events/bus.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const FILM = "/api/channels/tide/series/_/episodes/_";
/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let dir: string;
let library: string;
let episode: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let sent: { url: string; body: Record<string, unknown> }[] = [];
const elsewhere: string[] = [];
/** What film-grab.com answered when it was recorded. */
const filmGrab = filmGrabFetch();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-studio-tools-"));
  library = join(dir, "library");
  episode = join(library, "kitchen", "series", "basics", "episodes", "ep-one");
  await mkdir(join(dir, "keys"), { recursive: true });
  for (const each of [episode, join(library, "kitchen", "series", "basics", "episodes", "ep-two")]) await mkdir(join(each, "journal"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide" });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  vi.stubEnv("FAL_KEY", "a-key-for-tests");
  vi.stubGlobal("fetch", async (url: string | URL, init?: { body?: string }) => {
    const address = String(url);
    if (address.startsWith("https://fal.run/")) {
      sent.push({ url: address, body: JSON.parse(init!.body!) as Record<string, unknown> });
      return new Response(JSON.stringify({ images: [{ url: "https://cdn.example/out.png" }], seed: 7 }));
    }
    if (address.startsWith("https://cdn.example/")) return new Response(PNG);
    if (address.startsWith("https://film-grab.com/")) return filmGrab(address);
    // The gateway's own question of the runtime on this machine, when its health is asked: none runs here.
    if (/^http:\/\/127\.0\.0\.1:\d+\/health$/.test(address)) throw new Error("no runtime here");
    elsewhere.push(address);
    throw new Error(`unexpected fetch ${address}`);
  });
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  // The first request loads the studio's tools, which takes some seconds.
  await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator });
}, 120_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => { sent = []; });

async function run(unit: string, tool: string, params: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await gateway.app.inject({ method: "POST", url: `${unit}/tool-runs`, headers: operator, payload: { tool, params } });
  return { status: res.statusCode, body: res.json() };
}
/** The run once it ended. */
async function done(unit: string, tool: string, params: Record<string, unknown>): Promise<ToolRun> {
  const { status, body } = await run(unit, tool, params);
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return vi.waitFor(async () => {
    const now = (await gateway.app.inject({ method: "GET", url: `${unit}/tool-runs/${body.id}`, headers: operator })).json() as ToolRun;
    expect(now.state).not.toBe("running");
    return now;
  }, { timeout: 5_000, interval: 5 });
}
/** The run once its end was said, however long it works: the test's own bound is the only one. */
async function finished(unit: string, tool: string, params: Record<string, unknown>): Promise<ToolRun> {
  const over = new Set<unknown>();
  let say = () => {};
  const heard: EventSubscriber = {
    send: ({ type, data }) => { if (type === "tool-run.completed" || type === "tool-run.failed") { over.add(data.run); say(); } }, close: () => {}, isAlive: () => true,
  };
  gateway.events.bus.subscribe(heard);
  try {
    const { status, body } = await run(unit, tool, params);
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    while (!over.has(body.id)) await new Promise<void>((resolve) => { say = resolve; });
    return (await gateway.app.inject({ method: "GET", url: `${unit}/tool-runs/${body.id}`, headers: operator })).json() as ToolRun;
  } finally {
    gateway.events.bus.unsubscribe(heard);
  }
}
const journal = (): JournalEvent[] => {
  try {
    return parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as JournalEvent[];
  } catch {
    return [];
  }
};
/** Every file of the library, with what is in it. */
const tree = (): Record<string, string> => Object.fromEntries((readdirSync(library, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name)).sort()
  .map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));

describe.skipIf(process.platform === "win32")("a tool that a person runs reads a unit's files as the gateway does", () => {
  beforeAll(() => {
    createFilm(library, { slug: "strand", title: "Strand" });
    createScene(library, { film: "strand", slug: "010-pier", title: "The pier" });
    createShot(library, { film: "strand", scene: "010-pier", slug: "010-gull", title: "The gull", source: "generated" });
  });
  afterAll(() => rmSync(join(library, "strand"), { recursive: true }));
  it.each([["an episode", () => EPISODE, () => episode], ["a film's shot", () => "/api/channels/strand/series/010-pier/episodes/010-gull", () => join(library, "strand", "scenes", "010-pier", "shots", "010-gull")]] as const)("%s: a record that is a pipe is said and not waited for, and the gateway answers meanwhile", async (_what, unit, at) => {
    const music = join(at(), "music");
    mkdirSync(music, { recursive: true });
    execFileSync("mkfifo", [join(music, "tune.comfyui.json")]);
    try {
      const ran = finished(unit(), "pva_music", {});
      expect((await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).statusCode).toBe(200);
      const said = await ran;
      expect([said.state, JSON.stringify(said)]).toEqual(["completed", expect.stringMatching(/music\/tune\.comfyui\.json cannot be read: it is not a file: .*A person puts the file right, or takes it away/)]);
    } finally {
      rmSync(music, { recursive: true });
    }
  });
});

describe("a still of a film a person looks for (ADR-0095)", () => {
  // The tool keeps a site's answers in the home folder: this one's own.
  const home = process.env.HOME;
  beforeAll(() => {
    process.env.HOME = join(dir, "home");
    createFilm(library, { slug: "cove", title: "Cove" });
    createScene(library, { film: "cove", slug: "010-pier", title: "The pier" });
    createShot(library, { film: "cove", scene: "010-pier", slug: "010-gull", title: "The gull", source: "generated" });
  });
  afterAll(() => { process.env.HOME = home; });

  it.each([["an episode", EPISODE, "kitchen/series/basics/episodes/ep-one"], ["a film's shot", "/api/channels/cove/series/010-pier/episodes/010-gull", "cove/scenes/010-pier/shots/010-gull"]])("is found at film-grab and kept with its record, for %s, and is no material of it", async (_what, unit, folder) => {
    const found = await done(unit, "pva_search_reference_pictures", { title: "1917", director: "Mendes", limit: 1 });
    expect([found.state, found.error]).toEqual(["completed", null]);
    const { stills, asked } = found.result!.details as { stills: { id: string; provider: string }[]; asked: unknown[] };
    expect(asked).toEqual([{ provider: "film-grab", ignored: [] }]);
    expect(stills).toEqual([expect.objectContaining({ provider: "film-grab", film: { title: "1917", director: "Sam Mendes", cinematographer: "Roger Deakins", year: 2019 }, pageUrl: "https://film-grab.com/2020/09/01/1917/" })]);
    const saved = await done(unit, "pva_save_reference_picture", { provider: "film-grab", still: stills[0]!.id });
    expect([saved.state, saved.error]).toEqual(["completed", null]);
    const record = JSON.parse(readFileSync(join(library, folder, "references/1917-2019.reference.json"), "utf-8"));
    expect(record).toMatchObject({ use: "reference-only", useSetBy: "engine", addedBy: "human", from: { provider: "film-grab", itemId: stills[0]!.id } });
    const refused = await done(unit, "pva_generate_wan_video", { name: "a", prompt: "x", imagePath: record.file.path });
    expect(refused).toMatchObject({ state: "failed", error: expect.stringMatching(/kept as a reference only: it is a frame of «1917»/) });
    expect(elsewhere).toEqual([]);
  });
});

describe("a picture a person makes", () => {
  it("takes the provider, model, shape and seed chosen, and says on the ledger that a person spent", async () => {
    const choice = { provider: "fal", model: "fal-ai/flux/schnell", aspectRatio: "9:16", seed: 11 };
    const before = journal().length;
    const one = await done(EPISODE, "pva_generate_image", { sceneId: "s1", prompt: "a lamp in the fog", ...choice });
    expect([one.state, one.error]).toEqual(["completed", null]);
    const several = await done(EPISODE, "pva_generate_images", { images: [{ sceneId: "s2", prompt: "a pier", ...choice }, { sceneId: "s3", prompt: "a gull" }] });
    expect([several.state, several.error]).toEqual(["completed", null]);
    expect(sent.map(({ url, body }) => [url, body.image_size, body.seed]).sort()).toEqual([
      ["https://fal.run/fal-ai/flux/dev", "landscape_16_9", undefined],
      ["https://fal.run/fal-ai/flux/schnell", "portrait_16_9", 11],
      ["https://fal.run/fal-ai/flux/schnell", "portrait_16_9", 11],
    ]);
    const lines = journal().slice(before).filter((line) => line.type.startsWith("spend-"));
    expect(lines).toHaveLength(6);
    expect(new Set(lines.map((line) => line.actor))).toEqual(new Set(["human"]));
    const record = JSON.parse(readFileSync(join(episode, "assets/images/s2.provenance.json"), "utf-8"));
    expect(validateImageProvenance(record)).toEqual([]);
    expect(record).toMatchObject({ tool: "pva_generate_images", model: "fal-ai/flux/schnell", aspectRatio: "9:16" });
  });

  it.each([["an episode", EPISODE], ["a film", "/api/channels/tide/series/_/episodes/_"]])("is one step of the history of %s, undone and done again as one; the money is not given back", async (_what, unit) => {
    type Line = { type: string; correlationId?: string; data: Record<string, unknown> };
    const step = async (id: string) => {
      const page = (await gateway.app.inject({ method: "GET", url: `${unit}/journal?limit=100`, headers: operator })).json() as { events: Line[]; undo: ({ method: "POST" | "DELETE"; path: string; body: object | null } | null)[] };
      return page.events.map((event, i) => ({ event, undo: page.undo[i]! })).filter(({ event }) => event.correlationId === id);
    };
    /** As a client does: the undo of each line of the step that has one, newest first, under one id. */
    const undo = async (id: string, as: string) => {
      for (const line of (await step(id)).reverse()) {
        if (!line.undo) continue;
        const { method, path, body } = line.undo;
        const res = await gateway.app.inject({ method, url: path, headers: { ...operator, "x-correlation-id": as }, ...(body ? { payload: body } : {}) });
        expect(res.statusCode, res.body).toBe(200);
      }
    };
    const at = (name: string) => join(unit === EPISODE ? episode : join(library, "tide"), "assets/images", name);
    const prompt = () => (JSON.parse(readFileSync(at("lamp.provenance.json"), "utf-8")) as { prompt: string }).prompt;

    const first = await done(unit, "pva_generate_image", { sceneId: "lamp", prompt: "a lamp" });
    const second = await done(unit, "pva_generate_image", { sceneId: "lamp", prompt: "a lamp in the fog" });
    const lines = await step(second.id);
    // Its first line, then the prompt, as the run starts (ADR-0105). The picture was drawn the same by the fake, so the record alone changed: one line, beside the spend's and the run's.
    expect(lines.map(({ event, undo }) => [event.type, undo === null])).toEqual([["tool-run-started", true], ["file-changed", false], ["spend-reserved", true], ["spend-settled", true], ["file-changed", false], ["tool-run", true]]);
    expect(lines[3]!.event.data.note).toMatch(/does not give it back/);
    await undo(second.id, "undo_00000000-0000-4000-8000-000000000001");
    expect(prompt()).toBe("a lamp");
    await undo("undo_00000000-0000-4000-8000-000000000001", "undo_00000000-0000-4000-8000-000000000002");
    expect(prompt()).toBe("a lamp in the fog");
    await undo("undo_00000000-0000-4000-8000-000000000002", "undo_00000000-0000-4000-8000-000000000003");

    expect((await step(first.id)).map(({ event }) => event.type)).toEqual(["tool-run-started", "file-changed", "spend-reserved", "spend-settled", "file-changed", "file-changed", "tool-run"]);
    await undo(first.id, "undo_00000000-0000-4000-8000-000000000004");
    expect([existsSync(at("lamp.jpg")), existsSync(at("lamp.provenance.json"))]).toEqual([false, false]);
    const spent = (await gateway.app.inject({ method: "GET", url: `${unit}/journal?limit=100`, headers: operator })).json().events as Line[];
    expect(spent.filter((line) => line.type === "spend-released")).toEqual([]);
  });

  it("is of the run's unit in every item of a batch", async () => {
    expect(await run(EPISODE, "pva_generate_images", { images: [{ sceneId: "s4", prompt: "a", seed: 1, episode: "ep-two" }] }))
      .toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH", details: { problems: [{ path: "$.images[0].episode" }] } } });
    expect(sent).toEqual([]);
  });
});

describe("an episode whose spec a person sent back (ADR-0107)", () => {
  it("is not built by a person's run of a tool either: refused by the code and in the words of the status", async () => {
    const ref = { channel: "sample", series: "poetry", episode: "morning" };
    const unit = `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}`;
    const folder = join(library, ref.channel, "series", ref.series, "episodes", ref.episode);
    specEpisode(folder, ref);
    writeFileSync(join(folder, "pipeline.yaml"), "pipeline: series-production\n");
    decideSpec(folder, ref, "rejected", "Shorter.");
    const ended = await finished(unit, "pva_compose_video", {});
    expect(ended).toMatchObject({ state: "failed", error: expect.stringContaining("spec-sent-back"), result: { details: { code: "spec-sent-back", unit: "sample/poetry/morning", note: "Shorter." } } });
    const { data } = (await gateway.app.inject({ method: "GET", url: `${unit}/status`, headers: operator })).json();
    expect(ended.result!.details).toEqual(data.hold);
    expect(existsSync(join(folder, "output"))).toBe(false);
  });
});

describe("a sound a person makes", () => {
  it("is offered with the other tools that would hold the gateway, and those still left out are not", async () => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; kind: string }[] };
    const kinds = Object.fromEntries(tools.map(({ name, kind }) => [name, kind]));
    expect(kinds).toMatchObject({ pva_synthesize_sound: "sound", pva_stitch_video_clips: "video", pva_render_graphics: "image" });
    for (const name of ["pva_render_terminal", "pva_blender_create_scene"]) expect(kinds).not.toHaveProperty(name);
  });

  it.each([["an episode", EPISODE], ["a film", FILM]])("is made in a process of its own, and is in the unit and its history: %s", async (_what, unit) => {
    const { status, body } = await run(unit, "pva_synthesize_sound", { soundId: "gust", kind: "wind", durationSeconds: 0.5 });
    expect(status, JSON.stringify(body)).toBe(202);
    const made = await vi.waitFor(async () => {
      const now = (await gateway.app.inject({ method: "GET", url: `${unit}/tool-runs/${body.id}`, headers: operator })).json() as ToolRun;
      expect(now.state).not.toBe("running");
      return now;
    }, { timeout: 60_000, interval: 50 });
    expect([made.state, made.error]).toEqual(["completed", null]);
    const at = unit === FILM ? join(library, "tide") : episode;
    expect(readFileSync(join(at, "assets/sounds/gust.wav")).subarray(0, 4).toString()).toBe("RIFF");
    const lines = parseJournal(readFileSync(join(at, JOURNAL_RELATIVE_PATH), "utf-8")).filter((line) => line.correlationId === body.id);
    expect(lines.map(({ type, actor }) => [type, actor])).toEqual([["tool-run-started", "human"], ["file-changed", "human"], ["file-changed", "human"], ["tool-run", "human"]]);
    expect(lines[3]!.data).toMatchObject({ tool: "pva_synthesize_sound", outcome: "completed", files: 2 });
  }, 90_000);
});

describe.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("what a file is, asked by a person", () => {
  it.each([["an episode", EPISODE, () => episode], ["a film", FILM, () => join(library, "tide")]])("is offered, answers of a file of %s, and refuses one elsewhere and a playlist", async (_what, unit, folder) => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; readOnly: boolean }[] };
    expect(tools.find(({ name }) => name === "pva_probe_media")).toMatchObject({ readOnly: true });
    const sound = join(dir, "theirs $(date).wav");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", sound]);
    writeFileSync(join(folder(), "mine $(date).wav"), readFileSync(sound));
    writeFileSync(join(folder(), "list.m3u8"), `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${sound}\n#EXT-X-ENDLIST\n`);
    const answered = await run(unit, "pva_probe_media", { assetPath: "mine $(date).wav" });
    expect(answered).toMatchObject({ status: 200, body: { state: "completed", result: { details: { probe: { format: "wav", streams: [{ type: "audio" }] } } } } });
    for (const [assetPath, why] of [[sound, /escapes/], ["../../../../../../theirs $(date).wav", /escapes|suspicious/], ["list.m3u8", /a playlist/]] as const) {
      expect((await run(unit, "pva_probe_media", { assetPath })).body, assetPath).toMatchObject({ state: "failed", error: expect.stringMatching(why) });
    }
  });
});

/**
 * Whether anybody opens a pipe to read it, whenever that is: a process of its
 * own tries to open it to write without waiting, which the system refuses
 * (ENXIO) while nobody reads. Who does read waits for a writer, so none is
 * missed, and is let go by this one: a gateway that waited goes on, and the
 * test says so. No time is measured.
 */
function readersOf(pipe: string): { met(): Promise<boolean>; stop(): void } {
  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs");
    const look = () => {
      let fd;
      try { fd = fs.openSync(process.argv[1], fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); } catch (error) { if (error.code === "ENXIO") return; throw error; }
      fs.writeSync(1, "read");
      fs.closeSync(fd);
    };
    setInterval(look, 5);
    process.stdin.on("end", () => { look(); process.exit(0); }).resume();
  `, pipe], { stdio: ["pipe", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (data) => { said += String(data); });
  const over = new Promise<number | null>((resolve) => { child.on("close", resolve); });
  return {
    async met() {
      child.stdin.end();
      expect(await over, "who looks for readers ended well").toBe(0);
      return said !== "";
    },
    stop: () => { child.kill("SIGKILL"); },
  };
}

describe.skipIf(process.platform === "win32")("a pipe named where a file is asked for", () => {
  it.each([["an episode", EPISODE, () => episode], ["a film", FILM, () => join(library, "tide")]])("is refused, and the gateway goes on answering: %s", async (_what, unit, folder) => {
    const pipe = join(folder(), "pipe.wav");
    execFileSync("mkfifo", [pipe]);
    const readers = readersOf(pipe);
    try {
      const asked = finished(unit, "pva_analyze_audio", { path: "pipe.wav" });
      expect((await gateway.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
      expect(await asked).toMatchObject({ state: "failed", error: expect.stringMatching(/pipe\.wav is not a file/) });
      expect(await readers.met(), "the pipe was opened").toBe(false);
    } finally {
      readers.stop();
      rmSync(pipe);
    }
  }, 60_000);

  it("is said to be opened when it is", async () => {
    const pipe = join(dir, "read.wav");
    execFileSync("mkfifo", [pipe]);
    const readers = readersOf(pipe);
    try {
      expect(await readFile(pipe, "utf-8")).toBe("");
      expect(await readers.met()).toBe(true);
    } finally { readers.stop(); }
  }, 60_000);
});

/** Whether this FFmpeg reads a graph from a file, as @av/audio-edit asks it to (`-/filter_complex`, FFmpeg 7). */
const readsGraphs = (() => {
  const at = mkdtempSync(join(tmpdir(), "gw-graph-"));
  try {
    writeFileSync(join(at, "g"), "anullsrc=d=0.1[a]");
    return spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-/filter_complex", join(at, "g"), "-map", "[a]", "-f", "null", "-"]).status === 0;
  } finally { rmSync(at, { recursive: true, force: true }); }
})();

describe.skipIf(!readsGraphs)("a sound a person edits", () => {
  it.each([["an episode", EPISODE, () => episode], ["a film", FILM, () => join(library, "tide")]])("is made with its record and its peaks, in the unit and its history: %s", async (_what, unit, folder) => {
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", join(folder(), "tone..1.wav")]);
    const recipe = { output: { path: "assets/sounds/mix.wav" }, tracks: [{ id: "t", clips: [{ id: "a", source: { path: "tone..1.wav" }, at: 0 }] }] };
    const ended = await finished(unit, "pva_edit_audio", { recipe });
    expect([ended.state, ended.error]).toEqual(["completed", null]);
    expect(readdirSync(join(folder(), "assets/sounds")).filter((name) => name.startsWith("mix.")).sort()).toEqual(["mix.wav", "mix.wav.edit.json", "mix.wav.peaks.json"]);
    const lines = parseJournal(readFileSync(join(folder(), JOURNAL_RELATIVE_PATH), "utf-8")).filter((line) => line.correlationId === ended.id && line.type === "file-changed");
    expect(lines).toHaveLength(3);
  }, 60_000);
});

describe("a rig of an episode, published by a person as a form of a character", () => {
  const rig = rigGlb(BIPED);
  /** A rig of the episode by this name, and a character of it in the channel and in the film; each test has its own. */
  const given = (name: string, { posed }: { posed: boolean }) => {
    const models = join(episode, "assets/models");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, `${name}.glb`), rig);
    if (posed) {
      writeFileSync(join(models, `${name}.poses.png`), PNG);
      writeFileSync(join(models, `${name}.sheet.json`), JSON.stringify({ version: 1, rigFile: `${name}.glb`, rigSha256: createHash("sha256").update(rig).digest("hex"), rig: { edges: 45000, skeleton: "biped" }, poses: { sheet: `${name}.poses.png`, list: [] }, clips: [] }));
    }
    for (const owner of ["kitchen", "tide"]) createCharacter(library, [owner], { id: name, name: `${name} of ${owner}` });
    const records = () => ["kitchen", "tide"].map((of) => readFileSync(join(library, of, "characters", name, "character.yaml"), "utf-8"));
    return { release: { modelPath: `assets/models/${name}.glb`, character: name }, records, before: records() };
  };
  const formsOf = async (name: string) => (await gateway.app.inject({ url: "/api/channels/kitchen/characters", headers: operator })).json().characters.find((one: { id: string }) => one.id === name).forms;
  /** The one that is published, once for the tests that look at it. */
  let made: { release: object; records: () => string[]; before: string[]; first: Promise<any> } | undefined;
  const published = () => {
    if (!made) {
      const guide = given("guide", { posed: true });
      made = { ...guide, first: finished(EPISODE, "pva_release_model", guide.release) };
    }
    return made;
  };

  it("is refused another owner's character", async () => {
    const { release, records, before } = given("other", { posed: true });
    for (const character of ["tide/other", "kitchen/other"]) {
      const { status, body } = await run(EPISODE, "pva_release_model", { ...release, character });
      expect([status, body.error, body.details.problems[0].path]).toEqual([400, "BAD_PARAMS", "$.character"]);
    }
    expect(records()).toEqual(before);
  });

  it("is refused where it was never posed, and that is said", async () => {
    const { release, records, before } = given("unposed", { posed: false });
    const unposed = await finished(EPISODE, "pva_release_model", release);
    expect([unposed.state, JSON.stringify(unposed)]).toEqual(["failed", expect.stringContaining("the rig was never posed")]);
    expect(records()).toEqual(before);
  }, 60_000);

  it("is a release of the channel's character, and of no other", async () => {
    const { first, records, before } = published();
    expect((await first).state, JSON.stringify(await first)).toBe("completed");
    expect(await formsOf("guide")).toMatchObject([{ id: "rig", medium: "rig-3d", current: "v1", releases: [{ id: "v1", state: "there" }] }]);
    expect(records()[1]).toBe(before[1]);
  }, 60_000);

  it("is one release however often it is asked for", async () => {
    const { first, release } = published();
    await first;
    const again = await finished(EPISODE, "pva_release_model", release as Record<string, unknown>);
    expect([again.state, JSON.stringify(again)]).toEqual(["completed", expect.stringContaining("nothing was released again")]);
    expect((await formsOf("guide"))[0].releases).toHaveLength(1);
  }, 60_000);
});

describe("what a call would cost, asked first", () => {
  const ask = (params: Record<string, unknown>, unit = EPISODE) => run(unit, "pva_estimate_cost", params);

  it("is listed as a tool that only reads, and is answered at once", async () => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; readOnly: boolean }[] };
    expect(tools.find(({ name }) => name === "pva_estimate_cost")).toMatchObject({ kind: "read", readOnly: true });
    // The unit is not said: it is the address's, inside `params` too, where the picture's channel is needed.
    const { status, body } = await ask({ tool: "pva_generate_image", params: { model: "fal-ai/flux/dev" } });
    expect([status, body.state]).toEqual([200, "completed"]);
    expect(validateCostEstimate(body.result.details)).toEqual([]);
    expect(body.result.details).toMatchObject({ tool: "pva_generate_image", answer: "priced" });
    expect(body.params).toEqual({ tool: "pva_generate_image", params: { model: "fal-ai/flux/dev" } });
  });

  it("is what the same call then reserves", async () => {
    const params = { sceneId: "s5", prompt: "a boat", model: "fal-ai/flux/dev" };
    const { body } = await ask({ tool: "pva_generate_image", params });
    const before = journal().length;
    await done(EPISODE, "pva_generate_image", params);
    const reserved = journal().slice(before).find((line) => line.type === "spend-reserved")!;
    expect(reserved.data.estimate).toEqual(body.result.details.amount);
  });

  it("reads the unit of the address: its series says who draws", async () => {
    const pipeline = join(library, "kitchen", "series", "basics", "pipeline.yaml");
    writeFileSync(pipeline, "image:\n  provider: openai-codex\n");
    try {
      expect((await ask({ tool: "pva_generate_image" })).body.result.details).toMatchObject({ answer: "nothing", calls: [{ provider: "openai-codex" }] });
      expect((await ask({ tool: "pva_generate_image" }, FILM)).body.result.details).toMatchObject({ answer: "priced" });
    } finally {
      await rm(pipeline);
    }
  });

  it("writes, reserves and sends nothing: the one new line is the run's own", async () => {
    const files = tree();
    const lines = journal();
    const asked = [
      { tool: "pva_generate_image", params: { model: "fal-ai/flux/dev", seed: 3 } },
      { tool: "pva_generate_images", params: { images: [{ sceneId: "a" }, { sceneId: "b", aspectRatio: "1:1" }] } },
      { tool: "pva_generate_minimax_h3_video", params: { durationSeconds: 6 } },
      { tool: "pva_generate_wan_video", params: {} },
      { tool: "pva_generate_avatar_speech", params: { audioPath: "assets/none.wav" } },
      { tool: "pva_synthesize_speech", params: { provider: "elevenlabs", voiceId: "v", text: "hello" } },
      { tool: "pva_comfyui_run", params: { workflow: "w", inputs: { scene: "a" } } },
      { tool: "pva_edit_audio" },
    ];
    for (const params of asked) {
      const { status, body } = await ask(params);
      expect([params.tool, status, body.state, body.error]).toEqual([params.tool, 200, "completed", null]);
      expect(validateCostEstimate(body.result.details), params.tool).toEqual([]);
    }
    const journalFile = join(episode, JOURNAL_RELATIVE_PATH);
    const now = tree();
    expect({ ...now, [journalFile]: null }).toEqual({ ...files, [journalFile]: null });
    const added = journal().slice(lines.length);
    expect(added.map((line) => [line.type, line.data.tool, line.actor])).toEqual(asked.map(() => ["tool-run", "pva_estimate_cost", "human"]));
    expect(sent).toEqual([]);
    expect(elsewhere).toEqual([]);
  });

  it("is refused for another unit, for what the tool would refuse to be run with, and for a tool a person does not run", async () => {
    for (const [params, error, path] of [
      [{ tool: "pva_generate_image", params: { episode: "ep-two" } }, "UNIT_MISMATCH", "$.params.episode"],
      [{ tool: "pva_generate_images", params: { images: [{ episode: "ep-two" }] } }, "UNIT_MISMATCH", "$.params.images[0].episode"],
      [{ tool: "pva_generate_image", params: { modle: "x" } }, "BAD_PARAMS", "$.params.modle"],
      [{ tool: "pva_blender_create_scene" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_run_pipeline" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_nowhere" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_estimate_cost", params: { tool: "pva_generate_image" } }, "BAD_PARAMS", "$.tool"],
      [{}, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_generate_image", params: ["x"] }, "BAD_PARAMS", "$.params"],
    ] as const) {
      expect(await ask(params as unknown as Record<string, unknown>), JSON.stringify(params)).toMatchObject({ status: 400, body: { error, details: { problems: [{ path }] } } });
    }
    expect(await ask({ tool: "pva_compose_video" }, FILM)).toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH" } });
    // A value the tool would not take is an answer, and not a refusal of the question.
    expect((await ask({ tool: "pva_generate_image", params: { aspectRatio: "5:1" } })).body.result.details).toMatchObject({ answer: "would-be-refused" });
  });
});

describe.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("media found by what they show", () => {
  const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const picture = (file: string, colour: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${colour}:s=64x36`, "-frames:v", "1", file]);

  /** A picture held with its record, as the archive's tools leave one. */
  function hold(unit: string, name: string, colour: string): void {
    for (const folder of ["assets/images", "artifacts/provenance"]) mkdirSync(join(unit, folder), { recursive: true });
    const file = join(unit, "assets/images", `${name}.png`);
    picture(file, colour);
    const evidence = JSON.stringify({ id: name });
    writeFileSync(join(unit, "artifacts/provenance", `${sha256(evidence)}.json`), evidence);
    writeFileSync(join(unit, "assets/images", `${name}.source.json`), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "MediaProvenance",
      file: { path: `assets/images/${name}.png`, hash: `sha256:${sha256(readFileSync(file))}`, bytes: statSync(file).size, mime: "image/png", width: 64, height: 36 },
      provider: { id: "commons", label: "Commons" }, item: { id: name, title: `The ${name}`, landingUrl: "https://example.org/x", fileUrl: "https://example.org/x.png" },
      licence: { id: "CC0-1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/", attributionRequired: false, statement: "CC0" },
      attribution: `The ${name}`, retrievedAt: "2026-01-02T03:04:05Z", evidence: { path: `artifacts/provenance/${sha256(evidence)}.json`, hash: `sha256:${sha256(evidence)}` },
    }));
  }

  /** What `sergio meaning install` leaves, as a stand-in: a picture is its mean colour, and r, g and b name one. */
  function installModel(models: string): void {
    const { packages: [{ version }] } = JSON.parse(readFileSync(join(ROOT, "packages/media-index/runtime-pins.json"), "utf-8"));
    const runtime = join(models, `onnxruntime-${version}-${process.platform}-${process.arch}`);
    mkdirSync(join(runtime, "node_modules/onnxruntime-node"), { recursive: true });
    writeFileSync(join(runtime, "runtime.json"), "{}");
    writeFileSync(join(runtime, "node_modules/onnxruntime-node/index.js"), `
      exports.Tensor = class { constructor(type, data, dims) { Object.assign(this, { data, dims }); } };
      exports.InferenceSession = { create: async (file) => ({ inputNames: ["input_ids"], release: async () => {}, run: async (feeds) => {
        const { data, dims } = Object.values(feeds)[0], each = data.length / dims[0], out = new Float32Array(dims[0] * 3);
        for (let k = 0; k < dims[0]; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = file.endsWith("v.onnx") ? data[k * each + c * each / 3] + 1.1 : Number(data[k * each]) === 3 + c ? 1 : 0.1;
        return { pooler_output: { data: out } };
      } }) };`);
    const dir = join(models, "siglip2-base-patch16-224");
    mkdirSync(dir);
    const files = Object.entries({
      vision: ["v.onnx", "v"], text: ["t.onnx", "t"],
      tokenizer: ["tokenizer.json", JSON.stringify({ version: "1.0", added_tokens: [], normalizer: null, pre_tokenizer: null, post_processor: null, decoder: null, model: { type: "BPE", unk_token: "<unk>", fuse_unk: true, byte_fallback: false, vocab: { "<pad>": 0, "<eos>": 1, "<unk>": 2, r: 3, g: 4, b: 5 }, merges: [] } })],
    }).map(([part, [name, body]]) => {
      writeFileSync(join(dir, name!), body!);
      return [part, { name, path: name, bytes: body!.length, sha256: sha256(body!) }];
    });
    writeFileSync(join(dir, "model.json"), JSON.stringify({ format: 1, name: "stand-in", id: "stand-in@1", repository: "", revision: "", licence: "apache-2.0", dimension: 3, side: 8, tokens: 4, files: Object.fromEntries(files), installedAt: "" }));
  }

  const index = async (unit: string) => {
    const ran = await done(unit, "pva_index_media_meaning", {});
    expect([ran.state, ran.error], JSON.stringify(ran)).toEqual(["completed", null]);
    const details = (ran.result as { details: any }).details;
    expect(validateMeaningAnswer("MediaIndexRefreshed", details)).toEqual([]);
    return details;
  };
  const find = async (unit: string, tool: string, params: Record<string, unknown>) => {
    const ran = await done(unit, tool, params);
    expect([ran.state, ran.error], JSON.stringify(ran)).toEqual(["completed", null]);
    const details = (ran.result as { details: any }).details;
    expect(validateMeaningAnswer(tool === "pva_pick_different_media" ? "MediaPicked" : "MediaFound", details)).toEqual([]);
    return details;
  };

  beforeAll(async () => {
    const models = join(dir, "models");
    installModel(models);
    vi.stubEnv("SERGIO_MODELS_DIR", models);
    hold(episode, "rose", "red");
    hold(join(library, "kitchen/series/basics/episodes/ep-two"), "sky", "blue");
    picture(join(dir, "wood.png"), "lime");
    picture(join(dir, "sea.png"), "blue");
    for (const [name, scene] of [["wood", "010-wood"], ["sea", "020-shore"]] as const) await ingestFootage(library, "tide", join(dir, `${name}.png`), { scene });
    expect(await index(EPISODE)).toMatchObject({ project: "kitchen", unit: "kitchen/basics/ep-one", items: 2, inUnit: 1, problems: [] });
    expect(await index(FILM)).toMatchObject({ project: "tide", items: 2, problems: [] });
  }, 60_000);

  it("answers an episode with its own and its channel's, and says which it has", async () => {
    const found = await find(EPISODE, "pva_find_by_meaning", { description: "b", wordsWeight: 0 });
    expect(found).toMatchObject({ project: "kitchen", unit: "kitchen/basics/ep-one" });
    expect(found.hits.map(({ media }: any) => [media.title, media.inUnit])).toEqual([["The sky", false], ["The rose", true]]);
    const ids = found.hits.map(({ media }: any) => media.id);
    expect((await find(EPISODE, "pva_find_similar_media", { id: ids[0] })).hits.map(({ media }: any) => media.id)).toEqual([ids[1]]);
    expect((await find(EPISODE, "pva_pick_different_media", { ids, keep: 2 })).picks).toHaveLength(2);
  });

  it("answers a film on the film itself, a scene looked for by its own name", async () => {
    const found = await find(FILM, "pva_find_by_meaning", { description: "b", wordsWeight: 0 });
    expect(found.unit).toBe("tide/_/_");
    expect(found.hits.map(({ media }: any) => media.title)).toEqual(["sea.png", "wood.png"]);
    expect((await find(FILM, "pva_find_by_meaning", { description: "b", forScene: "010-wood" })).hits.map(({ media }: any) => media.title)).toEqual(["wood.png"]);
  });

  it("is refused another unit, in the making of the index too", async () => {
    expect(await run(EPISODE, "pva_find_by_meaning", { description: "b", episode: "ep-two" })).toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH" } });
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string }[] };
    expect(tools.map(({ name }) => name).filter((name) => /meaning|similar|different/.test(name))).toEqual(["pva_index_media_meaning", "pva_find_by_meaning", "pva_find_similar_media", "pva_pick_different_media"]);
    expect(await run(EPISODE, "pva_index_media_meaning", { episode: "ep-two" })).toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH" } });
  });

  it("keeps the index out of what is the unit's: its files, its listing, its history and its journal", async () => {
    // Made again whole, it changes no file of a unit and keeps none (ADR-0088): but its cache, only the run's own line.
    const outside = () => Object.fromEntries(Object.entries(tree()).filter(([file]) => !file.includes("media-index")));
    for (const [unit, folder] of [[EPISODE, "kitchen"], [FILM, "tide"]] as const) {
      await rm(join(library, folder, ".cache/media-index"), { recursive: true });
      const [before, lines] = [outside(), journal().length];
      expect(await index(unit)).toMatchObject({ items: 2, embedded: 2 });
      const after = outside();
      expect([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]).map((file) => file.endsWith(JOURNAL_RELATIVE_PATH))).toEqual([true]);
      if (unit === EPISODE) expect(journal().slice(lines).map(({ type, data }) => [type, (data as { files?: number }).files ?? 0])).toEqual([["tool-run", 0]]);
    }
    for (const [level, folder] of [["/api/channels/kitchen", "kitchen"], ["/api/channels/tide", "tide"]] as const) {
      const listed = async (query: string) => (await gateway.app.inject({ method: "GET", url: `${level}/files?recursive=true${query}`, headers: operator })).body;
      const shown = await listed("");
      expect(shown).toContain('"entries"');
      expect(shown).not.toMatch(/\.cache|media-index|writer\.lock/);
      const places = readdirSync(join(library, folder), { recursive: true, encoding: "utf-8" }).map((path) => path.replaceAll("\\", "/"));
      // Its files are where they are looked for, and no lock of it is left.
      expect(places.filter((path) => path.includes("media-index")).sort()).toEqual([".cache/media-index", ".cache/media-index/index.json", ".cache/media-index/rows.1.jsonl", ".cache/media-index/vectors.1.f32"]);
    }
    const about = journal().filter((line) => JSON.stringify(line).includes("meaning"));
    expect(new Set(about.map((line) => line.type))).toEqual(new Set(["tool-run"]));
  });

  it("ends the model's process when the gateway stops", async () => {
    await find(EPISODE, "pva_find_by_meaning", { description: "b" });
    // Whichever children this process has, by the argument the model's is started with.
    const children = () => execFileSync("ps", ["-o", "pid=,ppid=,stat=,args=", "-A"], { encoding: "utf-8" }).split("\n").map((line) => line.trim().split(/\s+/))
      .filter(([, parent, state, ...args]) => parent === String(process.pid) && !state!.startsWith("Z") && args.includes("media-index-model")).map(([pid]) => pid);
    expect(children()).toHaveLength(1);
    await gateway.stop();
    expect(children()).toEqual([]);
  });
});
