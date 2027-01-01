// No answer of the gateway says where things are on its machine: a file of the
// library is named from the library's top, or by its unit, and nothing says
// where the home folder or the engine is. A whole gateway, its library and its
// person's home in folders of their own, and every route it registers asked:
// for what is there, and then again with what it reads broken, for the words
// of the errors it meets. A route added and not asked here fails.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { createCharacter, releaseForm, updateCharacter } from "@studio/cast";
import { createFilm, createScene, createShot } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { placeInLibrary, withoutPlaces } from "../src/lib/places.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ENGINE = resolve(import.meta.dirname, "../../..");

let dir: string;
let home: string;
let library: string;
let gateway: GatewayInstance;
let operatorKey: string;

const CHANNEL = "/api/channels/kitchen";
const SERIES = `${CHANNEL}/series/basics`;
const EPISODE = `${SERIES}/episodes/ep-one`;
const SHOT = "/api/channels/tide/series/010-shore/episodes/010-sky";
const CUT = "/api/films/tide/units/010-shore/010-sky";
/** Every unit's routes are asked of an episode and of a film's shot; every level's, of each level. */
const UNITS = [EPISODE, SHOT];
const LEVELS = [CHANNEL, SERIES, ...UNITS];

/** What an answer does say of the machine, on purpose, and why. */
const SAID: Record<string, string> = {
  "GET /": "the libraries it serves, by their real places, for an agent to know it works on the same one; asked with the token",
};

/** Routes that answered nothing here that is not a refusal, and why. */
const LEVEL_PREFIXES = ["/api/channels/:channel", "/api/channels/:channel/series/:series", "/api/channels/:channel/series/:series/episodes/:episode"];
const UNIT_PREFIX = LEVEL_PREFIXES[2]!;
const ONLY_REFUSED: Record<string, string> = {
  "GET /api/channels/:channel/manifest": "a channel has none: the refusal says so",
  "PUT /api/channels/:channel/manifest": "the same",
  [`POST ${UNIT_PREFIX}/cut/assemble`]: "there is nothing to lay it from here: its answer is a cut, as PUT gives one",
  "GET /events": "its answer never ends: what it says is the events' own contract",
  "GET /ws": "a WebSocket's, whose events are the same",
  "POST /api/pi/start": "no agent is started by a test",
  [`POST ${UNIT_PREFIX}/agent/messages`]: "no agent is started by a test",
  [`POST ${UNIT_PREFIX}/agent/stop`]: "no agent is started by a test",
  ...Object.fromEntries(LEVEL_PREFIXES.flatMap((level) => [
    [`POST ${level}/music/render`, "a browser draws the sound: MusicRender names its files from the workspace"],
    [`POST ${level}/generations/finish`, "there is a step to finish only where a process was killed in one"],
    [`POST ${level}/generations/drop`, "the same"],
  ])),
  [`POST ${UNIT_PREFIX}/generations/choose`]: "a result is a provider's work: its answer names the asset from the unit",
  [`DELETE ${UNIT_PREFIX}/tool-runs/:run`]: "the run had ended: the answer is the run, as GET says it",
  [`POST ${UNIT_PREFIX}/layout-sheet/review`]: "there is no sheet here",
  [`POST ${UNIT_PREFIX}/budget/reservations/:reserveId/release`]: "nothing is reserved here",
  [`POST ${UNIT_PREFIX}/stages/:stage/complete`]: "nothing is claimed by who asks",
};

interface Asked { route: string; url: string; status: number; body: string }
const asked: Asked[] = [];

/** The registered route a request's address is of. */
function routeOf(method: string, url: string): string {
  const parts = url.split("?")[0]!.split("/");
  const fits = gateway.routes.filter((route) => {
    if (route.method !== method) return false;
    const names = route.url.split("/");
    return names.at(-1) === "*" ? parts.length >= names.length && names.slice(0, -1).every((name, i) => name.startsWith(":") || name === parts[i])
      : names.length === parts.length && names.every((name, i) => name.startsWith(":") || name === parts[i]);
  });
  // The one that names the most of it, as the router chooses.
  fits.sort((a, b) => a.url.split("/").filter((n) => n.startsWith(":") || n === "*").length - b.url.split("/").filter((n) => n.startsWith(":") || n === "*").length);
  if (!fits[0]) throw new Error(`no route is ${method} ${url}`);
  return `${method} ${fits[0].url}`;
}

async function ask(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await gateway.app.inject({
    method: method as "GET", url,
    headers: { authorization: `Bearer ${operatorKey}`, ...(payload !== undefined && !Buffer.isBuffer(payload) ? { "content-type": "application/json" } : {}), ...headers },
    ...(payload !== undefined ? { payload: (Buffer.isBuffer(payload) ? payload : JSON.stringify(payload)) as string } : {}),
  });
  asked.push({ route: routeOf(method, url), url, status: res.statusCode, body: res.body });
  let body: unknown = null;
  try {
    body = res.json();
  } catch {
    // A file's bytes.
  }
  return { status: res.statusCode, body };
}

/** The places of the machine a body says, each with what is around it. */
function placesIn(body: string): string[] {
  return [library, realpathSync(library), home, ENGINE].flatMap((place) => {
    const at = body.indexOf(place);
    return at < 0 ? [] : [body.slice(Math.max(0, at - 80), at + place.length + 60)];
  });
}
const sayingPlaces = (list: readonly Asked[]) => list.filter((one) => !(one.route in SAID))
  .flatMap((one) => placesIn(one.body).slice(0, 1).map((said) => `${one.route} ${one.status}: …${said}…`));

function put(file: string, content: string | Buffer): void {
  mkdirSync(dirname(join(library, file)), { recursive: true });
  writeFileSync(join(library, file), content);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "gw-no-places-"));
  home = join(dir, "home");
  library = join(dir, "library");
  mkdirSync(join(home, "bin"), { recursive: true });
  mkdirSync(join(dir, "keys"));
  // The agent the person named, in their home: one too old to be driven, which is all it is asked.
  writeFileSync(join(home, "bin", "pi"), "#!/bin/sh\necho 0.1.0\n");
  chmodSync(join(home, "bin", "pi"), 0o755);

  put("kitchen/channel.json", JSON.stringify({ title: "Kitchen" }));
  put("kitchen/sources/loaf/episode-spec.json", "{}");
  for (const level of ["kitchen", "kitchen/series/basics", "kitchen/series/basics/episodes/ep-one"]) {
    put(`${level}/notes/a.md`, "# a\n");
    put(`${level}/music/tema.strudel`, 'drums: s("bd hh")\n');
  }
  put("kitchen/series/basics/series.json", JSON.stringify({ title: "Basics" }));
  put("kitchen/series/basics/episodes/ep-one/artifacts/script.md", "# Script\n");
  put("kitchen/series/basics/episodes/ep-one/assets/manifest.json", JSON.stringify({ assets: [{ sceneId: "s1", sceneTitle: "One", attempts: [{ id: "a1", sceneId: "s1", kind: "image", state: "ready", filePath: "assets/images/s1.png" }] }] }));
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  for (const owner of [["kitchen"], ["tide"]] as const) {
    createCharacter(library, owner, { id: "fox", name: "Fox", voice: { profile: "low" } });
    updateCharacter(library, owner, "fox", { form: { id: "rig", medium: "rig-3d" } });
    put(`${owner[0]}/characters/fox/forms/rig/v1/a.glb`, "glb");
    releaseForm(library, owner, "fox", { form: "rig", release: "v1", entry: "a.glb" });
  }
  put("tide/scenes/010-shore/shots/010-sky/assets/manifest.json", readFileSync(join(library, "kitchen/series/basics/episodes/ep-one/assets/manifest.json")));
  put("tide/scenes/010-shore/shots/010-sky/notes/a.md", "# a\n");
  put("tide/scenes/010-shore/shots/010-sky/music/tema.strudel", 'drums: s("bd hh")\n');
  if (hasFfmpeg) spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", join(dir, "clip.mp4")]);

  vi.stubEnv("HOME", home);
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  vi.stubEnv("AVG_AGENT_BACKEND", undefined);
  vi.stubEnv("AVG_PI_COMMAND", join(home, "bin", "pi"));
  expect(homedir()).toBe(home);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  config.logging.level = "fatal";
  gateway = await createGateway(config, resolveToken(config.token), undefined, {
    toolsExtension: new URL("./support/fake-tools.ts", import.meta.url).pathname,
    previewsDir: join(dir, "previews"),
    keys: { env: {}, envFile: () => null, fetch: (async () => { throw new Error("no provider is asked by a test"); }) as typeof fetch },
  });
  operatorKey = resolveOperatorKey(config.operatorKey.file);
}, 60_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const file = (name: string, content: string) => ({
  body: Buffer.from(`--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--b--\r\n`),
  headers: { "content-type": "multipart/form-data; boundary=b" },
});

/** Every read of the library, of what it holds. */
async function readAll(): Promise<void> {
  for (const url of ["/health", "/", "/openapi.json", "/ws", "/api/channels", "/api/films", "/api/film-formats", "/api/cut-effects", "/api/styles", "/api/styles?project=kitchen", "/api/styles/risograph", "/api/styles/our-look",
    "/api/keys", "/api/pi/sessions", "/api/agent/models", "/api/tools", "/api/models", "/api/models?channel=kitchen", "/api/archives",
    `${CHANNEL}/series`, "/api/channels/tide/series", `${SERIES}/episodes`, "/api/channels/tide/series/010-shore/episodes", `${CHANNEL}/sources`, `${CHANNEL}/journal`, `${SERIES}/journal`, `${SERIES}/waiting`,
    "/api/films/tide/tree", "/api/films/tide/journal", "/api/films/tide/reviews/waiting", "/api/films/tide/footage", "/api/style/kitchen/_", "/api/style/kitchen/basics", "/api/style/tide/_", "/api/style/tide/010-shore",
    "/api/person", "/api/films/tide/places", `${CHANNEL}/manifest`, `${SERIES}/manifest`, `${CHANNEL}/sheet-approval`, `${SERIES}/sheet-approval`, ...[CHANNEL, SERIES, "/api/channels/tide", "/api/channels/tide/series/010-shore"].flatMap((level) => [`${level}/characters`, `${level}/cast`, `${level}/places`]),
    `${EPISODE}/cut`, `${EPISODE}/cut/check`, `${EPISODE}/cut/render`, `${CUT}/manifest`, `${CUT}/control`, "/api/films/tide/units/_/_/control", `${CUT}/cut`, `${CUT}/cut/check`, "/library/kitchen/notes/a.md"]) await ask("GET", url);
  for (const level of LEVELS) {
    for (const what of ["/files", "/files?path=notes", "/file/notes/a.md", "/revisions?path=notes/a.md", "/media/notes/a.md", "/music", "/research/sources", "/research/references", "/space"]) await ask("GET", level + what);
  }
  for (const unit of UNITS) {
    for (const what of ["", "/narrations", "/status", "/takes", "/journal", "/layout-sheet", "/audio-edits", "/narration-takes", "/revisions/notes/a.md", "/manifest", "/assets", "/budget", "/reviews", "/agent/session", "/tool-runs", "/generations", "/sections", "/footage", "/pins"]) await ask("GET", unit + what);
  }
}

describe.skipIf(!hasFfmpeg)("where things are on the machine", () => {
  it("is said by no answer of what is there: reads, and every change", async () => {
    // Made.
    await ask("POST", "/api/channels", { slug: "garden", title: "Garden", style: "chalkboard" });
    await ask("POST", "/api/channels/garden/series", { slug: "beds", title: "Beds" });
    await ask("POST", "/api/channels/garden/series/beds/episodes", { slug: "one", title: "One" });
    // An episode the runtime makes: it says where, and the answer says it from the library's top.
    expect((await ask("POST", "/api/channels/garden/series/beds/episodes/two/init", {})).body.data.path).toBe("garden/series/beds/episodes/two");
    await ask("POST", "/api/films", { slug: "ember", title: "Ember", style: "risograph" });
    await ask("POST", "/api/films/ember/scenes", { slug: "010-fire", title: "Fire" });
    await ask("POST", "/api/films/ember/scenes/010-fire/shots", { slug: "010-coal", title: "Coal", source: "generated" });
    // Styles.
    for (const at of ["/api/style/kitchen/_", "/api/style/kitchen/basics", "/api/style/tide/_"]) {
      expect((await ask("POST", at, { style: "chalkboard" })).status).toBe(201);
      expect((await ask("POST", at, { style: "risograph", replace: true })).body.replaced).toMatch(/^(kitchen|kitchen\/series\/basics|tide)\/\.style-history\//);
      const { own } = (await ask("GET", at)).body;
      expect((await ask("PUT", `${at}/params/palette`, { doc: own.params.palette })).body.path).toMatch(/^(kitchen|kitchen\/series\/basics|tide)\/style\/params\/palette\.json$/);
      expect((await ask("PUT", `${at}/brief`, { text: own.brief })).body.path).toMatch(/^(kitchen|kitchen\/series\/basics|tide)\/style\/STYLE\.md$/);
      expect((await ask("POST", `${at}/renew`, {})).status).toBe(200);
    }
    expect((await ask("POST", "/api/styles", { project: "kitchen", id: "our-look", title: "Our look" })).body).toEqual({ id: "our-look", path: "_styles/our-look", origin: "library" });
    await ask("POST", "/api/styles", { project: "kitchen", id: "our-look", title: "Our look" });
    // Files, at each level.
    for (const level of LEVELS) {
      const { body: sent, headers } = file("sent.txt", "sent");
      expect((await ask("POST", `${level}/upload`, sent, headers)).status).toBe(201);
      expect((await ask("POST", `${level}/files`, { path: "notes/b.md", kind: "file", content: "b" })).status).toBe(201);
      expect((await ask("PUT", `${level}/files`, { path: "notes/b.md", content: "b2" })).status).toBe(200);
      expect((await ask("PUT", `${level}/file/notes/b.md`, { content: "b3" })).status).toBe(200);
      const { revisions } = (await ask("GET", `${level}/revisions?path=notes/b.md`)).body;
      await ask("GET", `${level}/revisions?path=notes/b.md&id=${revisions[0].id}`);
      expect((await ask("POST", `${level}/revisions/restore`, { path: "notes/b.md", id: revisions[0].id })).status).toBe(200);
      expect((await ask("POST", `${level}/move`, { from: "notes/b.md", to: "notes/c.md" })).status).toBe(200);
      expect((await ask("DELETE", `${level}/files?path=notes/c.md`)).status).toBe(200);
      // A step of its history, put back.
      const step = /"correlationId":"([^"]+)"/.exec(JSON.stringify((await ask("GET", `${level}/journal`)).body))?.[1] ?? "run_01KCAW2Q0000000000000000G1";
      for (const what of ["undo", "finish", "drop"]) await ask("POST", `${level}/generations/${what}`, { step });
      await ask("POST", `${level}/music/check`, { path: "music/tema.strudel", cycles: 1 });
      await ask("POST", `${level}/music/render`, { path: "music/tema.strudel", cycles: 1, output: "../out.wav" });
      await ask("POST", `${level}/space/free`, { dryRun: true });
    }
    for (const unit of UNITS) {
      await ask("POST", `${unit}/init`, {});
      await ask("POST", `${unit}/snapshot`, {});
      await ask("POST", `${unit}/rerun-plan`, { stageIds: ["brief"] });
      await ask("POST", `${unit}/execute`, { dryRun: true });
      await ask("POST", `${unit}/assets/select`, { attemptId: "a1" });
      const thread = (await ask("POST", `${unit}/reviews`, { anchor: "script/scene-1", body: "look" })).body;
      await ask("GET", `${unit}/reviews/${thread.id}`);
      await ask("POST", `${unit}/reviews/${thread.id}/messages`, { author: "operator", body: "again" });
      await ask("PATCH", `${unit}/reviews/${thread.id}/messages/${thread.messages[0].id}`, { status: "resolved" });
      await ask("PATCH", `${unit}/reviews/${thread.id}/resolve`, {});
      const logged = unit === SHOT ? "/api/films/tide" : unit;
      const brought = (await ask("POST", `${logged}/footage`, { files: [join(dir, "clip.mp4")], origin: "camera" })).body;
      await ask("PATCH", `${logged}/footage/${brought.results[0].clip.id}`, { notes: "good" });
    }
    // The person of this copy, and what a channel and a series say of themselves.
    expect((await ask("PUT", "/api/person", { name: "Ada" })).status).toBe(200);
    for (const level of [CHANNEL, SERIES]) {
      const { hash } = (await ask("GET", `${level}/manifest`)).body;
      await ask("PUT", `${level}/manifest`, { set: { approach: { direction: "Slow." } }, ...(hash ? { expectedHash: hash } : {}) });
      for (const approval of ["review", null]) await ask("PUT", `${level}/sheet-approval`, { approval });
    }
    // Who plays what: a role given, and taken out.
    for (const level of [SERIES, "/api/channels/tide"]) {
      const made = await ask("POST", `${level}/characters`, { id: "gull", name: "Gull" });
      expect(made.status).toBe(201);
      if (level === SERIES) {
        const { revision } = (await ask("GET", `${CHANNEL}/characters`)).body.characters.find(({ id }: { id: string }) => id === "fox");
        await ask("POST", `${level}/characters/fox/copy`, { expectedRevision: revision });
        rmSync(join(library, "kitchen/series/basics/characters/fox"), { recursive: true, force: true });
      }
      expect((await ask("PATCH", `${level}/characters/gull`, { name: "Old gull", expectedRevision: made.body.character.revision })).status).toBe(200);
      const given = await ask("PUT", `${level}/cast/guide`, { character: "fox", form: "rig", release: "v1", expectedRevision: null });
      expect(given.status, JSON.stringify(given.body)).toBe(200);
      await ask("GET", `${level}/cast`);
      expect((await ask("DELETE", `${level}/cast/guide?expectedRevision=${given.body.revision}`)).status).toBe(200);
    }
    // A place, made, changed and named by an episode.
    for (const level of [CHANNEL, SERIES]) {
      const made = await ask("POST", `${level}/places`, { id: "pantry", name: "The pantry", pictures: [{ path: "a.png" }] });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect((await ask("PATCH", `${level}/places/pantry`, { text: "Cold.", expectedRevision: made.body.place.revision })).status).toBe(200);
      await ask("POST", `${level}/places`, { id: "pantry", name: "Another" });
      await ask("PATCH", `${level}/places/pantry`, { text: "Warm.", expectedRevision: made.body.place.revision });
    }
    await ask("PUT", `${EPISODE}/manifest`, { set: { places: ["pantry"] } });
    // An episode's cut, as a film's shot's; and laid where there is nothing to lay it from.
    await ask("POST", `${EPISODE}/cut/assemble`, {});
    for (const [method, what, payload] of [
      ["PUT", "", { expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }] }],
      ["PUT", "", { expectedRevision: 1, ops: [{ op: "add-clip", track: "v1", clip: { id: "d", source: { color: "#305020" }, duration: 4 } }] }],
      ["POST", "/undo", { expectedRevision: 2 }], ["POST", "/redo", { expectedRevision: 3 }], ["POST", "/accept", {}], ["POST", "/frame", { frame: 0 }], ["GET", "/check", undefined], ["POST", "/render", { quality: "preview" }], ["GET", "/render", undefined], ["DELETE", "/render", undefined],
      ["POST", "/assemble", { replace: true }],
    ] as const) await ask(method, `${EPISODE}/cut${what}`, payload);
    // The cut of a shot, and a render of it stopped or done.
    put("tide/scenes/010-shore/shots/010-sky/assets/video/take.mp4", readFileSync(join(dir, "clip.mp4")));
    for (const [method, what, payload] of [
      ["PUT", "/manifest", { set: { title: "The sky, again" } }], ["PUT", "/control", { pipeline: null }],
      ["PUT", "/cut", { expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }] }],
      ["PUT", "/cut", { expectedRevision: 1, ops: [{ op: "add-clip", track: "v1", clip: { id: "d", source: { color: "#305020" }, duration: 4 } }] }],
      ["POST", "/cut/undo", { expectedRevision: 2 }], ["POST", "/cut/redo", { expectedRevision: 3 }], 
      ["POST", "/cut/frame", { frame: 0 }], ["POST", "/cut/accept", {}], ["POST", "/cut/render", { quality: "preview" }],
    ] as const) await ask(method, CUT + what, payload);
    await ask("DELETE", "/api/films/tide/render");
    await ask("POST", `${CUT}/cut/assemble`, { replace: true });
    // A stage whose file is gone, decided on: the runtime says why it cannot be, with where it looked.
    for (const stageId of ["brief", "script"]) {
      const said = { episode: { channel: "kitchen", series: "basics", episode: "ep-one" }, actor: "runtime" as const };
      const leaseId = `lease-${stageId}`;
      const at = join(library, "kitchen/series/basics/episodes/ep-one");
      await appendJournalEvent(at, { type: "stage-leased", ...said, data: { stageId, leaseId, attemptNumber: 1, ttlMs: 600_000, expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed" } });
      await appendJournalEvent(at, { type: "stage-started", ...said, data: { stageId, leaseId, attemptNumber: 1 } });
      await appendJournalEvent(at, { type: "stage-completed", ...said, data: { stageId, leaseId, attemptNumber: 1, outputs: stageId === "script" ? ["artifacts/gone.md"] : [] } });
    }
    const { reviewOf } = (await ask("GET", `${EPISODE}/takes`)).body.stages.find((stage: { stageId: string }) => stage.stageId === "script");
    expect(JSON.stringify((await ask("POST", `${EPISODE}/stages/script/approve`, { reviewOf })).body)).toContain("no such file under kitchen/series/basics/episodes/ep-one");
    // The episode's own record, a pin, its stages, its sheet, its money.
    await ask("PUT", `${EPISODE}/manifest`, { set: { title: "One, again" } });
    const PIN = { source: { kind: "channel-source", name: "loaf" }, usedBy: ["illustrations"] };
    await ask("PUT", `${EPISODE}/pins/flour`, PIN);
    const pin = (await ask("GET", `${EPISODE}/pins`)).body.pins?.[0];
    await ask("POST", `${EPISODE}/pins/flour/renew`, { expectedHash: pin?.hash ?? "0" });
    await ask("DELETE", `${EPISODE}/pins/flour`, undefined);
    for (const unit of UNITS) {
      for (const [stage, what, payload] of [["brief", "claim", {}], ["brief", "complete", { leaseId: "none", outputs: [] }], ["brief", "execute", {}], ["script", "approve", { reviewOf: `1:${"0".repeat(64)}` }], ["script", "reject", { note: "no", reviewOf: `1:${"0".repeat(64)}` }], ["brief", "select", { attempt: 1 }]] as const) {
        await ask("POST", `${unit}/stages/${stage}/${what}`, payload);
      }
      await ask("POST", `${unit}/layout-sheet/review`, { decision: "approved", sheetHash: "0" });
      await ask("POST", `${unit}/budget/reservations/none/release`, { reason: "none" });
      // The agent: one that cannot be driven, and why, in the words of what was found.
      expect((await ask("GET", `${unit}/agent/session`)).body.agent.unavailable).toContain("~/bin/pi");
      await ask("POST", `${unit}/agent/messages`, { text: "hello" });
      await ask("POST", `${unit}/agent/stop`);
      await ask("POST", "/api/pi/start", { episode: unit.split("/").filter((_, i) => [3, 5, 7].includes(i)).join("/") });
      // A tool a person runs, that says where it wrote; and one that fails saying it.
      const [, , , channel, , series, , episode] = unit.split("/");
      for (const [tool, params] of [["pva_synthesize_nonverbal_audio", { soundId: "surf" }], ["pva_edit_audio", {}]] as const) {
        const { body: run } = await ask("POST", `${unit}/tool-runs`, { tool, params: { channel, series, episode, ...params } });
        await vi.waitFor(async () => expect((await ask("GET", `${unit}/tool-runs/${run.id}`)).body.state).not.toBe("running"), { timeout: 60_000 });
        await ask("DELETE", `${unit}/tool-runs/${run.id}`);
      }
      await ask("POST", `${unit}/generations/choose`, { asset: "assets/images/s1.png", run: "run_01KCAW2Q0000000000000000G1", expectedRevision: null });
    }
    await ask("POST", "/api/library/signatures", { paths: ["/library/kitchen/notes/a.md"] });
    await ask("POST", "/api/keys/fal/check");
    await ask("PUT", "/api/agent/choice", { model: "some/model", effort: null });
    await ask("POST", "/api/pi/stop", {});
    // Its journal, once it is long enough to be set aside.
    const long = join(library, "kitchen/series/basics/episodes/ep-one"), line = `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: { channel: "kitchen", series: "basics", episode: "ep-one" }, data: { change: "written", path: "x".repeat(4_000), kind: "file", previous: null, origin: "human" } }))}\n`;
    appendFileSync(join(long, "journal/events.jsonl"), line.repeat(Math.ceil((31 * 2 ** 20) / line.length)));
    for (const dryRun of [true, false]) expect((await ask("POST", `${EPISODE}/journal/aside`, { dryRun })).status).toBe(200);
    await readAll();
    expect(sayingPlaces(asked)).toEqual([]);
    // One said here says it still: when it no longer does, its line above goes.
    for (const route of Object.keys(SAID)) expect(asked.some((one) => one.route === route && one.status < 300 && placesIn(one.body).length > 0), `${route} names no place any more: take it out of SAID`).toBe(true);

    // Every route was asked, and answered what it is for, or is said here with why not.
    const refused = [...new Set(gateway.routes.filter(({ method }) => method !== "HEAD" && method !== "OPTIONS").map(({ method, url }) => `${method} ${url}`))]
      .filter((route) => !asked.some((one) => one.route === route && one.status < 300));
    expect(refused.sort()).toEqual(Object.keys(ONLY_REFUSED).sort());
  }, 180_000);

  // What the disk answers of a file that is a folder, or holds something else, comes with its whole path.
  it("is said by no error met reading or changing what is broken", async () => {
    const from = asked.length;
    for (const file of [
      "kitchen/channel.json", "kitchen/characters/fox/character.yaml", "kitchen/series/basics/cast.yaml", "tide/cast.yaml", "tide/characters/fox/character.yaml", "kitchen/style/style.json", "kitchen/journal/events.jsonl", "kitchen/notes/a.md", "kitchen/music/tema.strudel", "kitchen/series/basics/series.json", "kitchen/series/basics/journal/events.jsonl", "tide/film.yaml", "tide/style/style.json", "tide/footage/catalog.json",
      ...["kitchen/series/basics/episodes/ep-one", "tide/scenes/010-shore/shots/010-sky"].flatMap((unit) => ["journal/events.jsonl", "episode.json", "shot.yaml", "pipeline.yaml", "artifacts/cut.json", "artifacts/layout-sheet/sheet.json", "artifacts/narration/narration-manifest.json", "assets/manifest.json", "footage/catalog.json", "source/pins/flour.json", "notes/a.md"].map((name) => `${unit}/${name}`)),
    ]) {
      rmSync(join(library, file), { recursive: true, force: true });
      mkdirSync(join(library, file), { recursive: true });
    }
    await readAll();
    for (const unit of UNITS) {
      for (const [method, what, payload] of [
        ["POST", "/stages/brief/execute", {}], ["POST", "/stages/brief/claim", {}], ["POST", "/execute", {}], ["POST", "/rerun-plan", { stageIds: ["brief"] }], ["POST", "/snapshot", {}], ["POST", "/assets/select", { attemptId: "a1" }],
        ["PUT", "/files", { path: "notes/a.md", content: "a" }], ["POST", "/music/render", { path: "music/tema.strudel", cycles: 1 }], ["POST", "/space/free", { dryRun: true }], ["PUT", "/manifest", { set: { title: "x" } }],
      ] as const) await ask(method, unit + what, payload);
    }
    for (const what of ["/cut/assemble", "/cut/render", "/cut/frame"]) for (const unit of [CUT, EPISODE]) await ask("POST", unit + what, what === "/cut/assemble" ? { replace: true } : {});
    for (const level of [SERIES, "/api/channels/tide"]) await ask("PUT", `${level}/cast/guide`, { character: "fox", form: "rig", release: "v1", expectedRevision: null });
    for (const level of [CHANNEL, SERIES]) await ask("PUT", `${level}/manifest`, { set: { approach: { direction: "x" } } });
    for (const at of ["/api/style/kitchen/_", "/api/style/tide/_"]) await ask("POST", at, { style: "chalkboard", replace: true });
    const answers = asked.slice(from);
    // It did meet errors: the list is not one of answers about nothing.
    expect(answers.filter((one) => one.status >= 400).length).toBeGreaterThan(10);
    expect(sayingPlaces(answers)).toEqual([]);
  }, 180_000);
});

describe("a value without the machine's places", () => {
  const HOME = "/people/ada";

  it("names a file of the library from its top, and the home folder as ~, wherever they are in it", () => {
    const said = withoutPlaces({ error: `ENOENT: no such file, open '/people/ada/films/tide/film.yaml'`, list: [`spawn /people/ada/.bun/bin/pi ENOENT`, "/people/ada", "file:///people/ada/x"], at: 3 }, ["/people/ada/films"], HOME, []);
    expect(said).toEqual({ error: "ENOENT: no such file, open 'tide/film.yaml'", list: ["spawn ~/.bun/bin/pi ENOENT", "~", "file://~/x"], at: 3 });
  });

  it("names the engine's own from the engine, a place a sentence ends with, and one that is a field's name; leaves another's that begins the same", () => {
    const said = (value: unknown) => withoutPlaces(value, ["/people/ada/library"], HOME, ["/people/ada/engine"]);
    expect(said("/people/ada/engine/studio/style/templates/a, not found in /people/ada.")).toBe("(engine)/studio/style/templates/a, not found in ~.");
    expect(said({ "/people/ada/library/tide": 1, "/people/ada/x": 2 })).toEqual({ tide: 1, "~/x": 2 });
    expect(said("in /people/ada/library. And /people/ada/library2/x, /people/ada/library.old/x")).toBe("in the library. And ~/library2/x, ~/library.old/x");
    expect(withoutPlaces("/a/b and /", ["/"], HOME, [])).toBe("/a/b and /");
    expect(withoutPlaces("C:/films/tide/a.md, C:\\films\\tide", ["C:\\films"], HOME, [])).toBe("tide/a.md, tide");
  });

  it("leaves a place that only begins as the home does, and every one when the home is the disk's top", () => {
    expect(withoutPlaces("/people/adalgisa/x and /mnt/people/ada/x", [], HOME)).toBe("/people/adalgisa/x and /mnt/people/ada/x");
    expect(withoutPlaces("/usr/bin/pi", [], "/")).toBe("/usr/bin/pi");
  });

  it("says a place in the library from its top, and none for one that is not in it", () => {
    expect(placeInLibrary("/films/_styles/ours", "/films")).toBe("_styles/ours");
    expect(placeInLibrary("/engine/templates/risograph", "/films")).toBeNull();
  });
});
