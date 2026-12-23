// ---------------------------------------------------------------------------
// Whose the work of each route is, while a turn of the agent is open (ADR-0090)
// ---------------------------------------------------------------------------
// Every route of the gateway that is asked to change something is in one of
// three lists (journal/person-writes.ts), and each that writes a unit's files
// by itself is asked here twice, on a real gateway with a turn open on the
// unit: by a person, and none of what it wrote is said to be the agent's; with
// the agent's credential, and all of it is.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { musicReadiness } from "@studio/episode";
import { createFilm, createScene, createShot, editCut, filmUnit, readFootage, shotUnit } from "@studio/film";
import { applyStyle, listStyles } from "@studio/style";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { reconcileTurn, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { CHANGING_ROUTES } from "../src/journal/person-writes.js";
import { createGateway } from "../src/server.js";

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

async function studio() {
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
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const ask = async (credential: "person" | "agent", method: string, url: string, payload?: object) => {
    const response = await gateway.app.inject({ method: method as "POST", url, headers: { authorization: `Bearer ${credential === "person" ? operator : token}` }, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300);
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
    if ([".cache", ".cut", ".locks", ".revisions", "journal", "attempts"].includes(entry.name)) continue;
    if (entry.isDirectory()) for (const [at, content] of tree(dir, name)) found.set(at, content);
    else found.set(name, readFileSync(join(dir, name), "latin1"));
  }
  return found;
}

/** Ask during a turn of the agent on the unit, and say what changed on disk and what is said to be the agent's. */
async function during(s: Studio, unit: Ref, work: () => Promise<unknown>) {
  const dir = unit === FILM ? s.film : s.episode;
  const before = tree(dir);
  const said = () => parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "file-changed" }) as { data: { path: string; to?: string } }[];
  const already = said().length;
  const taken = await takeBaseline(s.root, unit, "turn_1");
  try {
    await work();
  } finally {
    taken!.lease.letGo();
  }
  const after = tree(dir);
  await reconcileTurn(s.root, unit, "turn_1");
  return {
    changed: [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort(),
    agents: said().slice(already).flatMap(({ data }) => [data.path, ...(data.to ? [data.to] : [])]).sort(),
  };
}

interface Case {
  unit: Ref;
  /** Done before the turn. */
  first?: (s: Studio) => unknown;
  ask: (s: Studio, credential: "person" | "agent") => Promise<unknown>;
  needs?: boolean;
}
const spawned = async (s: Studio, credential: "person" | "agent", quality: string) => {
  const ended = new Promise<void>((resolve, reject) => {
    s.gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => {
      if (event.type === "render.completed") resolve();
      if (event.type === "render.failed") reject(new Error(JSON.stringify(event.data)));
    } });
  });
  await s.ask(credential, "POST", `${FILM_UNIT}/cut/render`, { quality });
  await ended;
};
const withCut = (s: Studio) => {
  editCut(s.root, shotUnit("tide", "010-shore", "020-close"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 6 } }]);
  editCut(s.root, filmUnit("tide"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#305020" }, duration: 6 } }]);
};
const revision = (s: Studio) => (JSON.parse(readFileSync(join(s.film, "artifacts", "cut.json"), "utf-8")) as { revision: number }).revision;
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
  "POST /api/films/:film/units/:scene/:shot/cut/assemble": { unit: FILM, ask: (s, by) => s.ask(by, "POST", `${FILM_UNIT}/cut/assemble`, {}) },
  "POST /api/films/:film/units/:scene/:shot/cut/frame": { unit: FILM, first: withCut, needs: hasFfmpeg, ask: (s, by) => s.ask(by, "POST", `${FILM_UNIT}/cut/frame`, { frame: 1, width: 160 }) },
  "POST /api/films/:film/units/:scene/:shot/cut/render": { unit: FILM, first: withCut, needs: hasFfmpeg, ask: (s, by) => spawned(s, by, "preview") },
  "PUT /api/films/:film/units/:scene/:shot/manifest": { unit: FILM, ask: (s, by) => s.ask(by, "PUT", `${FILM_UNIT}/manifest`, { set: { title: "High tide" } }) },
  "PUT /api/films/:film/units/:scene/:shot/control": { unit: FILM, ask: (s, by) => s.ask(by, "PUT", `${FILM_UNIT}/control`, { shots: "by-hand" }) },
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
  "POST /api/channels/:channel/series/:series/episodes/:episode/snapshot": { unit: EPISODE, ask: (s, by) => s.ask(by, "POST", `${CHANNELS}/snapshot`, {}) },
};
/** Driven elsewhere, on what each needs: a pipeline's takes, and a cut held for a lock. */
const ELSEWHERE: Record<string, string> = {
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/select": "take-routes.test.ts",
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/execute": "take-routes.test.ts",
  "POST /api/channels/:channel/series/:series/episodes/:episode/execute": "take-routes.test.ts",
  "POST /api/films/:film/units/:scene/:shot/cut/accept": "below",
};

describe("the gateway's routes that are asked to change something", () => {
  it("are each in one list, which says what it writes in a unit, and no list names another", async () => {
    const { gateway } = await studio();
    const routes = [...new Set(gateway.routes.filter(({ method }) => ["POST", "PUT", "PATCH", "DELETE"].includes(method)).map(({ method, url }) => `${method} ${url}`))].sort();
    const { writes, keptByHistory, writesNothing } = CHANGING_ROUTES;
    const listed = [...writes, ...keptByHistory, ...Object.keys(writesNothing)];
    expect(listed.filter((route, i) => listed.indexOf(route) !== i), "in two lists").toEqual([]);
    expect(routes.filter((route) => !listed.includes(route)), "in no list: say in journal/person-writes.ts what it writes").toEqual([]);
    expect(listed.filter((route) => !routes.includes(route)), "no route of the gateway").toEqual([]);
    expect(Object.values(writesNothing).every((why) => why.length > 0)).toBe(true);
    expect(writes.filter((route) => !(route in CASES) && !(route in ELSEWHERE)), "not driven by a test").toEqual([]);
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

  it("POST …/cut/accept: a person's record of the cut is not the agent's, whose change of the cut is", async () => {
    const s = await studio();
    withCut(s);
    const { agents } = await during(s, FILM, async () => {
      const cut = JSON.parse(readFileSync(join(s.film, "artifacts", "cut.json"), "utf-8")) as Record<string, unknown>;
      writeFileSync(join(s.film, "artifacts", "cut.json"), JSON.stringify({ ...cut, revision: 9 }));
      await s.ask("person", "POST", `${FILM_UNIT}/cut/accept`);
    });
    expect(agents).toEqual(["artifacts/cut.json"]);
  });

  it.skipIf(!canRender)("takes only its own files for the person's: what the agent writes while it works is the agent's", { timeout: 120_000 }, async () => {
    const s = await studio();
    s.put(s.episode, "music/a.strudel", PIECE);
    s.put(s.episode, "script.md", "one");
    s.put(s.episode, "assets/sounds/old.wav", "one");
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
