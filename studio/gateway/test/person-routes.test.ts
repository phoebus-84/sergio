// ---------------------------------------------------------------------------
// Whose the work of each route is, while a turn of the agent is open (ADR-0090)
// ---------------------------------------------------------------------------
// Every route of the gateway that is asked to change something is in one of
// three lists (journal/person-writes.ts). Each said to write nothing in a unit
// is asked here with a turn open, and nothing changed; and each that writes a unit's files
// by itself is asked here twice, on a real gateway with a turn open on the
// unit: by a person, and none of what it wrote is said to be the agent's; with
// the agent's credential, and all of it is.

import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { engineRecordIn } from "@studio/contracts/src/engine-records.mjs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { musicReadiness } from "@studio/episode";
import { createCharacter } from "@studio/cast";
import { registerCharacterTools } from "../../agent/src/character-tools.js";
import { registerReleaseTools } from "../../agent/src/release-tools.js";
import { stepPerCall, withRunContext } from "../../agent/src/run-context.js";
import { BIPED, rigGlb } from "../../agent/tests/fixtures/rig-glb.js";
import { createFilm, createScene, createShot, editCut, filmUnit, readFootage, shotUnit, undoCut } from "@studio/film";
import { applyStyle, listStyles } from "@studio/style";
import { reserveSpend } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { reconcileTurn, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { CHANGING_ROUTES } from "../src/journal/person-writes.js";
import { createGateway, type GatewayOptions } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const FILM = { channel: "tide", series: "_", episode: "_" };
type Ref = typeof EPISODE;
const FILM_UNIT = "/api/films/tide/units/_/_";
const CHANNELS = "/api/channels/lessons/series/physics/episodes/tides";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "person-routes-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function studio(options: GatewayOptions = {}) {
  const root = scratch();
  const keys = scratch();
  const episode = join(root, "lessons", "series", "physics", "episodes", "tides");
  const film = join(root, "tide");
  mkdirSync(join(episode, "journal"), { recursive: true });
  writeFileSync(join(episode, JOURNAL_RELATIVE_PATH), "");
  createFilm(root, { slug: "tide", title: "Tide", logline: "The sea comes in.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "020-close", title: "Close", source: "generated" });
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token, undefined, options);
  cleanups.push(() => gateway.stop());
  const ask = async (credential: "person" | "agent", method: string, url: string, payload?: object, status = 200) => {
    const response = await gateway.app.inject({ method: method as "POST", url, headers: { authorization: `Bearer ${credential === "person" ? operator : token}` }, ...(payload ? { payload } : {}) });
    if (status < 400) expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300);
    else expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeGreaterThanOrEqual(400);
    return response.json();
  };
  const put = (dir: string, name: string, content: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  };
  return { root, episode, film, gateway, ask, put };
}
type Studio = Awaited<ReturnType<typeof studio>>;

/** Every file under a folder, with its content, but for the engine's own. */
function tree(dir: string, below = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(join(dir, below), { withFileTypes: true })) {
    const name = below ? `${below}/${entry.name}` : entry.name;
    if ([".cache", ".cut", "journal", "attempts"].includes(entry.name) || engineRecordIn(name.split("/"))) continue;
    if (entry.isDirectory()) for (const [at, content] of tree(dir, name)) found.set(at, content);
    else found.set(name, readFileSync(join(dir, name), "latin1"));
  }
  return found;
}

/** Ask during a turn of the agent on the unit, and say what changed on disk and what is said to be the agent's. */
async function during(s: Studio, unit: Ref, work: () => Promise<unknown>) {
  const dir = unit === FILM ? s.film : s.episode;
  const before = tree(dir);
  // A tool's or a render's files are said in the journal of the unit they are in: a scene's, for a film's turn.
  const units = [dir, ...(unit === FILM ? (readdirSync(dir, { recursive: true, encoding: "utf-8" }).filter((name) => name.endsWith(join("journal", "events.jsonl")) && name !== JOURNAL_RELATIVE_PATH).map((name) => dirname(dirname(join(dir, name))))) : [])];
  const said = () => units.flatMap((at) => (parseJournal(readFileSync(join(at, JOURNAL_RELATIVE_PATH), "utf-8")) as { type: string; data: { path?: string; to?: string; reason?: string; origin?: string } }[])
    .filter(({ type }) => type === "file-changed" || type === "turn-unrecorded").map((event) => (event.data.path === undefined ? event : { ...event, data: { ...event.data, path: relative(dir, join(at, event.data.path)) } })));
  const already = new Set(said().map((event) => JSON.stringify(event)));
  const since = () => said().filter((event) => !already.has(JSON.stringify(event)));
  const taken = await takeBaseline(s.root, unit, "turn_1");
  try {
    await work();
  } finally {
    taken!.lease.letGo();
  }
  const after = tree(dir);
  await reconcileTurn(s.root, unit, "turn_1");
  return {
    unknown: since().filter(({ data }) => data.origin === "unknown").map(({ data }) => data.path).sort(),
    changed: [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort(),
    agents: since().filter(({ data }) => data.origin === "agent").flatMap(({ data }) => [data.path, data.to, data.reason].filter((each) => each !== undefined)).sort(),
  };
}

/** A rig of the unit in `dir`, with the sheet pva_rig_sheet leaves beside it. */
function posedRig(dir: string): void {
  const models = join(dir, "assets/models");
  mkdirSync(models, { recursive: true });
  const rig = rigGlb(BIPED);
  writeFileSync(join(models, "guide.glb"), rig);
  writeFileSync(join(models, "guide.poses.png"), "poses");
  writeFileSync(join(models, "guide.sheet.json"), JSON.stringify({ version: 1, rigSha256: createHash("sha256").update(rig).digest("hex"), rig: { edges: 9, skeleton: "biped" }, poses: { sheet: "guide.poses.png", list: [] }, clips: [] }));
}

/** A face of the unit in `dir`, as pva_make_face leaves one made on `rig`. */
function madeFace(dir: string, rig: Buffer): string {
  const at = join(dir, "artifacts/face/guide");
  mkdirSync(at, { recursive: true });
  for (const file of ["base.png", "masks.png", "landmark.png", "sheet.png"]) writeFileSync(join(at, file), file);
  writeFileSync(join(at, "face.json"), "{}");
  writeFileSync(join(at, "sheet.json"), JSON.stringify({ found: "painted", rigSha256: createHash("sha256").update(rig).digest("hex"), mouths: ["A"], expressions: ["neutral"] }));
  return "artifacts/face/guide";
}

interface Case {
  unit: Ref;
  /** Done before the turn. */
  first?: (s: Studio) => unknown;
  ask: (s: Studio, credential: "person" | "agent") => Promise<unknown>;
  needs?: boolean;
}
const spawned = async (s: Studio, credential: "person" | "agent", quality: string, unit = FILM_UNIT) => {
  const ended = new Promise<void>((resolve, reject) => {
    s.gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => {
      if (event.type === "render.completed") resolve();
      if (event.type === "render.failed") reject(new Error(JSON.stringify(event.data)));
    } });
  });
  await s.ask(credential, "POST", `${unit}/cut/render`, { quality });
  await ended;
};
const withCut = (s: Studio) => {
  editCut(s.root, shotUnit("tide", "010-shore", "020-close"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 6 } }]);
  editCut(s.root, filmUnit("tide"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#305020" }, duration: 6 } }]);
};
/** A cut with a step to take back, the agent's: a person takes back anyone's, and the agent its own. */
const withSteps = (s: Studio) => {
  withCut(s);
  editCut(s.root, filmUnit("tide"), [{ op: "set-marker", marker: { id: "m", at: 2 } }], { editor: "agent" });
};
const revision = (s: Studio) => (JSON.parse(readFileSync(join(s.film, "artifacts", "cut.json"), "utf-8")) as { revision: number }).revision;
/** The same of an episode (ADR-0116), with its revision. */
const episodeCut = (s: Studio) => { editCut(s.root, EPISODE, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#305020" }, duration: 6 } }]); };
const episodeSteps = (s: Studio) => {
  episodeCut(s);
  editCut(s.root, EPISODE, [{ op: "set-marker", marker: { id: "m", at: 2 } }], { editor: "agent" });
};
const episodeRevision = (s: Studio) => (JSON.parse(readFileSync(join(s.episode, "artifacts", "cut.json"), "utf-8")) as { revision: number }).revision;
const thread = async (s: Studio) => {
  const made = await s.ask("person", "POST", `${CHANNELS}/reviews`, { anchor: "script.md", body: "Shorter." }) as { id: string; messages: { id: string }[] };
  opened = { id: made.id, message: made.messages[0]!.id };
};
let opened = { id: "", message: "" };
const styled = async (s: Studio) => {
  const style = listStyles(s.root, {}).find((each) => each.levels.includes("film"))!;
  await applyStyle(s.root, { project: "tide" }, { style: style.id });
};
const PIECE = 'setcpm(120/4)\nkick: s("sbd*4").gain(.8)\n';
const canRender = musicReadiness().available;
const attempts = { apiVersion: "1", assets: [{ id: "g", attempts: [{ id: "a", state: "ready", selected: true }, { id: "b", state: "ready", selected: false }] }] };

const CASES: Record<string, Case> = {
  "PUT /api/films/:film/units/:scene/:shot/cut": { unit: FILM, first: withCut, ask: (s, by) => s.ask(by, "PUT", `${FILM_UNIT}/cut`, { ops: [{ op: "add-clip", track: "v1", clip: { id: "d", source: { color: "#ffffff" }, duration: 6 } }], expectedRevision: revision(s) }) },
  "POST /api/films/:film/units/:scene/:shot/cut/undo": { unit: FILM, first: withSteps, ask: (s, by) => s.ask(by, "POST", `${FILM_UNIT}/cut/undo`, { expectedRevision: revision(s) }) },
  "POST /api/films/:film/units/:scene/:shot/cut/redo": {
    unit: FILM, first: (s) => { withSteps(s); undoCut(s.root, filmUnit("tide"), { by: "agent" }); },
    ask: (s, by) => s.ask(by, "POST", `${FILM_UNIT}/cut/redo`, { expectedRevision: revision(s) }),
  },
  "POST /api/films/:film/units/:scene/:shot/cut/assemble": { unit: FILM, ask: (s, by) => s.ask(by, "POST", `${FILM_UNIT}/cut/assemble`, {}) },
  "POST /api/films/:film/units/:scene/:shot/cut/render": { unit: FILM, first: withCut, needs: hasFfmpeg, ask: (s, by) => spawned(s, by, "preview") },
  "PUT /api/channels/:channel/series/:series/episodes/:episode/cut": { unit: EPISODE, first: episodeCut, ask: (s, by) => s.ask(by, "PUT", `${CHANNELS}/cut`, { ops: [{ op: "add-clip", track: "v1", clip: { id: "d", source: { color: "#ffffff" }, duration: 6 } }], expectedRevision: episodeRevision(s) }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/undo": { unit: EPISODE, first: episodeSteps, ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/cut/undo`, { expectedRevision: episodeRevision(s) }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/redo": {
    unit: EPISODE, first: (s) => { episodeSteps(s); undoCut(s.root, EPISODE, { by: "agent" }); },
    ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/cut/redo`, { expectedRevision: episodeRevision(s) }),
  },
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/render": { unit: EPISODE, first: episodeCut, needs: hasFfmpeg, ask: (s, by) => spawned(s, by, "preview", CHANNELS) },
  "PUT /api/films/:film/units/:scene/:shot/manifest": { unit: FILM, ask: (s, by) => s.ask(by, "PUT", `${FILM_UNIT}/manifest`, { set: { title: "High tide" } }) },
  "PUT /api/films/:film/units/:scene/:shot/control": { unit: FILM, ask: (s, by) => s.ask(by, "PUT", `${FILM_UNIT}/control`, { shots: "film-shot-directed" }) },
  "PUT /api/channels/:channel/series/:series/episodes/:episode/manifest": { unit: EPISODE, ask: (s, by) => s.ask(by, "PUT", `${CHANNELS}/manifest`, { set: { title: "High tide" } }) },
  "POST /api/films/:film/scenes": { unit: FILM, first: styled, ask: (s, by) => s.ask(by, "POST", "/api/films/tide/scenes", { slug: "020-cliff", title: "Cliff", sequence: "one", sequenceTitle: "One" }) },
  "POST /api/films/:film/scenes/:scene/shots": { unit: FILM, first: styled, ask: (s, by) => s.ask(by, "POST", "/api/films/tide/scenes/010-shore/shots", { slug: "030-wide", title: "Wide", source: "generated" }) },
  "POST /api/films/:film/footage": {
    unit: FILM, needs: hasFfmpeg,
    first: (s) => { spawnSync("ffmpeg", ["-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", "-pix_fmt", "yuv420p", join(s.root, "take.mp4")]); },
    ask: (s, by) => s.ask(by, "POST", "/api/films/tide/footage", { files: [join(s.root, "take.mp4")] }),
  },
  "PATCH /api/films/:film/footage/:clip": {
    unit: FILM, needs: hasFfmpeg,
    first: async (s) => { await CASES["POST /api/films/:film/footage"]!.first!(s); await s.ask("person", "POST", "/api/films/tide/footage", { files: [join(s.root, "take.mp4")] }); },
    ask: (s, by) => s.ask(by, "PATCH", `/api/films/tide/footage/${readFootage(s.root, "tide")[0]!.id}`, { notes: "the good one" }),
  },
  "POST /api/channels/:channel/series/:series/episodes/:episode/footage": {
    unit: EPISODE, needs: hasFfmpeg, first: (s) => CASES["POST /api/films/:film/footage"]!.first!(s),
    ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/footage`, { files: [join(s.root, "take.mp4")] }),
  },
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/footage/:clip": {
    unit: EPISODE, needs: hasFfmpeg,
    first: async (s) => { await CASES["POST /api/films/:film/footage"]!.first!(s); await s.ask("person", "POST", `${CHANNELS}/footage`, { files: [join(s.root, "take.mp4")] }); },
    ask: (s, by) => s.ask(by, "PATCH", `${CHANNELS}/footage/${readFootage(s.root, EPISODE)[0]!.id}`, { notes: "the good one" }),
  },
  "POST /api/style/:project/:series": { unit: FILM, first: styled, ask: (s, by) => s.ask(by, "POST", "/api/style/tide/_", { style: listStyles(s.root, {}).find((each) => each.levels.includes("film"))!.id, replace: true, note: "again" }) },
  "PUT /api/style/:project/:series/params/:param": {
    unit: FILM, first: styled,
    ask: (s, by) => {
      const [name] = readdirSync(join(s.film, "style", "params")).sort();
      const doc = JSON.parse(readFileSync(join(s.film, "style", "params", name!), "utf-8")) as Record<string, unknown>;
      return s.ask(by, "PUT", `/api/style/tide/_/params/${name!.replace(/\.json$/, "")}`, { doc: { ...doc, title: "Another" } });
    },
  },
  "PUT /api/style/:project/:series/brief": { unit: FILM, first: styled, ask: (s, by) => s.ask(by, "PUT", "/api/style/tide/_/brief", { text: "# Brief\n\nBy hand.\n" }) },
  "POST /api/style/:project/:series/renew": {
    unit: FILM, first: async (s) => { await styled(s); writeFileSync(join(s.film, "style", "STYLE.md"), "# Brief\n\nChanged.\n"); },
    ask: (s, by) => s.ask(by, "POST", "/api/style/tide/_/renew", {}),
  },
  "POST /api/styles": { unit: FILM, first: styled, ask: (s, by) => s.ask(by, "POST", "/api/styles", { project: "tide", id: "mine", title: "Mine", scope: "project" }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/reviews": { unit: EPISODE, ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/reviews`, { anchor: "script.md", body: "Shorter." }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages": { unit: EPISODE, first: thread, ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/reviews/${opened.id}/messages`, { author: "operator", body: "Still." }) },
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages/:messageId": { unit: EPISODE, first: thread, ask: (s, by) => s.ask(by, "PATCH", `${CHANNELS}/reviews/${opened.id}/messages/${opened.message}`, { status: "resolved" }) },
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/resolve": { unit: EPISODE, first: thread, ask: (s, by) => s.ask(by, "PATCH", `${CHANNELS}/reviews/${opened.id}/resolve`) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/assets/select": {
    unit: EPISODE, first: (s) => s.put(s.episode, "assets/manifest.json", JSON.stringify(attempts)),
    ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/assets/select`, { attemptId: "b" }),
  },
  "POST /api/channels/:channel/music/render": { unit: FILM, needs: canRender, first: (s) => s.put(s.film, "music/a.strudel", PIECE), ask: (s, by) => s.ask(by, "POST", "/api/channels/tide/music/render", { path: "music/a.strudel", cycles: 1 }) },
  "POST /api/channels/:channel/series/:series/music/render": {
    unit: FILM, needs: canRender, first: (s) => s.put(s.film, "scenes/010-shore/music/a.strudel", PIECE),
    ask: (s, by) => s.ask(by, "POST", "/api/channels/tide/series/010-shore/music/render", { path: "music/a.strudel", cycles: 1, stems: true }),
  },
  "POST /api/channels/:channel/series/:series/episodes/:episode/music/render": {
    unit: EPISODE, needs: canRender, first: (s) => s.put(s.episode, "music/a.strudel", PIECE),
    ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/music/render`, { path: "music/a.strudel", output: "music/a.wav", cycles: 1 }),
  },
};
/** Driven elsewhere, on what each needs: a pipeline's takes, and a cut held for a lock. */
const ELSEWHERE: Record<string, string> = {
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/select": "take-routes.test.ts",
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/execute": "take-routes.test.ts",
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/complete": "take-routes.test.ts",
  "POST /api/channels/:channel/series/:series/episodes/:episode/execute": "take-routes.test.ts",
  "POST /api/films/:film/units/:scene/:shot/cut/accept": "below",
  // A person's alone: the agent's credential is refused.
  ...Object.fromEntries(["/api/channels/:channel", "/api/channels/:channel/series/:series"].flatMap((level) => [`POST ${level}/characters`, `PATCH ${level}/characters/:id`]).map((route) => [route, "below"])),
  "POST /api/channels/:channel/series/:series/characters/:id/copy": "characters-by-person.test.ts: written by the same door",
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/accept": "below",
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/assemble": "episode-cut.test.ts: it writes nothing yet",
};

describe("the gateway's routes that are asked to change something", () => {
  it("are each in one list, which says who writes for it in a unit, and no list names another", async () => {
    const { gateway } = await studio();
    const routes = [...new Set(gateway.routes.filter(({ method }) => ["POST", "PUT", "PATCH", "DELETE"].includes(method)).map(({ method, url }) => `${method} ${url}`))].sort();
    const { reported, unreported, keptByHistory, writesNothing } = CHANGING_ROUTES;
    const writes = Object.keys(reported);
    const listed = [...writes, ...Object.keys(unreported), ...keptByHistory, ...Object.keys(writesNothing)];
    expect(listed.filter((route, i) => listed.indexOf(route) !== i), "in two lists").toEqual([]);
    expect(routes.filter((route) => !listed.includes(route)), "in no list: say in journal/person-writes.ts who writes for it, and have that report it").toEqual([]);
    expect(listed.filter((route) => !routes.includes(route)), "no route of the gateway").toEqual([]);
    expect(Object.values(writesNothing).every((why) => why.length > 0)).toBe(true);
    expect(writes.filter((route) => !(route in CASES) && !(route in ELSEWHERE)), "not driven by a test").toEqual([]);
    expect(Object.keys(UNREPORTED).sort()).toEqual(Object.keys(unreported).sort());
  });
});

describe("a route that writes a unit's files, asked while the agent's turn is open", () => {
  for (const [route, { unit, first, ask, needs = true }] of Object.entries(CASES)) {
    it.skipIf(!needs)(`${route}: a person's is not said to be the agent's, and the agent's is`, { timeout: 120_000 }, async () => {
      for (const credential of ["person", "agent"] as const) {
        const s = await studio();
        await first?.(s);
        const { changed, agents } = await during(s, unit, () => ask(s, credential));
        expect(changed.length, `${route} changed nothing`).toBeGreaterThan(0);
        expect(agents, credential).toEqual(credential === "person" ? [] : changed);
      }
    });
  }

  it("PUT …/cast/:role: a person's cast of the film is not the agent's, and is in the film's journal once", async () => {
    const s = await studio();
    createCharacter(s.root, ["tide"], { id: "keeper", name: "Keeper" });
    const { changed, agents } = await during(s, FILM, () => s.ask("person", "PUT", "/api/channels/tide/cast/host", { character: "keeper", expectedRevision: null }));
    expect([changed, agents]).toEqual([["cast.yaml"], []]);
    const lines = readFileSync(join(s.film, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ data }) => data?.path === "cast.yaml");
    expect(lines.map(({ type, actor }) => [type, actor])).toEqual([["file-changed", "human"]]);
  });

  it("POST and PATCH …/characters: what a person makes in the film is not the agent's, which is told what it changed itself", async () => {
    const s = await studio();
    createCharacter(s.root, ["tide"], { id: "keeper", name: "Keeper" });
    const url = "/api/channels/tide/characters";
    const { changed, agents } = await during(s, FILM, async () => {
      writeFileSync(join(s.film, "characters/keeper/performance.md"), "The agent's own words, written by itself.\n");
      await s.ask("person", "POST", url, { id: "gull", name: "Gull" });
      const { revision } = (await s.ask("person", "GET", url)).characters.find((one: { id: string }) => one.id === "keeper");
      return s.ask("person", "PATCH", `${url}/keeper`, { name: "Old keeper", expectedRevision: revision });
    });
    const made = ["backstory.md", "character.md", "character.yaml", "performance.md"].map((name) => `characters/gull/${name}`);
    expect(changed).toEqual([...made, "characters/keeper/character.yaml", "characters/keeper/performance.md"].sort());
    expect(agents).toEqual(["characters/keeper/performance.md"]);
    const lines = readFileSync(join(s.film, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ data }) => data?.path?.startsWith("characters/"));
    expect(lines.filter(({ actor }) => actor === "human").map(({ data }) => data.path).sort()).toEqual([...made, "characters/keeper/character.yaml"]);
  });

  // A release is made aside and put in place with its record: what it is made in is nobody's work, and what stays is the tool's own step.
  it.each(["agent", "person"] as const)("pva_release_model in the film, by the %s: said once, as one step of who asked, and nothing of what it was made in", { timeout: 120_000 }, async (who) => {
    const s = await studio();
    createCharacter(s.root, ["tide"], { id: "guide", name: "Guide" });
    posedRig(s.film);
    vi.stubEnv("AVG_LIBRARY_ROOT", s.root);
    const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
    registerReleaseTools(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => s.root) as never);
    registerCharacterTools(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => s.root) as never);
    const step = "run_01KCAW2Q0000000000000000G1";
    const context = who === "agent" ? { origin: "agent", actor: "pi", correlationId: step } as const : { origin: "human", actor: "human", correlationId: step } as const;
    try {
      const { changed } = await during(s, FILM, () => withRunContext(context, async () => {
        await tools.get("pva_release_model")!.execute("1", { ...FILM, modelPath: "assets/models/guide.glb", character: "guide" }, undefined);
        await tools.get("pva_update_character")!.execute("2", { owner: "tide", id: "guide", summary: "Who shows the way" }, undefined);
        // And a face on the rig that was released.
        const made = readFileSync(join(s.film, "characters/guide/forms/rig/v1/rig.glb"));
        await tools.get("pva_release_model")!.execute("3", { ...FILM, character: "guide", face: madeFace(s.film, made) }, undefined);
      }));
      const lines = readFileSync(join(s.film, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type, data }) => type === "file-changed" && data.path.startsWith("characters/"));
      expect(new Set(lines.map(({ correlationId, actor, data }) => `${correlationId} ${actor} ${data.origin}`))).toEqual(new Set([`${step} ${context.actor} ${context.origin}`]));
      // The record is written by each of the three; every other file is said once.
      expect(changed.some((path) => path.startsWith("characters/guide/forms/rig/v2/face/"))).toBe(true);
      expect(lines.map(({ data }) => data.path).sort()).toEqual([...changed.filter((path) => path.startsWith("characters/")), "characters/guide/character.yaml", "characters/guide/character.yaml"].sort());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("POST …/tool-runs of pva_release_model on the film: a person's, run in a process of its own, is said once as theirs", { timeout: 120_000 }, async () => {
    const s = await studio();
    createCharacter(s.root, ["tide"], { id: "guide", name: "Guide" });
    posedRig(s.film);
    let run = "";
    const { changed, agents, unknown } = await during(s, FILM, async () => {
      const over = new Promise<{ type: string; data: Record<string, unknown> }>((resolve) => s.gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => { if (/^tool-run\.(completed|failed)$/.test(event.type)) resolve(event as never); } }));
      run = (await s.ask("person", "POST", "/api/channels/tide/series/_/episodes/_/tool-runs", { tool: "pva_release_model", params: { modelPath: "assets/models/guide.glb", character: "guide" } })).id;
      const ended = await over;
      expect([ended.type, ended.data.run], JSON.stringify(ended.data)).toEqual(["tool-run.completed", run]);
    });
    expect([agents, unknown]).toEqual([[], []]);
    const lines = readFileSync(join(s.film, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type, data }) => type === "file-changed" && data.path.startsWith("characters/"));
    expect(lines.map(({ data }) => data.path).sort()).toEqual(changed);
    expect(new Set(lines.map(({ actor, correlationId }) => `${actor} ${correlationId}`))).toEqual(new Set([`human ${run}`]));
  });

  it("a character's record that the agent wrote by itself and then changed with its tool, in the film: each change is said once, the first the turn's", async () => {
    const s = await studio();
    createCharacter(s.root, ["tide"], { id: "guide", name: "Guide" });
    vi.stubEnv("AVG_LIBRARY_ROOT", s.root);
    const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
    registerCharacterTools(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => s.root) as never);
    const file = join(s.film, "characters/guide/character.yaml");
    const revisionNow = () => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
    const states: string[] = [];
    try {
      await during(s, FILM, async () => {
        writeFileSync(file, `${readFileSync(file, "utf-8")}# by the agent itself\n`);
        states.push(revisionNow());
        for (const summary of ["Who shows the way", "Who knows the way"]) {
          await tools.get("pva_update_character")!.execute("1", { owner: "tide", id: "guide", summary }, undefined);
          states.push(revisionNow());
        }
      });
    } finally {
      vi.unstubAllEnvs();
    }
    const lines = readFileSync(join(s.film, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type, data }) => type === "file-changed" && data.path === "characters/guide/character.yaml");
    expect(lines.map(({ actor, data, correlationId }) => [actor, data.revision, correlationId === "turn_1"])).toEqual([["gateway", states[0], true], ["pi", states[1], false], ["pi", states[2], false]]);
  });

  it("POST …/cut/accept: a person's record of the cut is not the agent's, whose change of the cut is", async () => {
    const s = await studio();
    withCut(s);
    const { agents } = await during(s, FILM, async () => {
      const cut = JSON.parse(readFileSync(join(s.film, "artifacts", "cut.json"), "utf-8")) as Record<string, unknown>;
      writeFileSync(join(s.film, "artifacts", "cut.json"), JSON.stringify({ ...cut, revision: 9 }));
      await s.ask("person", "POST", `${FILM_UNIT}/cut/accept`);
    });
    expect(agents).toEqual(["artifacts/cut.json"]);
    const of = await studio();
    episodeCut(of);
    const episode = await during(of, EPISODE, async () => {
      const cut = JSON.parse(readFileSync(join(of.episode, "artifacts", "cut.json"), "utf-8")) as Record<string, unknown>;
      writeFileSync(join(of.episode, "artifacts", "cut.json"), JSON.stringify({ ...cut, revision: 9 }));
      await of.ask("person", "POST", `${CHANNELS}/cut/accept`);
    });
    expect(episode.agents).toEqual(["artifacts/cut.json"]);
  });

  it.skipIf(!canRender)("takes only its own files for the person's: what the agent writes while it works is the agent's", { timeout: 120_000 }, async () => {
    const s = await studio();
    s.put(s.episode, "music/a.strudel", PIECE);
    s.put(s.episode, "script.md", "one");
    s.put(s.episode, "assets/sounds/old.wav", "one, before");
    const { agents } = await during(s, EPISODE, async () => {
      const asked = s.ask("person", "POST", `${CHANNELS}/music/render`, { path: "music/a.strudel", cycles: 1 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(existsSync(join(s.episode, "assets/sounds/a.wav"))).toBe(false);
      s.put(s.episode, "script.md", "two");
      s.put(s.episode, "assets/sounds/old.wav", "two");
      await asked;
    });
    expect(agents).toEqual(["assets/sounds/old.wav", "script.md"]);
  });
});

// ── The routes said to write nothing ────────────────────────────────────────

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const FILM_STAGES = "/api/channels/tide/series/_/episodes/_";
const FAKE_TOOLS = join(dirname(fileURLToPath(import.meta.url)), "support", "fake-tools.ts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** An agent that hears each message and writes nothing. */
const quietAgent: GatewayOptions["agent"] = ({ libraryRoot, bus, turnFiles }) => new ClaudeSessionManager({
  libraryRoot, bus, turnFiles, repoRoot: "/repo", env: { PATH: "/usr/bin" },
  queryFn: (({ prompt }: { prompt: AsyncIterable<unknown> }) => Object.assign((async function* () {
    for await (const _ of prompt) yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, num_turns: 1 };
  })(), { interrupt: async () => {} })) as unknown as QueryFn,
});
let lease = "";
let reservation = "";
let running = "";
const pipelined = (s: Studio) => writeFileSync(join(s.film, "pipeline.yaml"), "pipeline: film-project\n");
const claimed = async (s: Studio) => {
  pipelined(s);
  s.put(s.film, "artifacts/treatment.md", "# Treatment\n");
  const claim = await s.ask("person", "POST", `${FILM_STAGES}/stages/development/claim`, {}) as { outcome: { leaseId: string } };
  lease = claim.outcome.leaseId;
};
/** What a person is shown to decide on (#215). */
const shown = async (s: Studio) =>
  (await s.ask("person", "GET", `${FILM_STAGES}/status`) as { data: { stages: { stageId: string; reviewOf?: string }[] } }).data.stages.find(({ stageId }) => stageId === "development")!.reviewOf;
const completed = async (s: Studio) => {
  await claimed(s);
  const done = await s.ask("person", "POST", `${FILM_STAGES}/stages/development/complete`, { outputs: ["artifacts/treatment.md"], leaseId: lease }) as { outcome: { status: string } };
  expect(done.outcome.status).toBe("awaiting_review");
};
const sheeted = (s: Studio) => {
  s.put(s.episode, "episode-spec.json", "{}");
  s.put(s.episode, "artifacts/edit-timeline.json", "timeline");
  s.put(s.episode, "artifacts/layout-sheet/sheet.jpg", "grid");
  s.put(s.episode, "artifacts/layout-sheet/frames/000.jpg", "still");
  s.put(s.episode, "artifacts/layout-sheet/sheet.json", JSON.stringify({
    createdAt: "2026-10-08T18:24:18.796Z", inputsHash: sha("inputs"), scale: 0.25, timeline: { path: "artifacts/edit-timeline.json", hash: sha("timeline") },
    rules: { source: "rules@1.0.0" }, sheet: { path: "sheet.jpg", hash: sha("grid"), columns: 1, rows: 1 },
    frames: [{ index: 0, frame: 0, seconds: 0, label: "first", path: "frames/000.jpg", hash: sha("still") }],
  }));
};
const strudel = (dir: (s: Studio) => string) => (s: Studio) => s.put(dir(s), "music/a.strudel", PIECE);

interface Quiet { unit?: Ref; first?: (s: Studio) => unknown; ask: (s: Studio) => Promise<unknown>; needs?: boolean }
const QUIET: Record<string, Quiet> = {
  "POST /api/films/:film/units/:scene/:shot/cut/frame": { unit: FILM, first: withCut, needs: hasFfmpeg, ask: (s) => s.ask("person", "POST", `${FILM_UNIT}/cut/frame`, { frame: 1, width: 160 }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/frame": { first: episodeCut, needs: hasFfmpeg, ask: (s) => s.ask("person", "POST", `${CHANNELS}/cut/frame`, { frame: 1, width: 160 }) },
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/cut/render": { first: async (s) => { episodeCut(s); await s.ask("person", "POST", `${CHANNELS}/cut/render`, { quality: "preview" }); }, needs: hasFfmpeg, ask: async (s) => { await s.ask("person", "DELETE", `${CHANNELS}/cut/render`); await pause(500); } },
  "POST /api/channels/:channel/series/:series/episodes/:episode/journal/aside": {
    first: (s) => { while (!existsSync(join(s.episode, JOURNAL_RELATIVE_PATH)) || statSync(join(s.episode, JOURNAL_RELATIVE_PATH)).size < 31 * 2 ** 20) s.put(s.episode, "journal/events.jsonl", `${JSON.stringify({ type: "file-changed", data: { path: "x".repeat(4_000) } })}\n`.repeat(8_200)); },
    ask: async (s) => expect(await s.ask("person", "POST", `${CHANNELS}/journal/aside`, {}, 409)).toMatchObject({ error: "TURN_UNDER_WAY" }),
  },
  "POST /api/channels/:channel/series/:series/episodes/:episode/space/free": {
    first: async (s) => { for (const content of ["1", "2"]) await s.ask("person", "PUT", `${CHANNELS}/files`, { path: "script.md", content }); s.put(s.episode, ".cache/previews/frame-000001-r1.jpg", "x"); },
    ask: (s) => s.ask("person", "POST", `${CHANNELS}/space/free`, { dryRun: false, previews: true }),
  },
  "POST /api/channels/:channel/series/:series/space/free": {
    first: async (s) => { for (const content of ["1", "2"]) await s.ask("person", "PUT", "/api/channels/lessons/series/physics/files", { path: "series.md", content }); },
    ask: (s) => s.ask("person", "POST", "/api/channels/lessons/series/physics/space/free", { dryRun: false }),
  },
  "POST /api/channels/:channel/space/free": {
    first: async (s) => { for (const content of ["1", "2"]) await s.ask("person", "PUT", "/api/channels/lessons/files", { path: "channel.md", content }); },
    ask: (s) => s.ask("person", "POST", "/api/channels/lessons/space/free", { dryRun: false }),
  },
  "POST /api/channels": { ask: (s) => s.ask("person", "POST", "/api/channels", { slug: "another", title: "Another" }) },
  "POST /api/channels/:channel/series": { first: (s) => writeFileSync(join(s.root, "lessons", "channel.json"), "{}"), ask: (s) => s.ask("person", "POST", "/api/channels/lessons/series", { slug: "biology", title: "Biology" }) },
  "POST /api/channels/:channel/series/:series/episodes": { ask: (s) => s.ask("person", "POST", "/api/channels/lessons/series/physics/episodes", { title: "Waves" }) },
  "POST /api/films": { unit: FILM, ask: (s) => s.ask("person", "POST", "/api/films", { slug: "lamp", title: "Lamp", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/init": { ask: (s) => s.ask("person", "POST", `${CHANNELS}/init`, {}).catch(() => undefined) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/rerun-plan": { unit: FILM, first: completed, ask: (s) => s.ask("person", "POST", `${FILM_STAGES}/rerun-plan`, { stageIds: ["development"] }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/claim": { unit: FILM, first: pipelined, ask: (s) => s.ask("person", "POST", `${FILM_STAGES}/stages/development/claim`, {}) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/approve": { unit: FILM, first: completed, ask: async (s) => s.ask("person", "POST", `${FILM_STAGES}/stages/development/approve`, { reviewOf: await shown(s) }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/reject": { unit: FILM, first: completed, ask: async (s) => s.ask("person", "POST", `${FILM_STAGES}/stages/development/reject`, { note: "again", reviewOf: await shown(s) }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/budget/reservations/:reserveId/release": {
    first: async (s) => {
      const held = await reserveSpend(s.episode, { episode: EPISODE, capability: "image.generate", provider: "fal", estimate: { currency: "USD", micros: 10 } });
      if (held.ok) reservation = held.reserveId;
    },
    ask: (s) => s.ask("person", "POST", `${CHANNELS}/budget/reservations/${reservation}/release`, { note: "no charge" }),
  },
  "POST /api/channels/:channel/series/:series/episodes/:episode/layout-sheet/review": { first: sheeted, ask: (s) => s.ask("person", "POST", `${CHANNELS}/layout-sheet/review`, { decision: "approved", sheetHash: sha("grid") }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/agent/messages": { ask: async (s) => { await s.ask("person", "POST", `${CHANNELS}/agent/messages`, { text: "Hello." }); await pause(200); } },
  "POST /api/channels/:channel/series/:series/episodes/:episode/agent/stop": { ask: async (s) => { await s.ask("person", "POST", `${CHANNELS}/agent/messages`, { text: "Hello." }); await s.ask("person", "POST", `${CHANNELS}/agent/stop`); await pause(200); } },
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/tool-runs/:run": {
    unit: FILM, first: async (s) => { running = (await s.ask("person", "POST", `${FILM_STAGES}/tool-runs`, { tool: "pva_render_cut" }) as { id: string }).id; },
    ask: async (s) => { await s.ask("person", "DELETE", `${FILM_STAGES}/tool-runs/${running}`); await pause(200); },
  },
  "POST /api/channels/:channel/music/check": { unit: FILM, needs: canRender, first: strudel((s) => s.film), ask: (s) => s.ask("person", "POST", "/api/channels/tide/music/check", { path: "music/a.strudel" }) },
  "POST /api/channels/:channel/series/:series/music/check": { unit: FILM, needs: canRender, first: strudel((s) => join(s.film, "scenes", "010-shore")), ask: (s) => s.ask("person", "POST", "/api/channels/tide/series/010-shore/music/check", { path: "music/a.strudel" }) },
  "POST /api/channels/:channel/series/:series/episodes/:episode/music/check": { needs: canRender, first: strudel((s) => s.episode), ask: (s) => s.ask("person", "POST", `${CHANNELS}/music/check`, { path: "music/a.strudel" }) },
  "DELETE /api/films/:film/render": { unit: FILM, first: async (s) => { withCut(s); await s.ask("person", "POST", `${FILM_UNIT}/cut/render`, { quality: "preview" }); }, needs: hasFfmpeg, ask: async (s) => { await s.ask("person", "DELETE", "/api/films/tide/render"); await pause(500); } },
  "POST /api/keys/:provider/check": { ask: (s) => s.ask("person", "POST", "/api/keys/fal/check") },
  "POST /api/library/signatures": { ask: (s) => s.ask("person", "POST", "/api/library/signatures", { paths: ["/library/tide/film.yaml"] }) },
  "POST /api/pi/start": { ask: (s) => s.ask("person", "POST", "/api/pi/start", { episode: "lessons/physics/tides" }) },
  "POST /api/pi/stop": { first: (s) => s.ask("person", "POST", "/api/pi/start", { episode: "lessons/physics/tides" }), ask: (s) => s.ask("person", "POST", "/api/pi/stop", { episode: "lessons/physics/tides" }) },
  "PUT /api/person": { ask: (s) => s.ask("person", "PUT", "/api/person", { name: "Ada" }) },
  "PUT /api/channels/:channel/manifest": { ask: (s) => s.ask("person", "PUT", "/api/channels/lessons/manifest", { set: { approach: { direction: "Slow." } } }).catch(() => undefined) },
  "PUT /api/agent/choice": { ask: (s) => s.ask("person", "PUT", "/api/agent/choice", { model: null, effort: null }) },
};

describe("a route said to write nothing in a unit", () => {
  it("is driven here, every one", () => {
    expect(Object.keys(QUIET).sort()).toEqual(Object.keys(CHANGING_ROUTES.writesNothing).sort());
  });
  for (const [route, { unit = EPISODE, first, ask, needs = true }] of Object.entries(QUIET)) {
    it.skipIf(!needs)(`${route}: changes no file a turn is told from`, { timeout: 60_000 }, async () => {
      const keys = { envFile: () => null, fetch: (async () => new Response("{}", { status: 200 })) as typeof fetch };
      const s = await studio({ agent: quietAgent, toolsExtension: FAKE_TOOLS, keys });
      await first?.(s);
      expect(await during(s, unit, () => ask(s))).toEqual({ changed: [], agents: [], unknown: [] });
    });
  }
});

// ── The routes whose writers cannot report ──────────────────────────────────

const UNREPORTED: Record<string, { ask: (s: Studio) => Promise<unknown>; unknown: string[]; claimed: string[] }> = {
  "POST /api/channels/:channel/series/:series/episodes/:episode/snapshot": {
    ask: (s) => s.ask("person", "POST", `${CHANNELS}/snapshot`, {}), unknown: [".snapshots/v1.json", "pipeline.snapshot.yaml"], claimed: [],
  },
};
describe("a route whose writer cannot report", () => {
  for (const [route, { ask, unknown, claimed }] of Object.entries(UNREPORTED)) {
    it(`${route}: claims nothing, and what it wrote is said to be of unknown origin`, { timeout: 60_000 }, async () => {
      const s = await studio({ agent: quietAgent, toolsExtension: FAKE_TOOLS });
      const found = await during(s, EPISODE, async () => {
        s.put(s.episode, "before.md", "the agent's");
        await pause(50);
        await ask(s);
      });
      expect(found).toEqual({ changed: ["before.md", ...unknown, ...claimed].sort(), agents: ["before.md"], unknown });
    });
  }
});

describe("what the engine derives as an episode is read", () => {
  it("is no one's work, whoever reads it, and what the agent makes of it after is the agent's", async () => {
    for (const credential of ["person", "agent"] as const) {
      const s = await studio();
      s.put(s.episode, "artifacts/timing.json", JSON.stringify({ segments: [{ id: "s1", startSec: 0, endSec: 1, durationSec: 1 }] }));
      const file = join(s.episode, "artifacts/episode.json");
      // The gateway reads each unit once as it starts, and derives it then: that is past before the turn.
      await pause(300);
      await s.ask(credential, "GET", CHANNELS);
      rmSync(file);
      const read = await during(s, EPISODE, () => s.ask(credential, "GET", CHANNELS));
      expect(read).toEqual({ changed: ["artifacts/episode.json"], agents: [], unknown: [] });
      rmSync(file);
      const { agents } = await during(s, EPISODE, async () => {
        await s.ask(credential, "GET", CHANNELS);
        writeFileSync(file, "{}");
      });
      expect(agents).toEqual(["artifacts/episode.json"]);
    }
  });
});

/** The stages before one, as if they had been done. */
async function doneBefore(dir: string, episode: Ref, stages: string[]) {
  for (const stageId of stages) {
    const common = { episode, actor: "runtime" as const }, leaseId = `seeded-${stageId}`;
    await appendJournalEvent(dir, { type: "stage-leased", ...common, data: { stageId, leaseId, attemptNumber: 1, ttlMs: 600_000, expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed" } });
    await appendJournalEvent(dir, { type: "stage-started", ...common, data: { stageId, leaseId, attemptNumber: 1 } });
    await appendJournalEvent(dir, { type: "stage-completed", ...common, data: { stageId, leaseId, attemptNumber: 1, outputs: [] } });
  }
}

describe.skipIf(!hasFfmpeg)("a stage that renders, executed in the agent's turn", () => {
  for (const [credential, origin] of [["person", "human"], ["agent", "agent"]] as const) {
    it(`by ${credential === "person" ? "a person" : "the agent"}: each file it places is said once, as ${credential === "person" ? "the person's" : "the agent's"}`, { timeout: 120_000 }, async () => {
      const s = await studio();
      withCut(s);
      const shot = shotUnit("tide", "010-shore", "020-close");
      const dir = join(s.film, "scenes", "010-shore", "shots", "020-close");
      writeFileSync(join(dir, "pipeline.yaml"), "pipeline: film-shot\n");
      await doneBefore(dir, shot, ["plan", "media", "cut"]);
      const taken = (await takeBaseline(s.root, shot, "turn_1"))!;
      const answer = await s.ask(credential, "POST", "/api/channels/tide/series/010-shore/episodes/020-close/stages/render/execute", {}) as { outcome: { status: string } };
      expect(answer.outcome, JSON.stringify(answer)).toMatchObject({ status: "completed" });
      await reconcileTurn(s.root, shot, "turn_1");
      taken.lease.letGo();
      const said = (parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "file-changed" }) as { data: { path: string; origin: string } }[]).map(({ data }) => data);
      const placed = said.filter(({ path }) => path.startsWith("output/"));
      expect(placed.some(({ path }) => path.endsWith(".mp4")) && placed.some(({ path }) => path === "output/current.json"), JSON.stringify(said)).toBe(true);
      expect(new Set(placed.map(({ path }) => path)).size).toBe(placed.length);
      expect([...new Set(said.map((data) => data.origin))]).toEqual([origin]);
    });
  }
});

describe("a tool a person runs", () => {
  it("has its files said once, as the person's, or not at all; and the agent's meanwhile are the agent's", { timeout: 60_000 }, async () => {
    const s = await studio({ agent: quietAgent, toolsExtension: FAKE_TOOLS });
    const found = await during(s, EPISODE, async () => {
      const run = await s.ask("person", "POST", `${CHANNELS}/tool-runs`, { tool: "pva_synthesize_nonverbal_audio", params: { soundId: "writes" } }) as { id: string; state: string };
      s.put(s.episode, "beside.md", "the agent's");
      // Until the run says it ended: how long it takes to load and to write is the machine's.
      let { state } = run;
      while (state === "running") {
        await pause(20);
        ({ state } = await s.ask("person", "GET", `${CHANNELS}/tool-runs/${run.id}`) as { state: string });
      }
      expect(state).toBe("completed");
    });
    expect(found).toEqual({ changed: ["beside.md", "placed.md", "reported.md"], agents: ["beside.md"], unknown: [] });
    const placed = parseJournal(readFileSync(join(s.episode, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "file-changed" }).filter(({ data }) => (data as { path: string }).path === "placed.md");
    expect(placed.map(({ data, correlationId }) => [(data as { origin: string }).origin, /^run_/.test(correlationId!)])).toEqual([["human", true]]);
  });
});

// ── A route that refuses, having written ────────────────────────────────────

describe("a route that writes and then refuses", () => {
  it.skipIf(!hasFfmpeg)("footage: the clips brought in before the one that is not there are the person's", { timeout: 60_000 }, async () => {
    const s = await studio();
    CASES["POST /api/films/:film/footage"]!.first!(s);
    const { changed, agents } = await during(s, FILM, () => s.ask("person", "POST", "/api/films/tide/footage", { files: [join(s.root, "take.mp4"), join(s.root, "missing.mp4")] }, 404));
    expect(changed.length).toBeGreaterThan(2);
    expect(agents).toEqual([]);
  });

  it("a scene whose sequence is refused is not made, and nothing is the agent's", async () => {
    const s = await studio();
    const { changed, agents } = await during(s, FILM, () => s.ask("person", "POST", "/api/films/tide/scenes", { slug: "020-cliff", title: "Cliff", sequence: "Not A Slug" }, 400));
    expect(changed).toEqual([]);
    expect(agents).toEqual([]);
  });

  it("a style: the one moved aside and the one copied before its pin could not be written are the person's", async () => {
    const s = await studio();
    await styled(s);
    rmSync(join(s.film, "source", "pins"), { recursive: true, force: true });
    s.put(s.film, "source/pins", "no folder");
    const id = listStyles(s.root, {}).find((each) => each.levels.includes("film"))!.id;
    const { changed, agents } = await during(s, FILM, () => s.ask("person", "POST", "/api/style/tide/_", { style: id, replace: true }, 500));
    expect(changed.some((name) => name.startsWith(".style-history/"))).toBe(true);
    expect(agents).toEqual([]);
  });

  it("a template of the project whose id is taken: what the agent did to that one is the agent's", async () => {
    const s = await studio();
    await styled(s);
    await s.ask("person", "POST", "/api/styles", { project: "tide", id: "mine", title: "Mine", scope: "project" });
    const { agents } = await during(s, FILM, async () => {
      s.put(s.film, "styles/mine/STYLE.md", "the agent's");
      await s.ask("person", "POST", "/api/styles", { project: "tide", id: "mine", title: "Mine", scope: "project" }, 409);
    });
    expect(agents).toEqual(["styles/mine/STYLE.md"]);
  });
});

describe("with no turn open on the unit", () => {
  it("a person's route looks at nothing of it", async () => {
    const s = await studio();
    s.put(s.episode, "assets/manifest.json", JSON.stringify(attempts));
    const asked = { files: 0 };
    const real = { readdir: fsp.readdir, lstat: fsp.lstat };
    // What is looked at of the unit to tell whose its files are; the gateway's start looks for turns left, too.
    const counted = (call: keyof typeof real) => async (...args: unknown[]) => {
      const stack = new Error().stack ?? "";
      if (String(args[0]).startsWith(s.episode) && /turn-files\.mjs|engine-folder\.mjs/.test(stack) && !stack.includes("turnsLeft") && !stack.includes("recover")) asked.files += 1;
      return (real[call] as (...args: unknown[]) => Promise<unknown>)(...args);
    };
    for (const call of ["readdir", "lstat"] as const) (fsp as unknown as Record<string, unknown>)[call] = counted(call);
    syncBuiltinESMExports();
    try {
      s.put(s.episode, "attempts/script/1/script.md", "one");
      await s.ask("person", "POST", `${CHANNELS}/assets/select`, { attemptId: "b" });
      // A turn open on another unit is none on this one.
      const taken = await takeBaseline(s.root, FILM, "turn_1");
      await s.ask("person", "POST", `${CHANNELS}/assets/select`, { attemptId: "a" });
      taken!.lease.letGo();
    } finally {
      Object.assign(fsp, real);
      syncBuiltinESMExports();
    }
    expect(asked.files).toBe(0);
  });
});
