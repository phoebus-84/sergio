// A Pi the gateway starts hears the gateway's events, and acts on its unit's alone.
//
// The gateway gives it its bare address (AVG_GATEWAY_URL), which every request is
// made to, and the events are at its `/ws`: the studio's extension connected to
// the bare one, was refused (HTTP 401), and no review ever reached a Pi started
// from the studio. Heard, the stream is one for every Pi, and a turn is paid: a
// review of one unit is a turn of that unit's Pi, and of no other.
//
// The gateway is a real one on loopback, and starts each process itself; that
// process runs the extension's own code (support/events-pi.ts), and no model.

import { afterAll, beforeAll, expect, it } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { createEvent, type GatewayEvent } from "../src/events/bus.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../../agent/src/workspace-authoring.js";
import { heardFile } from "./support/heard-file.js";

const TOKEN = "made-up-agent-token";
/** Two episodes whose last part is the same, and a film's shot. */
const A = "harbour/tides/first";
const B = "harbour/storms/first";
const SHOT = "tide/010-shore/010-sky";
const UNITS = [A, B, SHOT];
const LONG = 120_000;

let top: string;
let library: string;
let base: string;
let person: string;
let gateway: GatewayInstance;
let manager: PiProcessManager;

type Line = { status?: string; notice?: string; turn?: string; said?: string; wrote?: number[] };
/** What the stand-in of a unit wrote, whole lines only. */
function heard(unit: string): Line[] {
  const [channel, series, episode] = unit.split("/") as [string, string, string];
  const file = heardFile(top, episodePath(library, channel, series, episode));
  return existsSync(file) ? readFileSync(file, "utf-8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as Line) : [];
}
/** The first line of a unit's that is `wanted`, however long it takes to be written: the test's own bound is the only one. */
async function first(unit: string, wanted: (line: Line) => boolean): Promise<Line> {
  for (;;) {
    const found = heard(unit).find(wanted);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const publish = (event: GatewayEvent) => gateway.events.bus.publish(event);

let marks = 0;
/**
 * The turns asked of each unit's stand-in by what `act` did. Events come in the
 * order they were sent: once each stand-in has said the end of a stage of its
 * own unit, sent after, it has heard all there was before it.
 */
async function turnsOf(act: () => unknown): Promise<Record<string, string[]>> {
  const before = UNITS.map((unit) => heard(unit).length);
  await act();
  const mark = `mark-${++marks}`;
  for (const unit of UNITS) publish(createEvent("pipeline", "stage.completed", { unit, stageId: mark }, unit.split("/")[2]!));
  for (const unit of UNITS) await first(unit, (line) => line.said === `Stage "${mark}" completed`);
  return Object.fromEntries(UNITS.map((unit, i) => [unit, heard(unit).slice(before[i]).flatMap((line) => line.turn ?? [])]));
}
const counts = (turns: Record<string, string[]>) => UNITS.map((unit) => turns[unit]!.length);

/** A person's request about the reviews of a unit. */
async function review(unit: string, body: object, thread?: string): Promise<string> {
  const [channel, series, episode] = unit.split("/");
  const answer = await fetch(`${base}/api/channels/${channel}/series/${series}/episodes/${episode}/reviews${thread ? `/${thread}/messages` : ""}`, {
    method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(answer.status).toBe(201);
  return ((await answer.json()) as { id: string }).id;
}

beforeAll(async () => {
  top = mkdtempSync(join(tmpdir(), "pi-events-"));
  library = join(top, "library");
  mkdirSync(library);
  const text = { title: "T", description: "D" };
  await createChannelWorkspace({ slug: "harbour", ...text }, library);
  for (const series of ["tides", "storms"]) {
    await createSeriesWorkspace({ channel: "harbour", slug: series, ...text }, library);
    await createEpisodeWorkspace({ channel: "harbour", series, slug: "first", ...text }, library);
  }
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });

  const pi = join(top, "pi");
  const script = fileURLToPath(new URL("./support/events-pi.ts", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  writeFileSync(pi, `#!/bin/sh\n[ "$1" = --version ] && echo 0.84.2 && exit\nexec "${process.execPath}" --import "${tsx}" "${script}" "${top}" "$@"\n`, { mode: 0o755 });

  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.logging.level = "error";
  gateway = await createGateway(config, TOKEN, undefined, {
    // What the gateway hands its manager; only which Pi it starts is this test's.
    agent: (context) => (manager = new PiProcessManager({ ...context, piCommand: pi, agentExtension: "" })),
  });
  base = await gateway.start();
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
  for (const unit of UNITS) await manager.session(unit);
}, LONG);
afterAll(async () => {
  await gateway?.stop();
  rmSync(top, { recursive: true, force: true });
});

it("connects with what the gateway gives it, and tells nobody of a problem", async () => {
  for (const unit of UNITS) {
    expect(await first(unit, (line) => line.status !== undefined && line.status !== "gateway: connecting"), unit).toEqual({ status: "gateway: connected" });
    expect(heard(unit).filter((line) => line.notice !== undefined)).toEqual([]);
  }
}, LONG);

it("a person's thread and their reply are one turn each, of that unit's Pi alone", async () => {
  let thread = "";
  const opened = await turnsOf(async () => { thread = await review(A, { anchor: "scene-2", body: "Too long." }); });
  expect(counts(opened)).toEqual([1, 0, 0]);
  expect(opened[A]![0]).toContain('New review thread on "scene-2"');
  const replied = await turnsOf(() => review(A, { author: "operator", body: "Still too long." }, thread));
  expect(counts(replied)).toEqual([1, 0, 0]);
  expect(replied[A]![0]).toContain("New operator comment");
  expect(counts(await turnsOf(() => review(B, { anchor: "scene-1", body: "Too short." })))).toEqual([0, 1, 0]);
  expect(counts(await turnsOf(() => review(SHOT, { anchor: "frame-1", body: "Too dark." })))).toEqual([0, 0, 1]);
}, LONG);

it("fifty comments are fifty turns", async () => {
  const turns = await turnsOf(async () => {
    for (let i = 0; i < 50; i++) await review([A, B][i % 2]!, { anchor: `scene-${i}`, body: "Look here." });
  });
  expect(counts(turns)).toEqual([25, 25, 0]);
}, LONG);

it.each([1, 50])("an agent that opens a thread and answers it each time it is woken is woken by a person alone: %i of theirs, as many turns", async (theirs) => {
  const wrote = () => heard(A).filter((line) => line.wrote);
  const before = wrote().length;
  writeFileSync(join(top, "writes-back"), "");
  try {
    const turns = await turnsOf(async () => {
      for (let i = 0; i < theirs; i++) await review(A, { anchor: `scene-${i}`, body: "Look here." });
      // What the agent wrote has been published once it is answered.
      while (wrote().length < before + theirs) await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(counts(turns)).toEqual([theirs, 0, 0]);
    expect(turns[A]!.filter((turn) => turn.includes("of-the-agent"))).toEqual([]);
    expect(wrote().slice(before)).toEqual(Array(theirs).fill({ wrote: [201, 201] }));
  } finally {
    rmSync(join(top, "writes-back"));
  }
}, LONG);

it("the end of a stage is told to its unit's Pi alone, by the whole unit and not its last part", async () => {
  await turnsOf(() => {
    publish(createEvent("pipeline", "stage.completed", { unit: A, stageId: "of-a" }, "first"));
    publish(createEvent("pipeline", "stage.failed", { unit: B, stageId: "of-b", error: "no voice" }, "first"));
  });
  const said = (unit: string) => heard(unit).flatMap((line) => line.said ?? []).filter((line) => line.includes("of-"));
  expect(UNITS.map(said)).toEqual([['Stage "of-a" completed'], ['Stage "of-b" failed: no voice'], []]);
}, LONG);

it("what names no unit starts no turn: nobody could say whose it is", async () => {
  expect(counts(await turnsOf(() => {
    publish(createEvent("review", "thread-created", { threadId: "t", anchor: "x" }));
    publish(createEvent("review", "thread-created", { threadId: "t", anchor: "x" }, "first"));
    publish(createEvent("workspace", "file-changed", { path: "README.md" }));
  }))).toEqual([0, 0, 0]);
}, LONG);
