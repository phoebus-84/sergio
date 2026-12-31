// What the agent's tools write in a series' and a channel's own files is in
// that level's history, whoever runs them, and undone as one step; in a film
// a character and a cast are, and the other tools leave its journal as it was.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive, licenceFromName, type ArchiveItem, type Provider } from "@av/archive-media";
import { listStyles } from "@studio/style";
import { createFilm } from "@studio/film";
import { undoStep } from "@studio/contracts/src/generation-results.mjs";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import { registerArchiveTools } from "../src/archive-tools.js";
import { registerCharacterTools } from "../src/character-tools.js";
import { registerResearchTools } from "../src/research-tools.js";
import { stepPerCall, withRunContext } from "../src/run-context.js";
import { registerSourceTools } from "../src/source-tools.js";
import { registerStyleTools } from "../src/style-tools.js";
import { keepInUnit, putInUnit } from "../src/unit-writes.js";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

let root: string;
const saved = { library: process.env.AVG_LIBRARY_ROOT, gateway: process.env.AVG_GATEWAY_URL };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "level-tools-"));
  process.env.AVG_LIBRARY_ROOT = root;
  process.env.AVG_GATEWAY_URL = "http://127.0.0.1:9"; // nothing listens: no renewal
  mkdirSync(join(root, "harbour/series/tides/episodes/neap"), { recursive: true });
  createFilm(root, { slug: "shore", title: "Shore", format: "hd-24" });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of [["AVG_LIBRARY_ROOT", saved.library], ["AVG_GATEWAY_URL", saved.gateway]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from("00000bb8000007d0", "hex"), Buffer.alloc(40)]);
const ITEM: ArchiveItem = {
  provider: "museum", id: "pd", mediaType: "image", title: "Storm", landingUrl: "https://museum.example/pd", fileUrl: "https://files.example/pd.png",
  width: 3000, height: 2000, licence: licenceFromName("pdm")!, attribution: "«Storm». pdm", raw: { id: "pd" },
};

function tools() {
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [ITEM], item: async () => ITEM };
  const archive = createArchive({ userAgent: "test", registry: [provider], fetch: (async () => new Response(PNG, { headers: { "content-type": "image/png" } })) as unknown as typeof fetch, sleep: async () => undefined });
  const found = new Map<string, any>();
  const api = stepPerCall({ registerTool: (tool: { name: string }) => found.set(tool.name, tool) }, () => root) as never;
  for (const register of [registerCharacterTools, registerResearchTools, registerSourceTools, registerStyleTools, registerWorkspaceTools]) register(api);
  registerArchiveTools(api, { archive });
  return async (name: string, params: Record<string, unknown>, who: "agent" | "human" = "agent"): Promise<string> => {
    const call = () => found.get(name).execute("call", params, undefined);
    const answer = await (who === "agent" ? call() : withRunContext({ origin: "human", actor: "human", correlationId: "run_1" }, call));
    expect(answer.isError, answer.content[0].text).toBeUndefined();
    return answer.content[0].text;
  };
}
const linesOf = (dir: string): any[] => {
  const file = join(root, dir, "journal/events.jsonl");
  return existsSync(file) ? parseJournal(readFileSync(file, "utf-8")) : [];
};
const snapshot = (dir: string) => Object.fromEntries(readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/[/\\](?:\.revisions|\.style-history|journal|episodes|series)(?:[/\\]|$)/.test(join(entry.parentPath, "x")))
  .map((entry) => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), "base64")]));

const LEVELS = [
  { level: "channel", dir: "harbour", owner: { owner: "harbour" }, at: { channel: "harbour" }, ref: { channel: "harbour", series: "_", episode: "_" } },
  { level: "series", dir: "harbour/series/tides", owner: { owner: "harbour", series: "tides" }, at: { channel: "harbour", series: "tides" }, ref: { channel: "harbour", series: "tides", episode: "_" } },
] as const;

describe.each(LEVELS)("the tools at a $level", ({ level, dir, owner, at, ref }) => {
  /** Run a tool, hold its lines to who asked and one step, and undo and do it again. */
  async function held(run: ReturnType<typeof tools>, name: string, params: Record<string, unknown>, paths: RegExp, who: "agent" | "human" = "agent") {
    const before = snapshot(dir);
    const had = linesOf(dir).length;
    await run(name, params, who);
    const after = snapshot(dir);
    const lines = linesOf(dir).slice(had);
    expect(lines.length, name).toBeGreaterThan(0);
    expect(lines.every((line) => line.type === "file-changed" && paths.test(line.data.path) && line.data.origin === who && line.actor === (who === "human" ? "human" : "pi")), JSON.stringify(lines)).toBe(true);
    expect(lines.every((line) => JSON.stringify(line.episodeRef) === JSON.stringify(ref))).toBe(true);
    const steps = new Set(lines.map((line) => line.correlationId));
    expect(steps.size).toBe(1);
    // A person's run is the step, whichever way the tool writes.
    if (who === "human") expect([...steps]).toEqual(["run_1"]);
    const history = { root, unit: ref, levelDir: join(root, dir), origin: "human" as const, asked: true };
    const undone = await undoStep(history, [...steps][0]);
    expect(undone.outcome, JSON.stringify(undone)).toBe("undone");
    expect(snapshot(dir)).toEqual(before);
    expect((await undoStep(history, (undone as { step: string }).step)).outcome).toBe("undone");
    expect(snapshot(dir)).toEqual(after);
  }

  it("a character is made, changed and released", async () => {
    const run = tools();
    await held(run, "pva_create_character", { ...owner, id: "guide", name: "Guide", nature: "a lamp" }, /^characters\/guide\//);
    await held(run, "pva_update_character", { ...owner, id: "guide", form: { id: "dot", medium: "graphic" } }, /^characters\/guide\/character\.yaml$/, "human");
    mkdirSync(join(root, dir, "characters/guide/forms/dot/v1"), { recursive: true });
    writeFileSync(join(root, dir, "characters/guide/forms/dot/v1/dot.json"), "{}");
    await held(run, "pva_update_character", { ...owner, id: "guide", release: { form: "dot", release: "v1" } }, /^characters\/guide\/character\.yaml$/);
  });

  const stylesHere = () => listStyles(root, {}).filter((one) => !one.levels || one.levels.includes(level));

  it("a style is applied", async () => {
    const run = tools();
    const [first] = stylesHere();
    await held(run, "pva_apply_style", { ...at, style: first!.id }, /^style\//);
  });

  it("a style is changed", async () => {
    const run = tools();
    await run("pva_apply_style", { ...at, style: stylesHere()[0]!.id });
    await held(run, "pva_set_style", { ...at, brief: "Plain." }, /^style\/STYLE\.md$/, "human");
  });

  it("a style is replaced", async () => {
    const run = tools();
    const [first, second] = stylesHere();
    await run("pva_apply_style", { ...at, style: first!.id });
    await held(run, "pva_apply_style", { ...at, style: second!.id, replace: true }, /^style\//);
  });

  if (level === "channel") it("a style is kept as a template of the project", async () => {
    const run = tools();
    await run("pva_apply_style", { ...at, style: stylesHere()[0]!.id });
    await held(run, "pva_save_style", { ...at, id: "ours", scope: "project" }, /^styles\/ours\//);
  });

  it("a source for research and a reference picture are kept", async () => {
    const run = tools();
    writeFileSync(join(root, "pier.png"), PNG);
    await held(run, "pva_add_research_source", { ...at, title: "On tides", type: "book", date: "1884" }, /^research\/sources\//);
    await held(run, "pva_add_research_source", { ...at, title: "On tides, again", id: "on-tides-1884", replace: true }, /^research\/sources\//, "human");
    await held(run, "pva_save_reference_picture", { ...at, file: join(root, "pier.png"), id: "pier" }, /^references\/pier\./);
  });

  it("one asked at an episode for the level above is the level's", async () => {
    const run = tools();
    await run("pva_add_research_source", { channel: "harbour", series: "tides", episode: "neap", level, title: "Fog" }, "human");
    expect(linesOf(dir)).toHaveLength(1);
    expect(linesOf("harbour/series/tides/episodes/neap")).toEqual([]);
  });
});

it("what a tool puts in any folder of a level is in the level's history, though the folder says no library", async () => {
  const folder = join(root, "harbour/series/tides/references");
  mkdirSync(folder);
  await withRunContext({ origin: "human", actor: "human", correlationId: "run_1" }, async () => {
    await putInUnit(root, folder, [{ path: join(folder, "pier.md"), content: "one" }]);
    await keepInUnit(root, folder, [{ path: join(folder, "pier.md"), content: "two" }]);
  });
  expect(linesOf("harbour/series/tides").map(({ actor, correlationId, data }) => [actor, correlationId, data.change, data.path])).toEqual([["human", "run_1", "written", "references/pier.md"], ["human", "run_1", "kept", "references/pier.md"]]);
});

it("a series' cast is in its history", async () => {
  const run = tools();
  await run("pva_create_character", { owner: "harbour", id: "guide", name: "Guide" });
  await run("pva_cast", { channel: "harbour", series: "tides", role: "host", character: "guide" });
  await run("pva_cast", { channel: "harbour", series: "tides", role: "host", remove: true }, "human");
  expect(linesOf("harbour/series/tides").map(({ actor, data }) => [actor, data.path, data.fromNothing === true])).toEqual([["pi", "cast.yaml", true], ["human", "cast.yaml", false]]);
});

it.each([
  ["a series'", "harbour/series/tides", { channel: "harbour", series: "tides" }, { channel: "harbour", series: "tides", episode: "_" }, "harbour"],
  ["a film's", "shore", { film: "shore" }, { channel: "shore", series: "_", episode: "_" }, "shore"],
])("%s cast is kept when it is changed, said once with who asked, and undone", async (_what, dir, at, ref, owner) => {
  const run = tools();
  const had = linesOf(dir).length;
  const cast = () => readFileSync(join(root, dir, "cast.yaml"), "utf-8");
  await run("pva_create_character", { owner, id: "guide", name: "Guide" });
  await run("pva_cast", { ...at, role: "host", character: "guide" });
  const first = cast();
  await run("pva_cast", { ...at, role: "host", character: "guide", name: "The host" }, "human");
  const lines = linesOf(dir).slice(had).filter(({ data }) => data.path === "cast.yaml");
  expect(lines.map(({ actor, episodeRef, data }) => [actor, episodeRef, data.change, data.fromNothing === true])).toEqual([["pi", ref, "written", true], ["human", ref, "written", false]]);
  // Cast again as it is, nothing is changed and nothing is said.
  await run("pva_cast", { ...at, role: "host", character: "guide" });
  expect(linesOf(dir).slice(had).filter(({ data }) => data.path === "cast.yaml")).toHaveLength(2);
  const history = { root, unit: ref, levelDir: join(root, dir), origin: "human" as const, asked: true };
  expect((await undoStep(history, lines[1].correlationId)).outcome).toBe("undone");
  expect(cast()).toBe(first);
});

it("a channel's source, and what an archive brings into it, are in the channel's history", async () => {
  const run = tools();
  await run("pva_create_source", { channel: "harbour", name: "storm", title: "Storm" });
  await run("pva_fetch_media", { channel: "harbour", source: "storm", provider: "museum", id: "pd", name: "sea" }, "human");
  const lines = linesOf("harbour");
  expect(lines[0]).toMatchObject({ actor: "pi", data: { path: "sources/storm/README.md", fromNothing: true } });
  expect(lines.slice(1).every(({ actor }) => actor === "human")).toBe(true);
  const brought = lines.slice(1).map(({ data }) => data.path as string);
  expect(brought).toHaveLength(4); // the file, its record, its evidence and the credits
  expect(brought).toEqual(expect.arrayContaining(["sources/storm/ATTRIBUTIONS.md", "sources/storm/assets/images/sea.png", "sources/storm/assets/images/sea.source.json"]));
  expect(new Set(lines.slice(1).map(({ correlationId }) => correlationId)).size).toBe(1);
});

it("a channel or a series made by its tool, with a style or not, begins with an empty history", async () => {
  const run = tools();
  const [style] = listStyles(root, {}).filter((one) => !one.levels || one.levels.includes("series"));
  await run("pva_create_channel", { slug: "bay", title: "Bay", description: "A bay." });
  await run("pva_create_series", { channel: "bay", slug: "fog", title: "Fog", description: "Fog.", style: style!.id });
  expect(existsSync(join(root, "bay/series/fog/style/STYLE.md"))).toBe(true);
  expect([linesOf("bay"), linesOf("bay/series/fog")]).toEqual([[], []]);
  // Asked again it changes nothing, and what it had lost is put back as a change.
  const again = () => run("pva_create_series", { channel: "bay", slug: "fog", title: "Fog", description: "Fog." });
  await again();
  expect(linesOf("bay/series/fog")).toEqual([]);
  rmSync(join(root, "bay/series/fog/series.md"));
  await again();
  expect(linesOf("bay/series/fog").map(({ data }) => [data.path, data.fromNothing])).toEqual([["series.md", true]]);
});

it("a film's character is made, changed and released in the film's history, each one step that is undone", async () => {
  const run = tools();
  const ref = { channel: "shore", series: "_", episode: "_" };
  const had = linesOf("shore").length;
  const states = [snapshot("shore")];
  const step = async (name: string, params: Record<string, unknown>, who?: "human") => {
    await run(name, params, who);
    states.push(snapshot("shore"));
  };
  await step("pva_create_character", { owner: "shore", id: "guide", name: "Guide" });
  await step("pva_update_character", { owner: "shore", id: "guide", form: { id: "dot", medium: "graphic" } }, "human");
  mkdirSync(join(root, "shore/characters/guide/forms/dot/v1"), { recursive: true });
  writeFileSync(join(root, "shore/characters/guide/forms/dot/v1/dot.json"), "{}");
  states[2] = snapshot("shore");
  await step("pva_update_character", { owner: "shore", id: "guide", release: { form: "dot", release: "v1" } });
  const lines = linesOf("shore").slice(had);
  expect(lines.every((line) => line.type === "file-changed" && JSON.stringify(line.episodeRef) === JSON.stringify(ref))).toBe(true);
  expect(lines.map(({ actor, data }) => [actor, data.path.replace("characters/guide/", ""), data.fromNothing === true])).toEqual([
    ...["character.yaml", "character.md", "backstory.md", "performance.md"].map((name) => ["pi", name, true]), ["human", "character.yaml", false], ["pi", "character.yaml", false],
  ]);
  const steps = [...new Set(lines.map(({ correlationId }) => correlationId as string))];
  expect(steps).toHaveLength(3);
  const history = { root, unit: ref, levelDir: join(root, "shore"), origin: "human" as const, asked: true };
  expect((await undoStep(history, steps[2]!)).outcome).toBe("undone");
  expect(snapshot("shore")).toEqual(states[2]);
  rmSync(join(root, "shore/characters/guide/forms"), { recursive: true });
  expect((await undoStep(history, steps[1]!)).outcome).toBe("undone");
  expect(snapshot("shore")).toEqual(states[1]);
  expect((await undoStep(history, steps[0]!)).outcome).toBe("undone");
  expect(snapshot("shore")).toEqual(states[0]);
});

it("in a film a style is written as it was, and its journal says no more than it did", async () => {
  const run = tools();
  const before = linesOf("shore");
  await run("pva_apply_style", { channel: "shore", style: "risograph" });
  await run("pva_set_style", { channel: "shore", brief: "Plain." });
  expect(linesOf("shore")).toEqual(before);
  expect(existsSync(join(root, "shore/.revisions"))).toBe(false);
});
