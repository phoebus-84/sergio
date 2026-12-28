// The sections of an episode through the gateway (ADR-0117): where each
// stands, by the route; which changed, on the stream; and no route of files
// writes what one was made from.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { EPISODE_SECTIONS_ROUTES, validateEpisodeSections } from "@studio/contracts/src/episode-sections.mjs";
import { markCache } from "@studio/contracts/src/cache-mark.mjs";
import { SECTIONS_HELD, sectionsHold } from "@studio/contracts/src/engine-records.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { writeEditTimeline } from "@studio/episode";
import { editSpec, specEpisode } from "@studio/episode/testing";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { createEvent, EventBus, type GatewayEvent } from "../src/events/bus.js";
import { ProductionWatch } from "../src/events/production-watch.js";
import { registerEditorRoutes } from "../src/routes/editor.js";
import { registerMediaRoutes } from "../src/routes/media.js";
import { MediaMeasures } from "../src/workspace/media-measures.js";
import { MediaProxies } from "../src/workspace/media-proxies.js";
import { registerSectionRoutes } from "../src/routes/sections.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

/** How often the sections of an episode are read, which compiles it. */
const reads = vi.hoisted(() => ({ times: 0, last: Promise.resolve() as Promise<unknown> }));
vi.mock("@studio/episode", async (importOriginal) => {
  const episode = await importOriginal<typeof import("@studio/episode")>();
  return { ...episode, readSections: (...asked: Parameters<typeof episode.readSections>) => {
    reads.times += 1;
    const read = episode.readSections(...asked);
    reads.last = read;
    return read;
  } };
});

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const EPISODE = "/api/channels/sample/series/poetry/episodes/morning";
const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let app: FastifyInstance;
let proxies: MediaProxies;
const dir = () => join(root, "sample", "series", "poetry", "episodes", "morning");
const put = (name: string, content: string) => {
  mkdirSync(dirname(join(dir(), name)), { recursive: true });
  writeFileSync(join(dir(), name), content);
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "gw-sections-"));
  specEpisode(dir(), REF);
  app = Fastify();
  app.decorateRequest("principal", "operator");
  registerErrorHandler(app, { libraryRoots: [root] });
  proxies = new MediaProxies();
  registerEditorRoutes(app, { root });
  registerMediaRoutes(app, { root, measures: new MediaMeasures({ root }), proxies });
  registerSectionRoutes(app, { root });
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: UNIT });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  await proxies.stop();
  rmSync(root, { recursive: true, force: true });
});

const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  return { status: res.statusCode, body: res.json() };
};

it("answers the sections of an episode and where each stands, and writes nothing", async () => {
  expect(Object.keys(EPISODE_SECTIONS_ROUTES)).toEqual([`GET ${UNIT}/sections`]);
  const files = readdirSync(root, { recursive: true }).sort();
  const { status, body } = await get(`${EPISODE}/sections`);
  expect(status).toBe(200);
  expect(validateEpisodeSections("EpisodeSections", body)).toEqual([]);
  expect(body).toMatchObject({ unit: "sample/poetry/morning", fps: 30, durationInFrames: 324, sections: [{ id: "poem", title: "Morning", state: "missing", file: null }] });
  expect(readdirSync(root, { recursive: true }).sort()).toEqual(files);
  // A clip of its cut cites the file it is to have.
  expect(body.sections[0].citedByCut).toBe(false);
  put("artifacts/cut.json", JSON.stringify({ tracks: [{ clips: [{ source: { path: "output/sections/poem.mp4" } }] }] }));
  const cited = (await get(`${EPISODE}/sections`)).body;
  expect([validateEpisodeSections("EpisodeSections", cited), cited.sections[0].citedByCut]).toEqual([[], true]);
  rmSync(join(dir(), "artifacts", "cut.json"));
  // A file nobody's record speaks for is not current; nor is anything while the episode cannot be compiled.
  put("output/sections/poem.mp4", "a file");
  expect((await get(`${EPISODE}/sections`)).body.sections).toMatchObject([{ state: "stale", reasons: [{ code: "record" }], file: { path: "output/sections/poem.mp4", bytes: 6, by: null } }]);
  rmSync(join(dir(), "assets", "images", "cat.png"));
  const broken = await get(`${EPISODE}/sections`);
  expect(validateEpisodeSections("EpisodeSections", broken.body)).toEqual([]);
  expect(broken.body).toMatchObject({ fps: null, problems: [{ code: "missing-asset" }], sections: [{ id: "poem", state: "stale", from: null }] });
});

it("a section's file is read as any file of the episode: whole, in part, and measured with its light copies; its record stays the engine's", async () => {
  mkdirSync(join(dir(), "output", "sections"), { recursive: true });
  const file = join(dir(), "output", "sections", "poem.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=64x36:r=30:d=1", "-pix_fmt", "yuv420p", file]);
  const bytes = readFileSync(file);
  const served = await app.inject({ method: "GET", url: `${EPISODE}/file/output/sections/poem.mp4` });
  expect([served.statusCode, served.rawPayload.equals(bytes)]).toEqual([200, true]);
  const part = await app.inject({ method: "GET", url: `${EPISODE}/file/output/sections/poem.mp4`, headers: { range: "bytes=4-7" } });
  expect([part.statusCode, part.body]).toEqual([206, "ftyp"]);
  const measured = await get(`${EPISODE}/media/output/sections/poem.mp4`);
  expect(measured).toMatchObject({ status: 200, body: { kind: "film", width: 64, height: 36, fps: 30, durationSeconds: 1, hasSound: false } });
  expect((await app.inject({ method: "GET", url: measured.body.posterUrl })).statusCode).toBe(200);
  expect([200, 202]).toContain((await get(`${EPISODE}/media/output/sections/poem.mp4?part=proxy`)).status);
});

it("refuses what is no episode, in the one shape", async () => {
  mkdirSync(join(root, "tide"), { recursive: true });
  writeFileSync(join(root, "tide", "film.yaml"), "title: Tide\n");
  for (const [url, status, error] of [
    ["/api/channels/sample/series/poetry/episodes/evening/sections", 404, "UNIT_NOT_FOUND"],
    ["/api/channels/sample/series/poetry/episodes/..%2Fx/sections", 400, "BAD_REQUEST"],
    ["/api/channels/tide/series/_/episodes/_/sections", 409, "NOT_AN_EPISODE"],
  ] as const) {
    const refused = await get(url);
    expect([refused.status, refused.body.error], url).toEqual([status, error]);
    expect(validateGatewayError(refused.body)).toEqual([]);
  }
});

it("no route of files writes, moves onto, or deletes the record of what a section's file was made from", async () => {
  put(".cut/sections/poem~0123456789abcdef.json", "{}");
  put("mine.json", "{}");
  const record = ".cut/sections/poem~0123456789abcdef.json";
  const fresh = ".cut/sections/poem~fedcba9876543210.json";
  for (const [method, url, payload] of [
    ["PUT", `${EPISODE}/files`, { path: record, content: "{\"forged\":true}" }],
    ["PUT", `${EPISODE}/files`, { path: fresh, content: "{}" }],
    ["POST", `${EPISODE}/files`, { path: fresh, type: "file" }],
    ["DELETE", `${EPISODE}/files?path=${encodeURIComponent(record)}`, undefined],
    ["DELETE", `${EPISODE}/files?path=.cut/sections&recursive=true`, undefined],
    ["POST", `${EPISODE}/move`, { from: "mine.json", to: fresh }],
    ["POST", `${EPISODE}/move`, { from: record, to: "record.json" }],
  ] as const) {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect([res.statusCode, res.json().error, res.json().details?.record], `${method} ${url}: ${res.body}`).toEqual([403, "ENGINE_RECORD", "sections"]);
  }
  expect(readFileSync(join(dir(), record), "utf-8")).toBe("{}");
  expect(existsSync(join(dir(), "mine.json"))).toBe(true);
});

describe("sections.changed", () => {
  let bus: EventBus;
  let watch: ProductionWatch;
  const said: GatewayEvent[] = [];
  const of = (name: string) => `sample/series/poetry/episodes/morning/${name}`;
  const changed = (path: string) => bus.publish(createEvent("workspace", "file-changed", { path, absolute: join(root, path), change: "written", entry: "file" }));
  const heard = async (count: number) => { await vi.waitFor(() => expect(said).toHaveLength(count), { timeout: 30_000 }); return said.at(-1)!.data; };

  beforeEach(() => {
    said.length = 0;
    bus = new EventBus();
    bus.subscribe({ channels: ["pipeline"], send: (event) => { if (event.type === "sections.changed") said.push(event); }, isAlive: () => true });
    watch = new ProductionWatch({ bus, root }).start();
  });
  afterEach(() => watch.close());

  it("says those that are not as they were last said, whoever changed what, and nothing when none is", async () => {
    // Nothing was ever rendered: the episode is not compiled for a file that changes.
    changed(of("episode-spec.json"));
    put("output/sections/poem.mp4", "a file");
    changed(of("output/sections/poem.mp4"));
    expect(await heard(1)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "poem", state: "stale", rendering: false }] });
    expect(validateGatewayEvent(said[0])).toEqual([]);
    // Another change that leaves it as it was said, a file that is none of it, and one that goes.
    editSpec(dir(), (spec) => { spec.data.title = "Another"; });
    changed(of("episode-spec.json"));
    changed(of("output/render-1.mp4"));
    changed("sample/channel.json");
    rmSync(join(dir(), "output", "sections", "poem.mp4"));
    changed(of("output/sections/poem.mp4"));
    expect(await heard(2)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "poem", state: "missing", rendering: false }] });
  });

  it("says that one is being made, and that it is no more, though where it stands is as it was", async () => {
    put("output/sections/poem.mp4", "a file");
    changed(of("output/sections/poem.mp4"));
    expect(await heard(1)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "poem", state: "stale", rendering: false }] });
    const attempt = ".cut/sections/poem~attempt.json";
    await markCache(root, dir()); // as a render does before it says that it began
    await withNameHeld(root, sectionsHold(realpathSync(dir())), async () => {
      put(attempt, JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionAttempt", section: "poem", startedAt: new Date().toISOString(), by: { origin: "agent", run: "r" }, pid: process.pid, host: "here", makes: "sha256:0", failed: null }));
      changed(of(attempt));
      expect(await heard(2)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "poem", state: "stale", rendering: true }] });
    }, () => new Error("held"), SECTIONS_HELD);
    rmSync(join(dir(), attempt));
    changed(of(attempt));
    expect(await heard(3)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "poem", state: "stale", rendering: false }] });
  });

  it("names the one that changed, and not the others", async () => {
    writeEditTimeline(dir(), { episodeRef: REF });
    const file = join(dir(), "artifacts", "edit-timeline.json");
    const doc = JSON.parse(readFileSync(file, "utf-8"));
    doc.sections = [{ id: "first", from: 0, duration: 100 }, { id: "second", from: 100, duration: doc.durationInFrames - 100 }];
    writeFileSync(file, JSON.stringify(doc));
    put("output/sections/first.mp4", "a file");
    changed(of("output/sections/first.mp4"));
    expect(await heard(1)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "first", state: "stale", rendering: false }, { id: "second", state: "missing", rendering: false }] });
    put("output/sections/second.mp4", "a file");
    changed(of("output/sections/second.mp4"));
    expect(await heard(2)).toEqual({ unit: "sample/poetry/morning", sections: [{ id: "second", state: "stale", rendering: false }] });
  });

  it("are not read again for an edit of the episode's cut, however many; and are for what they are drawn from", async () => {
    put("output/sections/poem.mp4", "a file");
    changed(of("output/sections/poem.mp4"));
    await heard(1);
    const over = async () => { await reads.last; await new Promise((done) => setImmediate(done)); };
    await over();
    reads.times = 0;
    for (let revision = 1; revision <= 20; revision += 1) {
      put("artifacts/cut.json", JSON.stringify({ revision, tracks: [] }));
      for (const file of ["artifacts/cut.json.lock", "artifacts/cut.json", "artifacts/cut-record.json"]) changed(of(file));
    }
    expect(reads.times).toBe(0);
    // Read as the change is heard, once for each file they are drawn from, when none is being read.
    for (const [n, file] of ["artifacts/edit-timeline.json", "assets/images/cat.png", "episode-spec.json"].entries()) {
      changed(of(file));
      expect(reads.times, file).toBe(n + 1);
      await over();
      expect(reads.times, `${file}, once it is over`).toBe(n + 1);
    }
    // The cut's are those three where they are, and no other whose name ends as theirs: one elsewhere is no file of the cut's nor of the sections', and starts nothing.
    reads.times = 0;
    const names = ["cut.json", "cut-record.json", "cut.json.lock"];
    for (const name of names) for (const at of ["", "notes/", "drafts/artifacts/", "my-"]) changed(of(`${at}${name}`));
    expect(reads.times).toBe(0);
    for (const [n, file] of names.flatMap((name) => [`artifacts/my-${name}`, `assets/artifacts/${name}`]).entries()) {
      changed(of(file));
      expect(reads.times, file).toBe(n + 1);
      await over();
    }
  });
});
