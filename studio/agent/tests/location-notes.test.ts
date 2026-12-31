// The notes that a film's set left of its jobs in its own `jobs/`, before they were
// noted beside the places (ADR-0138): each is taken over for the job it names, and
// nothing it holds has anything sent. Against the fake Atlas (location-tools.test.ts).

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AtlasClient, FAKE_API_ROOT, FakeAtlas, NoopSleeper } from "@av/worldlabs-atlas";
import { releaseSpend, reserveSpend, toMicros } from "@studio/contracts/src/budget.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { ATLAS_SETTINGS_RELATIVE, LOCATION_SETS_TOOL, LOCATION_SET_TOOL, registerLocationTools } from "../src/location-tools.js";

const FILM = "night-shift";
const WHERE = { film: FILM, location: "yard", set: "a" };
const PICTURES = ["gate", "wall"].map((name) => `locations/yard/photos/${name}.png`);
const saved = process.env.AVG_LIBRARY_ROOT;
let root: string;
let filmDir: string;
let note: string;

/** The tools on an Atlas of its own, which knows of no job. */
function atlas(looksUntilDone = 1) {
  const fake = new FakeAtlas({ looksUntilDone });
  const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<unknown> }>();
  registerLocationTools({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never, {
    client: ({ onEvent }) => new AtlasClient({
      config: { apiKey: "wl_live_test_key", baseUrl: FAKE_API_ROOT, maxRetries: 0 }, transport: fake.transport, fetchBytes: fake.fetchBytes, sleeper: new NoopSleeper(), random: () => 0.5, ...(onEvent ? { onEvent } : {}),
    }),
  });
  const run = (tool: string, params: Record<string, unknown>) => tools.get(tool)!.execute("call", { ...WHERE, ...params }, undefined, undefined, {});
  return { fake, run, sent: () => fake.requests.filter((request) => request.method !== "GET").map((request) => request.path) };
}
/** A job of the pose under way, as the tools noted one before: in the set, with its request, and nothing beside the places. */
const notedBefore = async (run: ReturnType<typeof atlas>["run"]) => {
  await expect(run(LOCATION_SET_TOOL, { pictures: PICTURES })).rejects.toThrow("did not finish within 60s");
  const jobs = join(filmDir, ".place-jobs");
  const now = JSON.parse(readFileSync(join(jobs, "yard/a/pose.json"), "utf-8"));
  rmSync(jobs, { recursive: true });
  const old = { step: "pose", task: now.task, operationId: now.operationId, asked: now.asked, reserveId: now.reserveId, submittedAt: now.startedAt, price: now.price, request: { frames: [] } };
  mkdirSync(join(note, ".."), { recursive: true });
  writeFileSync(note, JSON.stringify(old));
  return old;
};
const lines = (type: string) => parseJournal(readFileSync(join(filmDir, JOURNAL_RELATIVE_PATH), "utf-8")).filter((event) => event.type === type).length;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "location-notes-"));
  filmDir = join(root, FILM);
  note = join(filmDir, "locations/yard/sets/a/jobs/pose.json");
  for (const dir of ["journal", "locations/yard/photos"]) mkdirSync(join(filmDir, dir), { recursive: true });
  writeFileSync(join(filmDir, "film.yaml"), "title: Night Shift\n");
  for (const picture of PICTURES) {
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12);
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(720, 20);
    writeFileSync(join(filmDir, picture), Buffer.concat([png, Buffer.from(picture)]));
  }
  mkdirSync(join(root, ".render"));
  writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), JSON.stringify({ plan: "paid", credits: { images2PosedRGBD: 100 }, maxWaitMinutes: 1 }));
  process.env.AVG_LIBRARY_ROOT = root;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

it("whatever a job's note holds, nothing is sent for it and nothing is reserved", async () => {
  const pose = { pictures: PICTURES };
  // One the tool wrote itself: its job outlasts the wait.
  const first = atlas(50);
  const real: Record<string, unknown> & { request: object; price: object } = await notedBefore(first.run);
  expect(first.sent().filter((path) => path.includes("/tasks:"))).toHaveLength(1);
  // A reservation given back, and one of another step's, still open.
  const reserve = async (purpose: string) => {
    const open = await reserveSpend(filmDir, { episode: { channel: FILM, series: "_", episode: "_" }, capability: "world.mesh", provider: "worldlabs-atlas", profile: "a mesh", purpose, estimate: { currency: "USD", micros: toMicros(1) } });
    if (!open.ok) throw new Error(open.reason);
    return open.reserveId;
  };
  const released = await reserve("given back");
  await releaseSpend(filmDir, { episode: { channel: FILM, series: "_", episode: "_" }, reserveId: released, reason: "not sent" });
  const anothers = await reserve("another step's");
  const events = lines("spend-reserved");
  const without = (...names: string[]) => Object.fromEntries(Object.entries(real).filter(([name]) => !names.includes(name)));
  const notes: Record<string, unknown> = {
    "as it was written": real,
    ...Object.fromEntries([null, "", " ", 0, "nowhere", "../assets", [], {}].map((operationId) => [`of the operation ${JSON.stringify(operationId)}`, { ...real, operationId }])),
    "of no operation": without("operationId"),
    "of no operation and no reservation, with a request of its own": { ...without("operationId", "reserveId"), request: { ...real.request, chosen: true } },
    "of a null operation, no reservation, and a request of its own": { ...without("reserveId"), operationId: null, request: { posedFrames: [], refine: true } },
    ...Object.fromEntries(["atlasGenerate", "splats2Mesh", "nothing"].flatMap((task) => [
      [`of the task ${task}`, { ...real, task }], [`of the task ${task} and no operation`, { ...real, operationId: null, task, request: { chosen: true }, price: { ...real.price, usd: 0 } }],
    ])),
    ...Object.fromEntries([["given back", released], ["of another step's", anothers]].flatMap(([whose, reserveId]) => [
      [`of a reservation ${whose}`, { ...real, reserveId }], [`of a reservation ${whose} and no operation`, { ...real, reserveId, operationId: null, request: { chosen: true } }],
    ])),
    "of a reservation that is not there": { ...real, reserveId: "nowhere", operationId: null },
    "of nothing but what was asked": { asked: real.asked },
    "asked for something else": { ...real, asked: "0".repeat(64) },
    "that is empty": {}, "that is a list": [], "that is null": null, "that is a number": 5,
  };
  const texts = { ...Object.fromEntries(Object.entries(notes).map(([what, value]) => [what, JSON.stringify(value)])), "with nothing in it": "", "that is no JSON": "{ operationId: " };
  for (const [what, text] of Object.entries(texts)) {
    const { run, sent, fake } = atlas();
    rmSync(join(filmDir, ".place-jobs"), { recursive: true, force: true });
    mkdirSync(join(note, ".."), { recursive: true });
    writeFileSync(note, text);
    for (const [tool, params] of [[LOCATION_SET_TOOL, pose], [LOCATION_SETS_TOOL, {}]] as const) {
      await askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => run(tool, params))).catch(() => undefined);
    }
    expect(sent(), `a note ${what}`).toEqual([]);
    expect(fake.submitted("images2PosedRGBD"), what).toEqual([]);
    expect(lines("spend-reserved"), `a note ${what}`).toBe(events);
    expect(existsSync(join(filmDir, "locations/yard/sets/a/posed.json")), what).toBe(false);
  }
});

it("a job that is there and ended is collected by its note, whatever else the note says, and no job is asked for or reserved", async () => {
  const pose = { pictures: PICTURES };
  const { fake, run, sent } = atlas(8);
  const real = await notedBefore(run);
  const jobs = () => sent().filter((path) => path.includes("/tasks:")).length;
  const [before, reserved] = [jobs(), lines("spend-reserved")];
  writeFileSync(note, JSON.stringify({ ...real, request: { chosen: true }, reserveId: undefined }));
  await askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => run(LOCATION_SET_TOOL, pose)));
  expect([jobs(), lines("spend-reserved"), fake.submitted("images2PosedRGBD").length]).toEqual([before, reserved, 1]);
  expect(existsSync(note)).toBe(false);
});
