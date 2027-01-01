// The files that say what a person pays (ADR-0115), through the file routes: a
// `budget:` in a settings.yaml, of any level, is a person's to change, as
// `agent.mode` is; the rest of the file stays the agent's. And the library's
// .render is reached by no link: the prices a person writes there are not the
// agent's, and the records of rented machines are nobody's but the engine's.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { reserveSpend, resolveBudgetEnvelope } from "@studio/contracts/src/budget.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { unitAt } from "../src/events/production-watch.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { agent: "", operator: "" };
const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => {
  mkdirSync(dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
const read = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), "utf-8") : null);
const ask = (who: keyof typeof tokens, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-money-"));
  keys = mkdtempSync(join(tmpdir(), "gw-money-keys-"));
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.operator = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);

beforeEach(() => {
  for (const name of ["harbour", "tide", ".render", "kept"]) rmSync(at(name), { recursive: true, force: true });
  put("harbour/channel.md", "# Harbour\n");
  put("harbour/series/boats/series.md", "# Boats\n");
  put("harbour/series/boats/episodes/one/episode.json", "{}");
  put("harbour/series/boats/episodes/one/journal/events.jsonl", "");
  put("tide/film.yaml", "slug: tide\ntitle: Tide\n");
  put("tide/scenes/shore/scene.yaml", "title: Shore\n");
  put("tide/scenes/shore/shots/close/shot.yaml", "title: Close\n");
});

afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

/** The route of each level's files, and the level's folder. */
const LEVELS: [what: string, route: string, dir: string][] = [
  ["a channel", "/api/channels/harbour", "harbour"],
  ["a series", "/api/channels/harbour/series/boats", "harbour/series/boats"],
  ["an episode", "/api/channels/harbour/series/boats/episodes/one", "harbour/series/boats/episodes/one"],
  ["a film", "/api/channels/tide", "tide"],
  ["a scene", "/api/channels/tide/series/shore", "tide/scenes/shore"],
  ["a shot", "/api/channels/tide/series/shore/episodes/close", "tide/scenes/shore/shots/close"],
];
const FIVE = "budget:\n  currency: USD\n  limitMicros: 5000000\n";

describe("a budget in a settings.yaml", () => {
  for (const [what, route, dir] of LEVELS) {
    it(`${what}'s: the agent neither makes, raises, spoils nor removes one, a person does, and the rest of the file is the agent's`, async () => {
      const file = `${dir}/settings.yaml`;
      const write = (who: keyof typeof tokens, content: string) => ask(who, "PUT", `${route}/files`, { path: "settings.yaml", content });
      const refused = async (answer: ReturnType<typeof ask>, was: string | null) => {
        const res = await answer;
        expect(res.statusCode, res.body).toBe(403);
        expect(res.json()).toMatchObject({ error: "operator", message: expect.stringContaining("budget") });
        expect(read(file)).toBe(was);
      };
      await refused(write("agent", FIVE), null);
      expect((await write("operator", FIVE)).statusCode).toBeLessThan(300);
      await refused(write("agent", FIVE.replace("5000000", "50000000")), FIVE);
      await refused(write("agent", "notes: none\n"), FIVE);
      await refused(write("agent", `${FIVE}: [`), FIVE);
      await refused(ask("agent", "DELETE", `${route}/files?path=settings.yaml`), FIVE);
      await refused(ask("agent", "POST", `${route}/move`, { from: "settings.yaml", to: "old.yaml" }), FIVE);
      const more = `# ours\n${FIVE}notes: seen\n`;
      const kept = await write("agent", more);
      expect(kept.statusCode, kept.body).toBeLessThan(300);
      expect(read(file)).toBe(more);
      // The same budget otherwise written: its keys in another order, on one line.
      const same = await write("agent", "budget: { limitMicros: 5000000, currency: USD } # five\nnotes: seen\n");
      expect(same.statusCode, same.body).toBeLessThan(300);
      await refused(write("agent", "x: &a\n  budget: { limitMicros: 9 }\n<<: *a\n"), "budget: { limitMicros: 5000000, currency: USD } # five\nnotes: seen\n");
    });
  }

  it("is not brought to a level by the agent by a move", async () => {
    const route = "/api/channels/harbour/series/boats";
    put("harbour/series/boats/notes/settings.yaml", FIVE);
    const brought = await ask("agent", "POST", `${route}/move`, { from: "notes/settings.yaml", to: "episodes/one/settings.yaml" });
    expect(brought.statusCode, brought.body).toBe(403);
    put("harbour/series/boats/notes/episode.json", "{}");
    const level = await ask("agent", "POST", `${route}/move`, { from: "notes", to: "episodes/two" });
    expect(level.statusCode, level.body).toBe(403);
  });

  it("is held where an episode keeps its settings through a link", async () => {
    put("harbour/kept/one.yaml", FIVE);
    symlinkSync(at("harbour/kept/one.yaml"), at("harbour/series/boats/episodes/one/settings.yaml"));
    const res = await ask("agent", "PUT", "/api/channels/harbour/files", { path: "kept/one.yaml", content: "notes: none\n" });
    expect(res.statusCode, res.body).toBe(403);
    expect(read("harbour/kept/one.yaml")).toBe(FIVE);
  });
});

// ── Where a unit is, is what holds it to a budget ───────────────────────────

const HARBOUR = "/api/channels/harbour", TIDE = "/api/channels/tide";
const usd = (micros: number) => ({ currency: "USD", micros });
const unitDir = (episode: string, series = "boats") => `harbour/series/${series}/episodes/${episode}`;
const costs = (micros: number) => JSON.stringify({ assets: [{ attempts: [{ cost: usd(micros) }] }] });
/** What a stage asks before it spends, by the real settings and the real ledger. */
const reserve = async (ref: { channel: string; series: string; episode: string }, micros: number) => {
  const { envelope, ledgerDir } = await resolveBudgetEnvelope(root, ref, parseYaml);
  return reserveSpend(ledgerDir, { episode: ref, capability: "image.generate", provider: "fal", estimate: usd(micros), envelope });
};
const move = (who: keyof typeof tokens, route: string, from: string, to: string) => ask(who, "POST", `${route}/move`, { from, to });
/** All that is in the library, but the engine's own locks. */
const tree = () => readdirSync(root, { recursive: true, encoding: "utf-8" }).filter((name) => !name.startsWith(".locks")).sort();

/** The agent is refused it, whole, in the one shape, and what is there is as it was. */
async function refusedWhole(answer: () => ReturnType<typeof ask>, says = "budget") {
  const was = tree();
  const res = await answer();
  expect(res.statusCode, res.body).toBe(403);
  expect(res.json()).toMatchObject({ error: "operator", message: expect.stringContaining(says) });
  expect(validateLevelFiles("FileRefusal", res.json())).toEqual([]);
  expect(tree()).toEqual(was);
}

/** Every move and delete of a folder that would change what holds a unit to a budget, by the level the budget is at. */
const ACTS: [what: string, budgetAt: string, method: "POST" | "DELETE", route: string, from: string, to?: string][] = [
  ["an episode to a series without its series' budget", "harbour/series/boats", "POST", HARBOUR, "series/boats/episodes/one", "series/ships/episodes/one"],
  ["an episode out of its place in its series", "harbour/series/boats", "POST", `${HARBOUR}/series/boats`, "episodes/one", "_one"],
  ["an episode to a series with another budget", "harbour/series/ships", "POST", HARBOUR, "series/boats/episodes/one", "series/ships/episodes/one"],
  ["a series that sets one, renamed", "harbour/series/boats", "POST", HARBOUR, "series/boats", "series/boats2"],
  ["a series that sets one, set aside", "harbour/series/boats", "POST", HARBOUR, "series/boats", "_boats"],
  ["a series that sets one, deleted", "harbour/series/boats", "DELETE", HARBOUR, "series/boats"],
  ["all series, one of them setting one", "harbour/series/boats", "POST", HARBOUR, "series", "_series"],
  ["a series out of the budget of its channel", "harbour", "POST", HARBOUR, "series/boats", "_boats"],
  ["an episode that sets its own, renamed", "harbour/series/boats/episodes/one", "POST", `${HARBOUR}/series/boats`, "episodes/one", "episodes/two"],
  ["an episode that sets its own, deleted", "harbour/series/boats/episodes/one", "DELETE", `${HARBOUR}/series/boats`, "episodes/one"],
  ["a series that holds an episode that sets its own", "harbour/series/boats/episodes/one", "POST", HARBOUR, "series/boats", "series/boats2"],
  ["a shot to a scene without its scene's budget", "tide/scenes/shore", "POST", TIDE, "scenes/shore/shots/close", "scenes/storm/shots/close"],
  ["a shot to a scene with another budget", "tide/scenes/storm", "POST", TIDE, "scenes/shore/shots/close", "scenes/storm/shots/close"],
  ["a shot out of its place", "tide", "POST", `${TIDE}/series/shore`, "shots/close", "_close"],
  ["a shot that sets its own, renamed", "tide/scenes/shore/shots/close", "POST", `${TIDE}/series/shore`, "shots/close", "shots/wide"],
  ["a scene that sets one, renamed", "tide/scenes/shore", "POST", TIDE, "scenes/shore", "scenes/shore2"],
  ["a scene that sets one, set aside", "tide/scenes/shore", "POST", TIDE, "scenes/shore", "_shore"],
  ["a scene that sets one, deleted", "tide/scenes/shore", "DELETE", TIDE, "scenes/shore"],
  ["a scene out of the budget of its film", "tide", "POST", TIDE, "scenes/shore", "_shore"],
  ["all scenes, one of them setting one", "tide/scenes/shore", "DELETE", TIDE, "scenes"],
];

describe("a move or a delete that would change what holds a unit to a budget", () => {
  it("is asked for by the two routes of a level's files alone: no other source of the gateway moves a folder, or takes one that holds something", () => {
    const src = fileURLToPath(new URL("../src/", import.meta.url));
    const found = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter((name) => name.endsWith(".ts")).flatMap((name) =>
      [...readFileSync(join(src, name), "utf-8").matchAll(/^(?!\s*(?:\/\/|\*)).*?\b(takeFolder|moveFolder|moveFile|deleteFile)\((.*)/gm)].map(([, by, given]) => `${name.split(sep).join("/")}: ${by}${given!.includes("empty: true") ? " (empty)" : ""}`)).sort();
    expect(found).toEqual([
      "routes/workspace-files.ts: deleteFile",
      "routes/workspace-files.ts: moveFile",
      "workspace/create-units.ts: takeFolder (empty)",
      "workspace/made-style.ts: takeFolder (empty)",
      // A folder of the store of media, in the unit's .cache.
      "workspace/media-store.ts: takeFolder",
      "workspace/media-store.ts: takeFolder",
    ]);
  });

  beforeEach(() => {
    put("harbour/series/ships/series.md", "# Ships\n");
    put("harbour/series/ships/episodes/first/episode.json", "{}");
    put("tide/scenes/storm/scene.yaml", "title: Storm\n");
    put("tide/scenes/storm/shots/sea/shot.yaml", "title: Sea\n");
  });

  for (const [what, budgetAt, method, route, from, to] of ACTS) {
    it(`${what}: the agent is refused, a person is not`, async () => {
      put(`${budgetAt}/settings.yaml`, FIVE);
      const act = (who: keyof typeof tokens) => (method === "POST" ? move(who, route, from, to!) : ask(who, "DELETE", `${route}/files?path=${from}&recursive=true`));
      await refusedWhole(() => act("agent"));
      const res = await act("operator");
      expect(res.statusCode, res.body).toBeLessThan(300);
    });
  }

  it("is refused where the other budget says the same: what counts against it is not", async () => {
    for (const dir of ["harbour/series/boats", "harbour/series/ships", "tide/scenes/shore", "tide/scenes/storm"]) put(`${dir}/settings.yaml`, FIVE);
    await refusedWhole(() => move("agent", HARBOUR, "series/boats/episodes/one", "series/ships/episodes/one"));
    await refusedWhole(() => move("agent", TIDE, "scenes/shore/shots/close", "scenes/storm/shots/close"));
  });

  it("is refused of a level kept elsewhere, by the link to it, where it sets one or is held to one", async () => {
    put("harbour/kept/two/episode.json", "{}");
    symlinkSync(at("harbour/kept/two"), at(unitDir("two")));
    const act = () => move("agent", HARBOUR, "series/boats/episodes/two", "series/boats/episodes/three");
    put("harbour/kept/two/settings.yaml", FIVE);
    await refusedWhole(act);
    // Its settings are a person's file, which the link's going would leave behind: that is said first (ADR-0073).
    await refusedWhole(() => ask("agent", "DELETE", `${HARBOUR}/files?path=series/boats/episodes/two`), "a person's file");
    await refusedWhole(() => move("agent", HARBOUR, "kept/two", "kept/three"));
    rmSync(at("harbour/kept/two/settings.yaml"));
    put("harbour/series/boats/settings.yaml", FIVE);
    // Held to one by its series alone: its folder, moved from where the link leads, would be held to none.
    await refusedWhole(() => move("agent", HARBOUR, "kept/two", "kept/three"));
    await refusedWhole(() => move("agent", HARBOUR, "series/boats/episodes/two", "series/ships/episodes/two"));
    const same = await act();
    expect(same.statusCode, same.body).toBeLessThan(300);
  });

  it("is refused where one of the names a folder comes to be read by is held to another budget, and not for a name it had", async () => {
    const [boats, ships] = ["harbour/series/boats", "harbour/series/ships"];
    put(`${boats}/settings.yaml`, FIVE);
    // Two links that lead to nothing yet, one in a series with the budget and one in a series with none.
    mkdirSync(at("harbour/kept"), { recursive: true });
    for (const series of [boats, ships]) symlinkSync(at("harbour/kept/x"), at(`${series}/episodes/later`));
    rmSync(at(unitDir("one"), "journal"), { recursive: true });
    await refusedWhole(() => move("agent", HARBOUR, "series/boats/episodes/one", "kept/x"), "(ADR-0");
    for (const series of [boats, ships]) rmSync(at(`${series}/episodes/later`));
    // An episode kept elsewhere that is read in two series: renamed in the one, it stays as it was in the other.
    put("harbour/kept/two/episode.json", "{}");
    for (const series of [boats, ships]) symlinkSync(at("harbour/kept/two"), at(`${series}/episodes/two`));
    const res = await move("agent", HARBOUR, "series/ships/episodes/two", "series/ships/episodes/three");
    expect(res.statusCode, res.body).toBeLessThan(300);
  });

  it("is refused where the unit spent under its budget: a delete with its ledger", async () => {
    put("harbour/series/boats/settings.yaml", FIVE);
    expect(await reserve({ channel: "harbour", series: "boats", episode: "one" }, 4_000_000)).toMatchObject({ ok: true });
    const act = (who: keyof typeof tokens, episode: string) => ask(who, "DELETE", `${HARBOUR}/series/boats/files?path=episodes/${episode}&recursive=true`);
    await refusedWhole(() => act("agent", "one"));
    expect((await act("operator", "one")).statusCode).toBeLessThan(300);
    // One whose ledger cannot be read may have spent, and one with a call of no known price has.
    rmSync(at(`${unitDir("three")}`), { recursive: true, force: true });
    mkdirSync(at(`${unitDir("three")}/journal/events.jsonl`), { recursive: true });
    put(`${unitDir("three")}/episode.json`, "{}");
    // That it cannot be told whether work is under way there is said first (ADR-0141).
    await refusedWhole(() => act("agent", "three"), "whose journal cannot be read");
    put(`${unitDir("four")}/episode.json`, "{}");
    const { ledgerDir } = await resolveBudgetEnvelope(root, { channel: "harbour", series: "boats", episode: "four" }, parseYaml);
    expect(await reserveSpend(ledgerDir, { episode: { channel: "harbour", series: "boats", episode: "four" }, capability: "image.generate", provider: "fal", estimate: usd(0), priced: false, unpricedBecause: "no price is known", envelope: null })).toMatchObject({ ok: true });
    await refusedWhole(() => act("agent", "four"));
    // One that spent nothing is the agent's to take away.
    put(`${unitDir("two")}/episode.json`, "{}");
    const none = await act("agent", "two");
    expect(none.statusCode, none.body).toBeLessThan(300);
  });

  it("leaves a unit held as it was: the limit, and what counts against it", async () => {
    put("harbour/series/boats/settings.yaml", FIVE);
    const ref = { channel: "harbour", series: "boats", episode: "one" };
    expect(await reserve(ref, 4_000_000)).toMatchObject({ ok: true });
    await refusedWhole(() => move("agent", HARBOUR, "series/boats/episodes/one", "series/ships/episodes/one"));
    expect(await reserve(ref, 4_000_000)).toMatchObject({ ok: false, code: "BUDGET_EXCEEDED" });
  });

  it("is the agent's where the budget stays what it is, or there is none", async () => {
    const passes = async (answer: ReturnType<typeof ask>) => { const res = await answer; expect(res.statusCode, res.body).toBeLessThan(300); };
    // None anywhere: as before.
    await passes(move("agent", HARBOUR, "series/boats/episodes/one", "series/ships/episodes/one"));
    await passes(move("agent", HARBOUR, "series/ships", "series/boats2"));
    // The same one holds both places, and what was spent goes along.
    put("harbour/settings.yaml", FIVE);
    expect(await reserve({ channel: "harbour", series: "boats2", episode: "one" }, 4_000_000)).toMatchObject({ ok: true });
    await passes(move("agent", HARBOUR, "series/boats2/episodes/one", "series/boats/episodes/one"));
    expect(await reserve({ channel: "harbour", series: "boats", episode: "one" }, 4_000_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
    put("tide/settings.yaml", FIVE);
    await passes(move("agent", TIDE, "scenes/shore/shots/close", "scenes/storm/shots/close"));
    await passes(move("agent", TIDE, "scenes/shore", "scenes/strand"));
    // And what is no unit: a folder of notes.
    put("tide/notes/a.md", "a\n");
    await passes(move("agent", TIDE, "notes", "old-notes"));
  });
});

describe("a name that is no unit's in a channel", () => {
  it("is none to who reads a budget or its ledger either: whatever the agent puts there, nothing is reserved by it", async () => {
    put("harbour/settings.yaml", FIVE);
    const theirs = FIVE.replace("5000000", "5000000000");
    put("harbour/draft/settings.yaml", theirs);
    // However it came there: the agent writes none (below).
    put("harbour/series/_/settings.yaml", theirs);
    put("harbour/series/boats/episodes/_/settings.yaml", theirs);
    put("harbour/series/_x/episodes/_/settings.yaml", theirs);
    for (const [series, episode] of [["_", "_"], ["_", "one"], ["boats", "_"], ["_x", "_"], ["_x", "one"], ["boats", "_x"], ["boats", ".x"]] as const) {
      await expect(reserve({ channel: "harbour", series, episode }, 50_000_000), `${series}/${episode}`).rejects.toMatchObject({ code: "UNIT_NAME" });
      const res = await ask("agent", "GET", `${HARBOUR}/series/${series}/episodes/${episode}/budget`);
      expect(res.statusCode, res.body).toBe(400);
    }
    expect(await reserve({ channel: "harbour", series: "boats", episode: "one" }, 50_000_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
  });

  it("is given no budget by the agent, nor is any other folder of a project: so a person who renames one is not held to it", async () => {
    const theirs = FIVE.replace("5000000", "5000000000");
    for (const [route, base] of [[HARBOUR, "harbour"], [TIDE, "tide"]] as const) {
      for (const folder of ["series/_", "series/_x/episodes/one", "scenes/_", "draft", "notes/deep/er", "sources/one", "episodes"]) {
        const path = `${folder}/settings.yaml`;
        await refusedWhole(() => ask("agent", "PUT", `${route}/files`, { path, content: theirs }));
        await refusedWhole(() => ask("agent", "PUT", `${route}/file/${path}`, { content: theirs }));
        const free = await ask("agent", "PUT", `${route}/files`, { path: `${folder}/mine.yaml`, content: theirs });
        expect(free.statusCode, free.body).toBeLessThan(300);
        await refusedWhole(() => move("agent", route, `${folder}/mine.yaml`, path));
        // A person's, there already: neither changed nor taken away; the rest of it is the agent's.
        put(`${base}/${path}`, FIVE);
        await refusedWhole(() => ask("agent", "PUT", `${route}/files`, { path, content: theirs }));
        await refusedWhole(() => ask("agent", "DELETE", `${route}/files?path=${path}`));
        const same = await ask("agent", "PUT", `${route}/files`, { path, content: `# ours\n${FIVE}` });
        expect(same.statusCode, same.body).toBeLessThan(300);
        const person = await ask("operator", "PUT", `${route}/files`, { path, content: theirs });
        expect(person.statusCode, person.body).toBeLessThan(300);
      }
    }
  });

  it("has settings that go with it to no level: the agent's move, or rename, of what holds them is refused", async () => {
    const theirs = FIVE.replace("5000000", "5000000000");
    mkdirSync(at("harbour/series/boats/episodes"), { recursive: true });
    // Each: where the agent wrote them, what it moves, and where to. A folder set aside, one that is none, and one that holds it.
    const brought: [route: string, settings: string, from: string, to: string][] = [
      [HARBOUR, "series/_/settings.yaml", "series/_", "series/new"],
      [HARBOUR, "series/_x/settings.yaml", "series/_x", "series/new"],
      [HARBOUR, "draft/settings.yaml", "draft", "series/new"],
      [HARBOUR, "series/_/episodes/one/settings.yaml", "series/_", "series/new"],
      [HARBOUR, "series/_/episodes/one/settings.yaml", "series/_/episodes/one", "series/boats/episodes/new"],
      [HARBOUR, "series/_/episodes/one/settings.yaml", "series/_/episodes", "series/ships/episodes"],
      [HARBOUR, "series/boats/episodes/_/settings.yaml", "series/boats/episodes/_", "series/boats/episodes/new"],
      [HARBOUR, "series/_/settings.yaml", "series/_/settings.yaml", "series/ships/settings.yaml"],
      [`${HARBOUR}/series/boats`, "episodes/_x/settings.yaml", "episodes/_x", "episodes/new"],
      [TIDE, "scenes/_/settings.yaml", "scenes/_", "scenes/new"],
      [TIDE, "scenes/shore/shots/_/settings.yaml", "scenes/shore/shots/_", "scenes/shore/shots/new"],
      [TIDE, "scenes/_x/shots/one/settings.yaml", "scenes/_x", "scenes/new"],
      [TIDE, "draft/settings.yaml", "draft", "scenes/shore/shots/new"],
    ];
    put("harbour/series/ships/series.md", "# Ships\n");
    for (const [route, settings, from, to] of brought) {
      const base = route === TIDE ? "tide" : route === HARBOUR ? "harbour" : "harbour/series/boats";
      // Without a budget it is the agent's to write; with one, a person's or a shell's.
      const written = await ask("agent", "PUT", `${route}/files`, { path: settings, content: "notes: mine\n" });
      expect(written.statusCode, `${settings}: ${written.body}`).toBeLessThan(300);
      put(`${base}/${settings}`, theirs);
      await refusedWhole(() => move("agent", route, from, to), "(ADR-0");
      expect(existsSync(at(base, to)), to).toBe(false);
      const [top] = settings.split("/").flatMap((name, i, all) => (/^[_d]/.test(name) && name !== "episodes" ? [all.slice(0, i + 1).join("/")] : []));
      rmSync(at(base, top!), { recursive: true });
    }
    // And where no folder of series is there yet, one brought whole.
    put("harbour/later/boats/settings.yaml", theirs);
    renameSync(at("harbour/series"), at("harbour/was"));
    await refusedWhole(() => move("agent", HARBOUR, "later", "series"), "(ADR-0");
  });

  it("loses nothing of a folder a library already holds: its files are the channel's, and a person's rename makes a unit of it, with what was spent", async () => {
    const [was, now] = ["series/boats/episodes/_", "series/boats/episodes/found"];
    put(`harbour/${was}/episode.json`, "{}");
    put(`harbour/${was}/settings.yaml`, FIVE);
    put(`harbour/${was}/notes.md`, "ours\n");
    const ref = { channel: "harbour", series: "boats", episode: "found" };
    expect(await reserveSpend(at("harbour", was), { episode: ref, capability: "image.generate", provider: "fal", estimate: usd(4_000_000), envelope: null })).toMatchObject({ ok: true });
    for (const who of ["agent", "operator"] as const) {
      expect((await ask(who, "GET", `${HARBOUR}/series/boats/episodes/_/files`)).statusCode, who).toBe(400);
      const res = await ask(who, "PUT", `${HARBOUR}/files`, { path: `${was}/notes.md`, content: `${who}\n` });
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    await refusedWhole(() => move("agent", HARBOUR, was, now), "(ADR-0");
    const res = await move("operator", HARBOUR, was, now);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(read(`harbour/${now}/notes.md`)).toBe("operator\n");
    expect(await reserve(ref, 2_000_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await reserve(ref, 1_000_000)).toMatchObject({ ok: true });
  });

  it("is a film's own level by its name, and not a folder so called", async () => {
    mkdirSync(at("tide/scenes/_/shots/_"), { recursive: true });
    mkdirSync(at("harbour/series/_/episodes/_"), { recursive: true });
    for (const folder of ["tide/scenes/_", "tide/scenes/shore/shots/_", "tide/scenes/_/shots/close", "harbour/series/_/episodes/_", "harbour/series/boats/episodes/_x"]) expect(unitAt(root, folder), folder).toBeNull();
    expect(unitAt(root, "tide/scenes/shore")).toEqual({ channel: "tide", series: "shore", episode: "_" });
  });

  it("is a film's own level in a film, as before", async () => {
    put("tide/settings.yaml", FIVE);
    for (const [series, episode] of [["_", "_"], ["shore", "_"], ["shore", "close"]] as const) {
      expect(await reserve({ channel: "tide", series, episode }, 50_000_000), `${series}/${episode}`).toMatchObject({ code: "BUDGET_EXCEEDED" });
    }
  });
});

// ── What was spent before there was a ledger ────────────────────────────────

describe("older spend in a unit's assets/manifest.json", () => {
  const route = `${HARBOUR}/series/boats/episodes/one`;
  const manifest = `${unitDir("one")}/assets/manifest.json`;
  const ref = { channel: "harbour", series: "boats", episode: "one" };
  const carriedIn = () => (read(`${unitDir("one")}/journal/events.jsonl`) ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter(({ type }) => type === "spend-carried");
  const passes = async (answer: ReturnType<typeof ask>) => { const res = await answer; expect(res.statusCode, res.body).toBeLessThan(300); };
  beforeEach(() => put("harbour/series/boats/settings.yaml", FIVE));

  const WAYS: Record<string, () => ReturnType<typeof ask>> = {
    "written over": () => ask("agent", "PUT", `${route}/files`, { path: "assets/manifest.json", content: "{}" }),
    "written over as one file of a level above": () => ask("agent", "PUT", `${HARBOUR}/files`, { path: "series/boats/episodes/one/assets/manifest.json", content: "{}" }),
    "written over by the editor's route": () => ask("agent", "PUT", `${route}/file/assets/manifest.json`, { content: "{}" }),
    deleted: () => ask("agent", "DELETE", `${route}/files?path=assets/manifest.json`),
    moved: () => move("agent", route, "assets/manifest.json", "assets/old.json"),
    "taken with its folder": () => ask("agent", "DELETE", `${route}/files?path=assets&recursive=true`),
    "moved with its folder": () => move("agent", route, "assets", "old-assets"),
  };
  for (const [what, act] of Object.entries(WAYS)) {
    it(`counts when the agent has the file ${what}`, async () => {
      put(manifest, costs(4_900_000));
      const res = await act();
      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(await reserve(ref, 4_000_000)).toMatchObject({ ok: false, code: "BUDGET_EXCEEDED" });
      expect(await reserve(ref, 100_000)).toMatchObject({ ok: true });
      expect(carriedIn()).toHaveLength(1);
    });
  }

  it("counts what was there, never what the agent writes: a cost it brings holds nothing back", async () => {
    for (const was of [null, costs(400_000)]) {
      rmSync(at(unitDir("one"), "journal"), { recursive: true, force: true });
      rmSync(at(manifest), { force: true });
      if (was !== null) put(manifest, was);
      await passes(ask("agent", "PUT", `${route}/files`, { path: "assets/manifest.json", content: costs(9_000_000_000) }));
      expect(await reserve(ref, 4_600_000)).toMatchObject({ ok: true });
      expect(await reserve(ref, 500_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
    }
  });

  it("counts where the unit's assets are kept elsewhere, through a link, and written there", async () => {
    put("harbour/kept/assets/manifest.json", costs(4_900_000));
    symlinkSync(at("harbour/kept/assets"), at(unitDir("one"), "assets"));
    await passes(ask("agent", "PUT", `${HARBOUR}/files`, { path: "kept/assets/manifest.json", content: "{}" }));
    expect(await reserve(ref, 4_000_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
  });

  it("counts after its unit was moved, whatever the file says since", async () => {
    rmSync(at("harbour/series/boats/settings.yaml"));
    rmSync(at(unitDir("one"), "journal"), { recursive: true });
    put(manifest, costs(4_900_000));
    await passes(move("agent", HARBOUR, "series/boats/episodes/one", "_one"));
    expect(read("harbour/_one/journal/events.jsonl")).toContain("spend-carried");
  });

  it("is taken in by the first look at the budget, whoever asks", async () => {
    put(manifest, costs(4_900_000));
    await passes(ask("agent", "GET", `${route}/budget`));
    expect(carriedIn()).toMatchObject([{ data: { byCurrency: { USD: 4_900_000 } } }]);
    // A change made on the disk, by no route.
    put(manifest, "{}");
    expect(await reserve(ref, 4_000_000)).toMatchObject({ code: "BUDGET_EXCEEDED" });
  });

  it("that cannot be read is not the agent's to replace", async () => {
    put(manifest, "{");
    const res = await WAYS["written over"]!();
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ error: "operator", message: expect.stringContaining("assets/manifest.json") });
    expect(read(manifest)).toBe("{");
    expect((await ask("operator", "PUT", `${route}/files`, { path: "assets/manifest.json", content: "{}" })).statusCode).toBeLessThan(300);
  });
});

describe("a budget that cannot be told", () => {
  it("is said with the settings file and its level, not the ledger's", async () => {
    put("harbour/series/boats/settings.yaml", "budget: [\n");
    const res = await ask("agent", "GET", `${HARBOUR}/series/boats/episodes/one/budget`);
    expect(res.statusCode, res.body).toBe(500);
    expect(res.json().message).toContain("harbour/series/boats/settings.yaml");
    expect(res.json().message).toContain("series");
    expect(res.json().message).not.toContain("ledger");
  });
});

describe("what the library's .render keeps, reached from a channel through a link", () => {
  const route = "/api/channels/harbour/files";
  it("a person's prices are not the agent's to write", async () => {
    for (const name of ["machines.json", "worldlabs-atlas.json", "settings.yaml"]) {
      const [text, other] = name === "settings.yaml" ? [FIVE, "notes: none\n"] : ["{}", "{ }"];
      put(`harbour/kept/${name}`, text);
      mkdirSync(at(".render"), { recursive: true });
      symlinkSync(at(`harbour/kept/${name}`), at(".render", name));
      const path = `kept/${name}`;
      for (const res of [await ask("agent", "PUT", route, { path, content: other }), await ask("agent", "DELETE", `${route}?path=${path}`)]) {
        expect(res.statusCode, `${name}: ${res.body}`).toBe(403);
        expect(res.json().error).toBe("operator");
      }
      expect(read(`harbour/${path}`)).toBe(text);
      expect((await ask("operator", "PUT", route, { path, content: other })).statusCode, name).toBeLessThan(300);
    }
  });

  it("the records of rented machines are nobody's", async () => {
    put("harbour/kept/leases/a.json", "{}");
    put("harbour/kept/speeds.json", "{}");
    put("harbour/kept/approvals/cloud-gpu.json", "{}");
    mkdirSync(at(".render"), { recursive: true });
    symlinkSync(at("harbour/kept/leases"), at(".render/leases"));
    symlinkSync(at("harbour/kept/approvals"), at(".render/approvals"));
    symlinkSync(at("harbour/kept/speeds.json"), at(".render/rented-speeds.json"));
    for (const path of ["kept/leases/a.json", "kept/speeds.json", "kept/approvals/cloud-gpu.json"]) for (const who of ["agent", "operator"] as const) {
      const res = await ask(who, "PUT", route, { path, content: "{ }" });
      expect(res.statusCode, `${path}: ${res.body}`).toBe(403);
      expect(res.json()).toMatchObject({ error: "ENGINE_RECORD", details: { record: "rentals" } });
      expect(validateLevelFiles("EngineRecordRefusal", res.json())).toEqual([]);
      expect(read(`harbour/${path}`)).toBe("{}");
    }
  });

  it(".render is no channel: no route of a level's files reaches it", async () => {
    put(".render/machines.json", "{}");
    for (const channel of [".render", "%2erender"]) {
      const res = await ask("agent", "PUT", `/api/channels/${channel}/files`, { path: "machines.json", content: "{ }" });
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    }
    expect(read(".render/machines.json")).toBe("{}");
  });
});
