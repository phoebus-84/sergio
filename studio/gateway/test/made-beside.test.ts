// A channel, a series, an episode, a film, a scene, a shot, and a style applied
// to one or kept as a template, are made for the agent beside another
// process that moves things in the library: looked at again, they are made; and
// one that is refused leaves nothing where it was to be (contracts doors.mjs).
//
// The other process is told of here, as it tells of itself, while the library
// is looked at: no clock is counted on.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../../agent/src/workspace-authoring.js";
import { createFilm } from "@studio/film";
import { askedThrough, atTheDoors, inOneGo, looks } from "@studio/contracts/src/doors.mjs";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { movesBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { syncStylePin } from "@studio/style";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let top: string;
let root: string;
let moves: ReturnType<typeof movesBeside>;
const at = (...parts: string[]) => join(root, ...parts);
let person = "";
const post = (url: string, payload: object, by = "the-agent") => gateway.app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${by}` } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  moves = movesBeside(() => root);
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-made-beside-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  gateway = await createGateway(config, "the-agent");
  await gateway.app.ready();
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
}, 60_000);
beforeEach(() => { moves.left = 0; });
afterAll(async () => {
  await gateway?.app.close();
  moves?.end();
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const KINDS: [kind: string, dir: (name: string) => string, ask: (name: string) => [url: string, payload: object]][] = [
  ["a channel", (name) => name, (slug) => ["/api/channels", { slug, title: "New" }]],
  ["a series", (name) => `harbour/series/${name}`, (slug) => ["/api/channels/harbour/series", { slug, title: "New" }]],
  ["an episode", (name) => `harbour/series/boats/episodes/${name}`, (slug) => ["/api/channels/harbour/series/boats/episodes", { slug, title: "New" }]],
  ["an episode begun by the runtime", (name) => `harbour/series/boats/episodes/${name}`, (name) => [`/api/channels/harbour/series/boats/episodes/${name}/init`, {}]],
  ["a film", (name) => name, (slug) => ["/api/films", { slug, title: "New" }]],
  ["a film made with a style", (name) => name, (slug) => ["/api/films", { slug, title: "New", style: "risograph" }]],
  ["a scene", (name) => `tide/scenes/${name}`, (slug) => ["/api/films/tide/scenes", { slug, title: "New", sequence: "one" }]],
  ["a shot", (name) => `tide/scenes/storm/shots/${name}`, (slug) => ["/api/films/tide/scenes/storm/shots", { slug, title: "New", source: "footage" }]],
  ["a style kept as a template", (name) => `_styles/${name}`, (id) => ["/api/styles", { project: "tide", id }]],
];

describe.each(KINDS)("%s", (kind, dir, ask) => {
  const word = kind.replaceAll(" ", "-");
  const beside = (name: string) => { try { return readdirSync(join(at(dir(name)), "..")).filter((each) => each.includes(name)); } catch { return []; } };
  beforeAll(async () => {
    moves.left = 0;
    if (!existsSync(at("harbour"))) expect((await post("/api/channels", { slug: "harbour", title: "Harbour" })).statusCode).toBe(201);
    if (!existsSync(at("harbour/series/boats"))) expect((await post("/api/channels/harbour/series", { slug: "boats", title: "Boats" })).statusCode).toBe(201);
    if (existsSync(at("tide"))) return;
    for (const [url, payload] of [["/api/films", { slug: "tide", title: "Tide", style: "risograph" }], ["/api/films/tide/scenes", { slug: "storm", title: "Storm" }]] as const) {
      expect((await post(url, payload)).statusCode).toBe(201);
    }
  });

  it("is made though something is moved while the library is looked at, time and again", async () => {
    for (let n = 1; n <= 6; n += 1) {
      moves.left = 4 * n;
      const made = await post(...ask(`${word}-${n}`));
      expect(made.statusCode, made.body).toBeLessThan(300);
      expect(moves.left).toBe(0);
      expect(existsSync(at(dir(`${word}-${n}`)))).toBe(true);
      expect(beside(`${word}-${n}`)).toEqual([`${word}-${n}`]);
    }
  });

  it("is refused where the moves never end, and leaves nothing where it was to be", async () => {
    const most = looks.most;
    looks.most = 3;
    moves.left = Infinity;
    const names = [`${word}-never`, `${word}-nor-this`];
    try {
      for (const name of names) {
        const refused = await post(...ask(name));
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ error: "FILE_BUSY" });
        expect(beside(name)).toEqual([]);
      }
    } finally {
      looks.most = most;
    }
    // Each name is free: for a person, and for the agent.
    moves.left = 0;
    for (const [i, by] of [person, "the-agent"].entries()) {
      const again = await post(...ask(names[i]!), by);
      expect(again.statusCode, again.body).toBeLessThan(300);
    }
  });
}, 60_000);

it.each<[string, (name: string) => string, (name: string) => [string, object]]>([
  ["a film", (name) => name, (slug) => ["/api/films", { slug, title: "New", style: "risograph" }]],
  ["a channel", (name) => name, (slug) => ["/api/channels", { slug, title: "New", style: "risograph" }]],
  ["a series", (name) => `harbour/series/${name}`, (slug) => ["/api/channels/harbour/series", { slug, title: "New", style: "risograph" }]],
])("%s asked for with a style: made whole beside a move told once it is there; where the moves never end from then on, it stays without its style, and that is said", async (what, dir, ask) => {
  const word = what.replaceAll(" ", "-");
  const style = (name: string) => existsSync(at(dir(name), "style/style.yaml"));
  try {
    for (const [name, left] of [[`${word}-once`, 5], [`${word}-unstyled`, Infinity]] as const) {
      moves.left = left;
      moves.when = () => existsSync(at(dir(name)));
      const most = looks.most;
      if (left === Infinity) looks.most = 3;
      const made = await post(...ask(name)).finally(() => { looks.most = most; });
      if (left !== Infinity) {
        expect(made.statusCode, made.body).toBe(201);
        expect([moves.left, style(name)]).toEqual([0, true]);
        continue;
      }
      const answer = made.json();
      expect([made.statusCode, answer.style, answer.styleNotApplied?.code], made.body).toEqual([201, null, "FILE_BUSY"]);
      expect(answer.createdFiles.length).toBeGreaterThan(0);
      expect(answer.styleNotApplied.message).toMatch(new RegExp(`${name} is made, without its style: .*Apply one to it`));
      expect(answer.styleNotApplied.message).not.toMatch(/nothing (more )?was|try again/i);
      expect(what === "a film" ? validateFilmUnits("FilmCreated", answer) : validateLibraryAnswer(what === "a channel" ? "ChannelCreated" : "SeriesCreated", answer)).toEqual([]);
      expect([existsSync(at(dir(name), what === "a film" ? "film.yaml" : "README.md")), existsSync(at(dir(name), "style"))]).toEqual([true, false]);
      moves.left = 0;
      const applied = await post(what === "a series" ? `/api/style/harbour/${name}` : `/api/style/${name}/_`, { style: "risograph" }, person);
      expect(applied.statusCode, applied.body).toBe(201);
      expect(style(name)).toBe(true);
    }
  } finally {
    moves.when = () => true;
    moves.left = 0;
  }
}, 60_000);

it.each<[string, (name: string) => string, (name: string) => [string, object], (answer: unknown) => unknown[]]>([
  ["an episode", (name) => `harbour/series/worn/episodes/${name}`, (slug) => ["/api/channels/harbour/series/worn/episodes", { slug, title: "New" }], (answer) => validateSeriesAnswer("EpisodeCreated", answer)],
  ["a scene", (name) => `tide/scenes/${name}`, (slug) => ["/api/films/tide/scenes", { slug, title: "New", sequence: "one" }], (answer) => validateFilmUnits("SceneCreated", answer)],
  ["a shot", (name) => `tide/scenes/storm/shots/${name}`, (slug) => ["/api/films/tide/scenes/storm/shots", { slug, title: "New", source: "footage" }], (answer) => validateFilmUnits("ShotCreated", answer)],
])("%s under a style, where the moves never end once it is there, is made, and what was not noted of its style is said", async (what, dir, ask, problems) => {
  if (!existsSync(at("harbour/series/worn"))) expect((await post("/api/channels/harbour/series", { slug: "worn", title: "Worn", style: "risograph" })).statusCode).toBe(201);
  const name = `${what.split(" ")[1]}-unnoted`;
  const pin = () => existsSync(at(dir(name), "source/pins/style.json"));
  const most = looks.most;
  try {
    looks.most = 3;
    moves.left = Infinity;
    moves.when = () => existsSync(at(dir(name)));
    const made = await post(...ask(name));
    expect([made.statusCode, made.json().styleNotApplied?.code], made.body).toEqual([201, "FILE_BUSY"]);
    expect(made.json().styleNotApplied.message).not.toMatch(/nothing (more )?was|try again/i);
    expect(problems(made.json())).toEqual([]);
    expect([existsSync(at(dir(name), ".workspace/metadata.json")), pin()]).toEqual([true, false]);
  } finally {
    looks.most = most;
    moves.when = () => true;
    moves.left = 0;
  }
  // It is noted as its style is next read for it.
  const [channel, series, episode] = what === "an episode" ? ["harbour", "worn", name] : what === "a scene" ? ["tide", name, "_"] : ["tide", "storm", name];
  expect((await syncStylePin(root, { channel, series, episode } as never)).outcome).toBe("pinned");
  expect(pin()).toBe(true);
}, 60_000);

it.each<[string, string, (slug: string) => Promise<unknown>]>([
  ["a film's README", "README.md", (slug) => inOneGo(root, () => createFilm(root, { slug, title: "New" }))],
  ["a series' visual bible, by the agent's tool", "visual-bible.md", (slug) => createSeriesWorkspace({ channel: "harbour", slug, title: "New", description: "x" }, root)],
  ["an episode's request, by the agent's tool", "artifacts/episode-request.md", (slug) => createEpisodeWorkspace({ channel: "harbour", series: "boats", slug, title: "New", description: "x", episodeRequest: "# New" }, root)],
])("%s that is only a heading is a file like another where a person's settings are read: refused, and nothing of its unit is there", async (what, file, make) => {
  const slug = what.split("'")[0]!.replaceAll(" ", "-") + "-heading";
  const dir = at(file === "README.md" ? slug : file === "visual-bible.md" ? `harbour/series/${slug}` : `harbour/series/boats/episodes/${slug}`);
  const asAgent = () => askedThrough({ by: "agent", entry: "a test" }, () => make(slug));
  mkdirSync(at("harbour/series/kept"), { recursive: true });
  try {
    symlinkSync(join(dir, file), at("harbour/series/kept/settings.yaml"));
    await expect(asAgent()).rejects.toMatchObject({ code: "operator" });
    expect(existsSync(dir)).toBe(false);
  } finally {
    rmSync(at("harbour/series/kept"), { recursive: true });
  }
  await asAgent();
  expect(existsSync(join(dir, file))).toBe(true);
});

it("an empty folder at a film's name is a film's to take, a person's asking or the agent's", async () => {
  for (const [slug, by] of [["emptied", "the-agent"], ["emptied-too", person]] as const) {
    mkdirSync(at(slug));
    const made = await post("/api/films", { slug, title: "New", style: "risograph" }, by);
    expect([made.statusCode, made.json().style?.id, made.json().existingFiles], made.body).toEqual([201, "risograph", []]);
  }
  // One that holds anything is a channel, and stays it.
  mkdirSync(at("not-emptied/notes"), { recursive: true });
  for (const by of ["the-agent", person]) expect((await post("/api/films", { slug: "not-emptied", title: "New" }, by)).json().error).toBe("name-taken");
  expect(readdirSync(at("not-emptied"))).toEqual(["notes"]);
});

it.each<[string, (name: string) => string, string, (slug: string) => [string, object]]>([
  ["a film", (name) => name, "film.yaml", (slug) => ["/api/films", { slug, title: "New", style: "risograph" }]],
  ["a channel", (name) => name, "channel.json", (slug) => ["/api/channels", { slug, title: "New", style: "risograph" }]],
  ["a series", (name) => `harbour/series/${name}`, "series.json", (slug) => ["/api/channels/harbour/series", { slug, title: "New", style: "risograph" }]],
])("%s the agent could not have styled takes the style a person applies, once the agent was refused it too", async (what, dir, mark, ask) => {
  const name = `${what.split(" ")[1]}-persons-style`;
  const url = what === "a series" ? `/api/style/harbour/${name}` : `/api/style/${name}/_`;
  const most = looks.most;
  looks.most = 3;
  moves.left = Infinity;
  moves.when = () => existsSync(at(dir(name)));
  try {
    expect((await post(...ask(name))).json()).toMatchObject({ style: null, styleNotApplied: { code: "FILE_BUSY" } });
    const again = await post(url, { style: "risograph" });
    expect([again.statusCode, again.json().error], again.body).toEqual([409, "FILE_BUSY"]);
    expect([existsSync(at(dir(name), mark)), existsSync(at(dir(name), "style"))]).toEqual([true, false]);
  } finally {
    looks.most = most;
    moves.when = () => true;
    moves.left = 0;
  }
  const applied = await post(url, { style: "risograph" }, person);
  expect([applied.statusCode, applied.json().template?.id], applied.body).toEqual([201, "risograph"]);
  expect(readFileSync(at(dir(name), "style/style.yaml"), "utf-8")).toMatch(/id: risograph/);
});

it("an episode whose note of its style would be a person's file is refused as that, and is not there", async () => {
  if (!existsSync(at("harbour/series/worn"))) expect((await post("/api/channels/harbour/series", { slug: "worn", title: "Worn", style: "risograph" })).statusCode).toBe(201);
  mkdirSync(at("harbour/series/kept"), { recursive: true });
  symlinkSync(at("harbour/series/worn/episodes/held/source/pins/style.json"), at("harbour/series/kept/settings.yaml"));
  try {
    const refused = await post("/api/channels/harbour/series/worn/episodes", { slug: "held", title: "New" });
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([403, "operator"]);
    expect(validateSeriesAnswer("EpisodeCreationRefusal", refused.json())).toEqual([]);
    expect(existsSync(at("harbour/series/worn/episodes/held"))).toBe(false);
  } finally {
    rmSync(at("harbour/series/kept"), { recursive: true });
  }
});

it("a film that has its style, where what notes it was refused, says both", async () => {
  const most = looks.most;
  try {
    looks.most = 3;
    moves.left = Infinity;
    moves.when = () => existsSync(at("noted-not/style/style.yaml"));
    const made = await post("/api/films", { slug: "noted-not", title: "F", style: "risograph" });
    expect([made.statusCode, made.json().style?.id, made.json().styleNotApplied?.code], made.body).toEqual([201, "risograph", "FILE_BUSY"]);
    expect(validateFilmUnits("FilmCreated", made.json())).toEqual([]);
    expect([existsSync(at("noted-not/style/style.yaml")), existsSync(at("noted-not/source/pins/style.json"))]).toEqual([true, false]);
  } finally {
    looks.most = most;
    moves.when = () => true;
    moves.left = 0;
  }
});

it("a film that is there already, asked for again with a style, says that the style is not applied to it", async () => {
  expect((await post("/api/films", { slug: "found", title: "Found" })).statusCode).toBe(201);
  const again = await post("/api/films", { slug: "found", title: "Found", style: "risograph" });
  expect(again.json(), again.body).toMatchObject({ createdFiles: [], style: null, styleNotApplied: { code: "film-exists", message: expect.stringMatching(/found was there already/) } });
  expect(validateFilmUnits("FilmCreated", again.json())).toEqual([]);
  expect(existsSync(at("found/style"))).toBe(false);
  const plain = await post("/api/films", { slug: "found", title: "Found" });
  expect(plain.json()).not.toHaveProperty("styleNotApplied");
});

it.each([
  ["a film", (name: string) => name, (slug: string) => ["/api/films", { slug, title: "New", style: "risograph" }], 201],
  ["a channel", (name: string) => name, (slug: string) => ["/api/channels", { slug, title: "New", style: "risograph" }], 403],
  ["a series", (name: string) => `harbour/series/${name}`, (slug: string) => ["/api/channels/harbour/series", { slug, title: "New", style: "risograph" }], 403],
] as const)("%s whose style would be written where a person's settings are read stays, or is taken back, by its kind", async (what, dir, ask, status) => {
  const name = `${what.split(" ")[1]}-persons`;
  mkdirSync(at("harbour/series/kept"), { recursive: true });
  symlinkSync(at(dir(name), "style/STYLE.md"), at("harbour/series/kept/settings.yaml"));
  try {
    const made = await post(...(ask(name) as unknown as [string, object]));
    expect(made.statusCode, made.body).toBe(status);
    if (status === 201) {
      expect(made.json()).toMatchObject({ style: null, styleNotApplied: { code: "operator" } });
      expect([existsSync(at(name, "film.yaml")), existsSync(at(name, "style"))]).toEqual([true, false]);
    } else {
      expect(made.json().error).toBe("operator");
      expect(existsSync(at(dir(name)))).toBe(false);
    }
  } finally {
    rmSync(at("harbour/series/kept"), { recursive: true });
  }
});

it.each([
  ["a channel", (name: string) => name, (slug: string) => createChannelWorkspace({ slug, title: "New", description: "x" }, root), (slug: string) => ["/api/channels", { slug, title: "New" }]],
  ["a series", (name: string) => `harbour/series/${name}`, (slug: string) => createSeriesWorkspace({ channel: "harbour", slug, title: "New", description: "x" }, root), (slug: string) => ["/api/channels/harbour/series", { slug, title: "New" }]],
  ["an episode", (name: string) => `harbour/series/boats/episodes/${name}`, (slug: string) => createEpisodeWorkspace({ channel: "harbour", series: "boats", slug, title: "New", description: "x" }, root), (slug: string) => ["/api/channels/harbour/series/boats/episodes", { slug, title: "New" }]],
] as const)("%s the agent's tool begins is whole, or not there: a person is never stopped by a part of one", async (what, dir, tool, ask) => {
  const word = `tool-${what.replaceAll(" ", "-")}`;
  const asAgent = (work: () => Promise<unknown>) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, work));
  const most = looks.most;
  looks.most = 3;
  try {
    // The moves begin once something of it is there, and never end.
    moves.left = Infinity;
    moves.when = () => existsSync(at(dir(`${word}-moved`)));
    await asAgent(() => tool(`${word}-moved`)).catch(() => undefined);
    // One of its files would be a person's settings.
    moves.left = 0;
    mkdirSync(at("harbour/series/kept"), { recursive: true });
    symlinkSync(at(dir(`${word}-held`), ".workspace/metadata.json"), at("harbour/series/kept/settings.yaml"));
    await expect(asAgent(() => tool(`${word}-held`))).rejects.toMatchObject({ code: "operator" });
    expect(existsSync(at(dir(`${word}-held`)))).toBe(false);
    rmSync(at("harbour/series/kept"), { recursive: true });
  } finally {
    looks.most = most;
    moves.left = 0;
    moves.when = () => true;
  }
  const made = await post(...(ask(`${word}-held`) as unknown as [string, object]), person);
  expect(made.statusCode, made.body).toBe(201);
  // What the tool began is whole, and is there; or the person has the name.
  const other = await post(...(ask(`${word}-moved`) as unknown as [string, object]), person);
  const whole = [".workspace/metadata.json", "settings.yaml", what === "an episode" ? "journal/events.jsonl" : "README.md"].filter((file) => what !== "an episode" || file !== "settings.yaml");
  expect([other.statusCode, whole.filter((file) => !existsSync(at(dir(`${word}-moved`), file)))]).toEqual([other.statusCode, []]);
}, 60_000);

it("a style is applied, and takes the place of another, or leaves what was there, and can be asked for again", async () => {
  for (const [film, before] of [["plain", null], ["styled", "risograph"]] as const) {
    moves.left = 0;
    expect((await post("/api/films", { slug: film, title: "F", ...(before ? { style: before } : {}) })).statusCode).toBe(201);
    const apply = () => post(`/api/style/${film}/_`, { style: "cut-paper", replace: before !== null });
    const styles = () => (existsSync(at(film, "style")) ? readFileSync(at(film, "style/style.yaml"), "utf-8").match(/id: (\S+)/)![1] : null);
    const most = looks.most;
    looks.most = 3;
    moves.left = Infinity;
    try {
      const refused = await apply();
      expect([refused.statusCode, refused.json().error], refused.body).toEqual([409, "FILE_BUSY"]);
      expect([styles(), existsSync(at(film, "style")), existsSync(at(film, ".style-history"))]).toEqual([before, before !== null, false]);
    } finally {
      looks.most = most;
    }
    moves.left = 9;
    const applied = await apply();
    expect(applied.statusCode, applied.body).toBe(201);
    expect([moves.left, styles()]).toEqual([0, "cut-paper"]);
  }
}, 60_000);

it("the first series of a channel, and the first episode of a series, are refused with no folder left for them", async () => {
  mkdirSync(at("bare/.workspace"), { recursive: true });
  mkdirSync(at("harbour/series/empty/.workspace"), { recursive: true });
  const most = looks.most;
  looks.most = 2;
  moves.left = Infinity;
  try {
    for (const url of ["/api/channels/bare/series", "/api/channels/harbour/series/empty/episodes"]) {
      const refused = await post(url, { slug: "first", title: "First" });
      expect(refused.statusCode, refused.body).toBe(409);
    }
  } finally {
    looks.most = most;
  }
  expect([readdirSync(at("bare")), readdirSync(at("harbour/series/empty"))]).toEqual([[".workspace"], [".workspace"]]);
});
