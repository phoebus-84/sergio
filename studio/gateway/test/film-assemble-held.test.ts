// ---------------------------------------------------------------------------
// A film's assemble, held to the letter
// ---------------------------------------------------------------------------
// An episode's cut is laid by a function of its own behind the same route.
// What a film's shot, scene and whole answer, journal and say on the stream is
// written out here, so that nothing of an episode's comes into it.
// ---------------------------------------------------------------------------

import { afterEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot, shotUnit, unitDir } from "@studio/film";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { createGateway } from "../src/server.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const scratch = (): string => {
  const made = mkdtempSync(join(tmpdir(), "gw-film-assemble-"));
  cleanups.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
};

it.skipIf(!hasFfmpeg)("a shot, a scene and the film answer, journal and are said as they were", async () => {
  const [root, keys] = [scratch(), scratch()];
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "shore", slug: "sky", title: "Sky", source: "generated" });
  const assets = join(unitDir(root, shotUnit("tide", "shore", "sky")), "assets/video");
  mkdirSync(assets, { recursive: true });
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=160x90:r=24:d=1", join(assets, "sky.mp4")]);
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "error";
  const [token, operator] = [resolveToken(config.token), resolveOperatorKey(config.operatorKey.file)];
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => undefined, isAlive: () => true });
  const ask = async (key: string, unit: string, payload: object) => {
    const got = await gateway.app.inject({ method: "POST", url: `/api/films/tide/units/${unit}/cut/assemble`, headers: { authorization: `Bearer ${key}` }, payload });
    return [got.statusCode, got.json()];
  };
  const KEYS = ["unit", "level", "cut", "exists", "hash", "outside", "history", "status", "notes"];
  const head = { apiVersion: "studio.video/v1alpha1", kind: "CutTimeline", revision: 1, format: { id: "tiny-24", width: 160, height: 90, fps: 24 } };
  const tracks = (clips: object[]) => [{ id: "v1", kind: "video", name: "Picture", role: "picture", clips }, { id: "a1", kind: "audio", name: "Sound", role: "effects", clips: [] }];
  const cases = [
    { unit: "shore/sky", ref: { channel: "tide", series: "shore", episode: "sky" }, level: "shot", clips: [{ id: "take", source: { path: "assets/video/sky.mp4" }, at: 0, duration: 24 }], notes: ["cut from assets/video/sky.mp4: 1.00 s"], by: operator },
    { unit: "shore/_", ref: { channel: "tide", series: "shore", episode: "_" }, level: "scene", clips: [{ id: "sky", source: { unit: "sky" }, at: 0, duration: 24 }], notes: ["sky: added, 24 frames (its cut)"], by: token },
    { unit: "_/_", ref: { channel: "tide", series: "_", episode: "_" }, level: "film", clips: [{ id: "shore", source: { unit: "shore" }, at: 0, duration: 24 }], notes: ["shore: added, 24 frames (its cut)"], by: token },
  ];
  for (const { unit, ref, level, clips, notes, by } of cases) {
    const [status, body] = await ask(by, unit, {});
    expect(status, JSON.stringify(body)).toBe(200);
    expect(Object.keys(body)).toEqual(KEYS);
    expect(JSON.stringify(body.cut)).toBe(JSON.stringify({ apiVersion: head.apiVersion, kind: head.kind, unit: ref, revision: 1, format: head.format, tracks: tracks(clips) }));
    expect(body).toMatchObject({ unit: ref, level, exists: true, outside: null, notes });
    const lines = readFileSync(join(unitDir(root, ref), "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "cut-changed");
    expect(lines.map(({ data }) => data)).toEqual([{ change: "assemble", revision: 1, previousRevision: 0, clips: 1, tracks: 2, origin: by === operator ? "human" : "agent" }]);
  }
  const said = events.filter(({ type, data }) => type === "cut.changed" && data.by !== "file").map(({ data }) => data);
  expect(said).toEqual(cases.map(({ ref, by }) => ({ unit: `${ref.channel}/${ref.series}/${ref.episode}`, by: by === operator ? "human" : "agent", change: "assemble", revision: 1, previousRevision: 0 })));
  expect(await ask(token, "shore/sky", {})).toMatchObject([409, { error: "cut-exists", message: "the shot tide/shore/sky already has a cut with 1 clip(s): edit it, or assemble again with replace" }]);
});
