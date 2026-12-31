// The agent's tools of the places of a channel and of its series (ADR-0133):
// by the functions a person's application goes by.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerPlaceTools } from "../src/place-tools.js";
import { stepPerCall, withRunContext } from "../src/run-context.js";

let root: string;
const previous = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "place-tools-"));
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, "jokes/series/sketches/episodes/one"), { recursive: true });
  writeFileSync(join(root, "jokes/series/sketches/episodes/one/episode.json"), JSON.stringify({ title: "One", mine: 1 }));
  mkdirSync(join(root, "tide"));
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

const registered = new Map<string, any>();
// As the extension registers them.
registerPlaceTools(stepPerCall({ registerTool: (tool: { name: string }) => registered.set(tool.name, tool) }, () => root) as never);
const run = async (name: string, params: Record<string, unknown>): Promise<string> => (await registered.get(name)!.execute("call", params)).content[0].text;
const SERIES = { channel: "jokes", series: "sketches" };
const EPISODE = { ...SERIES, episode: "one" };

describe("place tools", () => {
  it("make a place, change it and show it, the series' own in place of the channel's", async () => {
    expect(await run("pva_places", SERIES)).toMatch(/jokes\/sketches has no place yet/);
    await run("pva_create_place", { channel: "jokes", id: "kitchen", name: "The kitchen", text: "Small.", pictures: [{ path: "pictures/a.png", note: "from the door" }], tags: ["inside"] });
    await expect(run("pva_create_place", { channel: "jokes", id: "kitchen", name: "Another" })).rejects.toMatchObject({ code: "place-exists" });
    expect(await run("pva_places", { ...SERIES, id: "kitchen" })).toBe("The kitchen (jokes/kitchen) · inside\nSmall.\n  ▸ locations/kitchen/pictures/a.png — from the door");
    await expect(run("pva_update_place", { ...SERIES, id: "kitchen", name: "x" })).rejects.toThrow(/it sees jokes's/);
    await run("pva_create_place", { ...SERIES, id: "kitchen", name: "The old kitchen" });
    expect(await run("pva_update_place", { ...SERIES, id: "kitchen", text: "Dark.", tags: null })).toBe("✅ changed\nThe old kitchen (jokes/sketches/kitchen)\nDark.");
    expect(await run("pva_places", SERIES)).toBe("Places jokes/sketches sees:\n● kitchen — The old kitchen, of jokes/sketches, seen in place of jokes's · 0 picture(s)");
    writeFileSync(join(root, "jokes/series/sketches/locations/kitchen/location.yaml"), "name: [");
    expect(await run("pva_places", SERIES)).toMatch(/^✗ kitchen, of jokes\/sketches: it cannot be used: .*jokes's is used instead\n● kitchen — The kitchen, of jokes/ms);
    await expect(run("pva_update_place", { ...SERIES, id: "kitchen" })).rejects.toThrow(/nothing to change/);
    await expect(run("pva_places", { ...SERIES, id: "attic" })).rejects.toThrow(/no place "attic"/);
  });

  it("say which places an episode uses, in its own record, and only places there are", async () => {
    expect(await run("pva_use_places", { ...EPISODE, places: ["kitchen", "kitchen"] })).toBe("✅ changed: jokes/sketches/one uses kitchen");
    const manifest = () => JSON.parse(readFileSync(join(root, "jokes/series/sketches/episodes/one/episode.json"), "utf-8"));
    expect(manifest()).toEqual({ title: "One", mine: 1, places: ["kitchen"] });
    expect(await run("pva_use_places", { ...EPISODE, places: ["kitchen"] })).toMatch(/^● nothing to change/);
    await expect(run("pva_use_places", { ...EPISODE, places: ["kitchen", "attic"] })).rejects.toThrow(/nothing was changed\. attic: there is no place/);
    await expect(run("pva_use_places", { ...EPISODE, episode: "two", places: [] })).rejects.toThrow(/no episode jokes\/sketches\/two/);
    await run("pva_use_places", { ...EPISODE, places: [] });
    expect(manifest()).toEqual({ title: "One", mine: 1 });
  });

  it("leave a line of each change with who asked, the agent or a person", async () => {
    const lines = (dir: string) => readFileSync(join(root, dir, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).map(({ type, actor, correlationId, data }) => [type, actor, data.origin, data.path ?? data.keys.join(), correlationId === "run_1"]);
    const asPerson = <T>(work: () => Promise<T>) => withRunContext({ origin: "human", actor: "human", correlationId: "run_1" }, work);
    mkdirSync(join(root, "garden/series/beds/episodes/one"), { recursive: true });
    const AT = { channel: "garden", series: "beds" }, FILE = "locations/shed/location.yaml";
    await run("pva_create_place", { ...AT, id: "shed", name: "The shed" });
    await asPerson(() => run("pva_update_place", { ...AT, id: "shed", text: "Green." }));
    expect(lines("garden/series/beds")).toEqual([["file-changed", "pi", "agent", FILE, false], ["file-changed", "human", "human", FILE, true]]);
    await run("pva_use_places", { ...AT, episode: "one", places: ["shed"] });
    await asPerson(() => run("pva_use_places", { ...AT, episode: "one", places: [] }));
    expect(lines("garden/series/beds/episodes/one")).toEqual([["manifest-changed", "pi", "agent", "places", false], ["manifest-changed", "human", "human", "places", true]]);
  });

  it("say what is in the way of a place, and never where the library is on the machine", async () => {
    mkdirSync(join(root, "attic/locations"), { recursive: true });
    writeFileSync(join(root, "attic/locations/box"), "a file");
    mkdirSync(join(root, "cave"));
    writeFileSync(join(root, "cave/locations"), "a file");
    mkdirSync(join(root, "loft"));
    symlinkSync(join(root, "attic/locations"), join(root, "loft/locations"));
    for (const [channel, said] of [["attic", "attic/locations/box is a file"], ["cave", "cave/locations is not a folder"], ["loft", "loft/locations is a symbolic link"]] as const) {
      expect(await run("pva_places", { channel })).toContain(`? ${said}`);
      const error = await run("pva_create_place", { channel, id: "box", name: "x" }).catch((thrown) => thrown);
      expect(error).toMatchObject({ code: "not-read" });
      expect(error.message).not.toContain(root);
    }
  });

  it("are none of a film's, and take no name for a level that is none", async () => {
    for (const [name, params] of [["pva_places", {}], ["pva_create_place", { id: "quay", name: "x" }], ["pva_update_place", { id: "quay", name: "x" }]] as const) {
      await expect(run(name, { channel: "tide", ...params })).rejects.toMatchObject({ code: "a-film" });
      for (const series of ["", "_", "../x"]) await expect(run(name, { channel: "jokes", series, ...params }), series).rejects.toThrow(/no name of a series/);
    }
    await expect(run("pva_use_places", { channel: "tide", series: "a", episode: "b", places: [] })).rejects.toMatchObject({ code: "a-film" });
  });
});
