// The research tools (ADR-0095): sources written down and found, citations
// read, reference pictures searched and kept, at every level, by whoever asks.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createStills, type Stills } from "@av/reference-stills";
import { FAKE_HOST, fakeFetch, fakePicture, fakeStills, filmGrabFetch, waitingStills } from "@av/reference-stills/testing";
import { checkReferences } from "@studio/episode";
import { createFilm, createScene, createShot, ingestFootage, shotUnit, writeCut } from "@studio/film";
import { placeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { referenceLook, researchSources, validateResearch } from "@studio/contracts/src/research.mjs";
import { refuseReferencesGiven } from "../src/reference-door.js";
import { registerResearchTools } from "../src/research-tools.js";
import { registerSourceTools } from "../src/source-tools.js";
import { stepPerCall, withRunContext } from "../src/run-context.js";

let root: string;
const previous = process.env.AVG_LIBRARY_ROOT;
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
const LEVELS = [
  ["an episode", EPISODE, "lessons/series/physics/episodes/tides", "lessons/series/physics", "lessons"],
  ["a film's shot", SHOT, "tide/scenes/010-shore/shots/010-sky", "tide/scenes/010-shore", "tide"],
] as const;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "research-tools-"));
  mkdirSync(join(root, "lessons/series/physics/episodes/tides"), { recursive: true });
  createFilm(root, { slug: "tide", title: "Tide", format: "hd-24" });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  process.env.AVG_LIBRARY_ROOT = root;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

const put = (path: string, content: string | Buffer): string => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  return join(root, path);
};
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf-8"));
const fake = (asked: string[] = []): Stills => createStills({ userAgent: "test/1", fetch: fakeFetch(asked), minIntervalMs: 0, sleep: async () => {}, registry: [fakeStills, waitingStills] });

function tools(stills: Stills = fake()) {
  const found = new Map<string, { execute(...args: unknown[]): Promise<{ content: { text: string }[]; details: any }> }>();
  const api = stepPerCall({ registerTool: (tool: { name: string }) => found.set(tool.name, tool as never) });
  registerResearchTools(api as never, { stills });
  registerSourceTools(api as never);
  return async (name: string, params: Record<string, unknown>, who: "agent" | "human" = "agent") => {
    const call = () => found.get(name)!.execute("call", params, undefined);
    const { content, details } = await (who === "agent" ? call() : withRunContext({ origin: "human", actor: "human", correlationId: "run_1" }, call));
    return { said: content[0]!.text, details };
  };
}

describe("sources", () => {
  it.each(LEVELS)("a link is written down, by the person or the agent, found and seen from below: %s", async (_name, ref, own, middle, top) => {
    const run = tools();
    const added = await run("pva_add_research_source", { ...ref, title: "The harbour", url: "https://example.org/harbour", date: "2024-05" }, "human");
    expect(json(`${own}/research/sources/the-harbour-2024.json`)).toMatchObject({ kind: "ResearchSource", type: "web-page", url: "https://example.org/harbour", addedBy: "human" });
    expect(added.said).toContain("[@the-harbour-2024]");
    const { episode: _episode, ...above } = ref;
    await run("pva_add_research_source", { ...above, title: "On tides", author: "A. Reader", type: "book", date: "1884", excerpt: "The sea came twice." });
    // A person's run is held to its unit: `level` says which level keeps the record.
    await run("pva_add_research_source", { ...ref, level: "channel", title: "What I saw", excerpt: "Fog at noon." });
    expect(json(`${middle}/research/sources/a-reader-1884.json`)).toMatchObject({ addedBy: "agent" });
    expect(json(`${top}/research/sources/what-i-saw.json`)).toMatchObject({ type: "note" });

    const seen = await run("pva_research_sources", { ...ref });
    expect(seen.details.sources.map((found: any) => found.source.id)).toEqual(["the-harbour-2024", "a-reader-1884", "what-i-saw"]);
    expect((await run("pva_research_sources", { ...ref, query: "SEA twice" })).details.sources).toHaveLength(1);
    expect((await run("pva_research_sources", { ...ref, id: "a-reader-1884" })).said).toContain("«The sea came twice.»");
    expect((await run("pva_research_sources", { channel: ref.channel })).details.sources).toHaveLength(1);
  });

  it("is not a channel's pinned material, and that is not one", async () => {
    const run = tools();
    await run("pva_create_source", { channel: "lessons", name: "storm", title: "Storm" });
    await run("pva_add_research_source", { channel: "lessons", id: "storm", title: "A storm" });
    expect((await run("pva_sources", { channel: "lessons" })).details.sources.map((one: any) => one.name)).toEqual(["storm"]);
    expect((await run("pva_research_sources", { channel: "lessons" })).details.sources.map((one: any) => one.path)).toEqual(["research/sources/storm.json"]);
    expect(readdirSync(join(root, "lessons/sources"))).toEqual(["storm"]);
  });

  it("changes only what is given, takes away an empty field, and keeps who added it", async () => {
    const run = tools();
    await run("pva_add_research_source", { ...EPISODE, id: "talk", title: "A talk", type: "interview", author: "A. Keeper", note: "for act two", terms: "with leave" }, "human");
    await run("pva_add_research_source", { ...EPISODE, id: "talk", title: "A long talk", note: "", excerpt: "I count them.", replace: true });
    const record = json("lessons/series/physics/episodes/tides/research/sources/talk.json");
    expect(record).toMatchObject({ title: "A long talk", type: "interview", author: "A. Keeper", terms: "with leave", excerpt: "I count them.", addedBy: "human" });
    expect(record).not.toHaveProperty("note");
  });

  it("refuses what would not hold or would be written over, and writes nothing", async () => {
    const run = tools();
    put("lessons/series/physics/episodes/tides/sources/talk.md", "words");
    await run("pva_add_research_source", { ...EPISODE, id: "talk", title: "A talk", url: "https://example.org/talk", file: "sources/talk.md" });
    await run("pva_add_research_source", { channel: "lessons", id: "far", title: "Far" });
    for (const [more, why] of [
      [{ id: "talk" }, /has talk already/], [{ id: "Talk 2" }, /not an id/], [{ id: "none", replace: true }, /no none to replace/], [{ id: "far", replace: true }, /replace it there/],
      [{ url: "https://example.org/talk" }, /a source already: talk/], [{ url: "javascript:alert(1)" }, /would not hold.*url/], [{ date: "May" }, /would not hold.*date/],
      [{ file: "../../../../../film.yaml" }, /outside|escapes/], [{ file: "sources/none.md" }, /no file sources\/none\.md/],
    ] as const) await expect(run("pva_add_research_source", { ...EPISODE, title: "X", ...more })).rejects.toThrow(why);
    await expect(run("pva_add_research_source", { channel: "nobody", title: "X" })).rejects.toThrow(/there is no channel nobody/);
    await expect(run("pva_add_research_source", { channel: "../x", title: "X" })).rejects.toThrow(/not a slug/);
    expect(researchSources(root, EPISODE).sources).toHaveLength(2);
    // Two of one name are two.
    await run("pva_add_research_source", { ...EPISODE, title: "Fog" });
    await run("pva_add_research_source", { ...EPISODE, title: "Fog" });
    expect(existsSync(join(root, "lessons/series/physics/episodes/tides/research/sources/fog-2.json"))).toBe(true);
  });
});

describe("citations", () => {
  it.each(LEVELS)("of a text, of a source and of a whole level: %s", async (_name, ref, own, _middle, top) => {
    const run = tools();
    await run("pva_add_research_source", { channel: ref.channel, id: "tides", title: "On tides" });
    put(`${own}/artifacts/brief.md`, "Twice a day [@tides, p. 3].\nAnd [@gone].");
    put(`${top}/notes.md`, "[@tides]");
    put(`${own}/empty.md`, "Nothing.");
    const text = await run("pva_citations", { ...ref, path: "artifacts/brief.md" });
    expect(text.said).toMatch(/cites 2 times:\n- \S+\/artifacts\/brief\.md:1 \[@tides, p\. 3\] «On tides»\n- \S+:2 \[@gone\] ⚠️ no source has this id/);
    expect(validateResearch("CitationsRead", text.details)).toEqual([]);
    expect((await run("pva_citations", { ...ref, id: "tides" })).details.texts.map((one: any) => one.path)).toEqual(["notes.md", "artifacts/brief.md"]);
    expect((await run("pva_citations", { ...ref })).details).toMatchObject({ missing: ["gone"], looked: 2 });
    expect((await run("pva_citations", { ...ref, path: "empty.md" })).said).toBe("empty.md cites nothing");
    await expect(run("pva_citations", { ...ref, path: "../../../../film.yaml" })).rejects.toThrow(/outside|escapes/);
    await expect(run("pva_citations", { ...ref, path: "none.md" })).rejects.toThrow(/no text none\.md/);
  });
});

describe("reference pictures", () => {
  it("are searched, with a preview, the page and the credits, and who was not asked", async () => {
    const asked: string[] = [];
    const found = await tools(fake(asked))("pva_search_reference_pictures", { director: "rowe", words: "lamp", genre: "noir" });
    expect(found.said).toContain("«The Night Ferry», Ada Rowe, ph. Tom Vail, 1975 — a lamp on the water");
    expect(found.said).toContain(`preview https://${FAKE_HOST}/small/ferry-1.png · page https://${FAKE_HOST}/films/ferry-1`);
    expect(found.said).toMatch(/fake-stills does not search by genre/);
    expect(found.said).toMatch(/waiting-stills was not asked: Waiting stills cannot be asked yet/);
    expect(asked).toEqual([]);
  });

  it("with no provider ready, asks none and says what each waits for", async () => {
    const asked: string[] = [];
    const found = await tools(createStills({ userAgent: "test/1", fetch: fakeFetch(asked), registry: [waitingStills] }))("pva_search_reference_pictures", { title: "anything" });
    expect(found.said).toMatch(/^0 stills, and no provider was asked/);
    expect(found.details.providers).toEqual([expect.objectContaining({ id: "waiting-stills", ready: false })]);
    expect(asked).toEqual([]);
  });

  it.each(LEVELS)("a still is saved with its record, reference-only by the engine whoever asks, and seen from below: %s", async (_name, ref, own, middle) => {
    const run = tools();
    const saved = await run("pva_save_reference_picture", { ...ref, level: "series", provider: "fake-stills", still: "ferry-2", note: "wet glass", tags: ["rain"] }, "human");
    expect(readFileSync(join(root, middle, "references/the-night-ferry-1975.png"))).toEqual(fakePicture(1920, 1080, "ferry-2"));
    expect(json(`${middle}/references/the-night-ferry-1975.reference.json`)).toMatchObject({
      use: "reference-only", useSetBy: "engine", addedBy: "human", file: { width: 1920, height: 1080, mime: "image/png" }, terms: "made up for a test",
      from: { kind: "film", title: "The Night Ferry", director: "Ada Rowe", cinematographer: "Tom Vail", year: 1975, pageUrl: `https://${FAKE_HOST}/films/ferry-2`, provider: "fake-stills", itemId: "ferry-2" },
    });
    expect(saved.said).toMatch(/never use it as material/);
    expect((await run("pva_reference_pictures", { ...ref, query: "rain vail" })).details.references).toHaveLength(1);
    expect(existsSync(join(root, own, "references", "the-night-ferry-1975.png"))).toBe(false);
    await expect(run("pva_save_reference_picture", { ...ref, provider: "fake-stills", still: "ferry-2" })).rejects.toThrow(/kept already: the-night-ferry-1975/);
    for (const [more, why] of [[{ use: "free" }, /person's to say/], [{ director: "Me" }, /the provider says director/], [{ provider: "waiting-stills" }, /cannot be asked yet/]] as const) {
      await expect(run("pva_save_reference_picture", { ...ref, provider: "fake-stills", still: "ferry-1", ...more })).rejects.toThrow(why);
    }
    expect(readdirSync(join(root, middle, "references"))).toHaveLength(2);
    expect(existsSync(join(root, middle, ".making")) ? readdirSync(join(root, middle, ".making")) : []).toEqual([]);
  });

  // The studio's own providers, on what film-grab.com answered when it was recorded.
  it.each(LEVELS)("film-grab's are searched and saved as any provider's, and never become material: %s", async (_name, ref, own) => {
    const asked: string[] = [];
    let time = 0;
    const run = tools(createStills({ userAgent: "test/1", fetch: filmGrabFetch(asked), now: () => time, sleep: async (ms) => { time += ms; } }));
    const found = await run("pva_search_reference_pictures", { cinematographer: "Deakins", year: 2019, words: "a trench", limit: 2 });
    expect(found.said).toMatch(/^2 stills from film-grab \(references only: never material\)\n- film-grab "147579-\d+": «1917», Sam Mendes, ph\. Roger Deakins, 2019 — still \d of its page\n  preview https:\/\/film-grab\.com\/\S+\/thumb\/1917_\d+\.jpg\S* · page https:\/\/film-grab\.com\/2020\/09\/01\/1917\//);
    expect(found.said).toContain("film-grab does not search by words");
    expect(asked).toHaveLength(1);
    expect((await run("pva_search_reference_pictures", { director: "Deakins" })).said).toMatch(/^0 stills from film-grab\n⚠️ film-grab: it answered 3 films, and none has the credits asked for \(director Deakins\)/);

    const still = found.details.stills[0].id;
    await run("pva_save_reference_picture", { ...ref, provider: "film-grab", still });
    const record = json(`${own}/references/1917-2019.reference.json`);
    expect(record).toMatchObject({
      use: "reference-only", useSetBy: "engine", terms: expect.stringContaining("don’t own the imagery"),
      from: { kind: "film", title: "1917", director: "Sam Mendes", cinematographer: "Roger Deakins", year: 2019, pageUrl: "https://film-grab.com/2020/09/01/1917/", provider: "film-grab", itemId: still },
    });
    expect(validateResearch("ReferencePicture", record)).toEqual([]);

    // Nor as a copy with another name, nor said to be free by the person themselves.
    const kept = readFileSync(join(root, own, record.file.path));
    const copy = put(`${own}/assets/images/take.png`, kept);
    const refusal = /is kept as a reference only: it is a frame of «1917» \(Sam Mendes, 2019\)/;
    expect(() => refuseReferencesGiven(root, "pva_generate_wan_video", { ...ref, imagePath: "assets/images/take.png" })).toThrow(refusal);
    await expect(run("pva_save_reference_picture", { ...ref, id: "1917-2019", replace: true, use: "free" }, "human")).rejects.toThrow(/reference-only/);
    expect(checkReferences(join(root, own))).toEqual({ ok: false, problems: [{ path: "assets/images/take.png", message: expect.stringMatching(refusal) }] });
    if (ref === SHOT) {
      await expect(ingestFootage(root, "tide", copy, { origin: "camera" })).rejects.toThrow(refusal);
      const cut = { apiVersion: "studio.video/v1alpha1", kind: "CutTimeline", unit: shotUnit("tide", "010-shore", "010-sky"), revision: 0, format: { id: "hd-24", width: 1920, height: 1080, fps: 24 },
        tracks: [{ id: "v1", kind: "video", role: "picture", clips: [{ id: "take", source: { path: "assets/images/take.png" }, at: 0, duration: 24 }] }] };
      expect(() => writeCut(root, shotUnit("tide", "010-shore", "010-sky"), cut as never, { by: "person" })).toThrow(refusal);
    }
  });

  it("of a file of one's own, the person says the use, and the record says who did", async () => {
    const run = tools();
    const own = put("elsewhere/My Photo.png", fakePicture(800, 600, "mine"));
    await expect(run("pva_save_reference_picture", { ...SHOT, file: own }, "human")).rejects.toThrow(/say the file's use/);
    await run("pva_save_reference_picture", { ...SHOT, file: own, use: "free" }, "human");
    expect(json("tide/scenes/010-shore/shots/010-sky/references/my-photo.reference.json")).toMatchObject({ use: "free", useSetBy: "human", from: { kind: "own-file", originalName: "My Photo.png" } });
    expect(readFileSync(own)).toEqual(fakePicture(800, 600, "mine"));

    // A frame saved by hand from a site, already uploaded: recorded where it is, with the film's credits.
    put("tide/references/Frame 12.png", fakePicture(1280, 720, "by hand"));
    expect((await run("pva_reference_pictures", { ...SHOT })).said).toMatch(/With no record.*tide\/references\/Frame 12\.png/);
    await run("pva_save_reference_picture", { channel: "tide", file: "references/Frame 12.png", use: "reference-only", title: "Salt Road", director: "Ivo Lenz", year: 1962, page: "https://example.org/salt" });
    expect(json("tide/references/salt-road-1962.reference.json")).toMatchObject({ useSetBy: "agent", file: { path: "references/Frame 12.png" }, from: { kind: "film", title: "Salt Road", pageUrl: "https://example.org/salt" } });
    expect((await run("pva_reference_pictures", { ...SHOT })).details.unrecorded).toEqual([]);

    // Its use is changed in its own record, and nowhere else.
    await expect(run("pva_save_reference_picture", { ...SHOT, file: join(root, "tide/references/Frame 12.png"), use: "free" }, "human")).rejects.toThrow(/kept already: salt-road-1962|reference-only already: salt-road-1962/);
    const freed = await run("pva_save_reference_picture", { channel: "tide", id: "salt-road-1962", use: "free", note: "mine after all", replace: true }, "human");
    // What the call does not say stays.
    expect(json("tide/references/salt-road-1962.reference.json")).toMatchObject({ use: "free", useSetBy: "human", note: "mine after all", addedBy: "agent", from: { title: "Salt Road", director: "Ivo Lenz", year: 1962, pageUrl: "https://example.org/salt", originalName: "Frame 12.png" } });
    expect(freed.said).toMatch(/Free to use, as the person says/);
    expect(freed.said).not.toMatch(/reference only/i);
    expect(existsSync(join(root, "tide/references/Frame 12.png"))).toBe(true);
  });

  it("Sergio never says a picture is free, nor changes what a person said of one, and saves reference-only", async () => {
    const run = tools();
    const frame = put("elsewhere/frame.png", fakePicture(1280, 720, "a frame"));
    for (const more of [{}, { title: "Salt Road" }]) await expect(run("pva_save_reference_picture", { ...SHOT, file: frame, use: "free", ...more })).rejects.toThrow(/person's to say, from the application's window/);
    await run("pva_save_reference_picture", { ...SHOT, id: "kept", file: frame, title: "Salt Road", use: "reference-only", note: "the plain" }, "human");
    const at = "tide/scenes/010-shore/shots/010-sky/references/kept.reference.json";
    for (const params of [{ use: "free" }, { file: "references/kept.png", use: "free" }]) await expect(run("pva_save_reference_picture", { ...SHOT, id: "kept", replace: true, ...params })).rejects.toThrow(/person's to say/);
    await run("pva_save_reference_picture", { ...SHOT, id: "kept", replace: true, tags: ["noon"], note: "" });
    expect(json(at)).toMatchObject({ use: "reference-only", useSetBy: "human", tags: ["noon"], from: { title: "Salt Road" } });
    expect(json(at)).not.toHaveProperty("note");
    // One a person set free stays as they said, and Sergio does not take that back either.
    await run("pva_save_reference_picture", { ...SHOT, id: "kept", replace: true, use: "free" }, "human");
    await expect(run("pva_save_reference_picture", { ...SHOT, id: "kept", replace: true, use: "reference-only" })).rejects.toThrow(/person's to say/);
    await run("pva_save_reference_picture", { ...SHOT, id: "kept", replace: true, note: "again" });
    expect(json(at)).toMatchObject({ use: "free", useSetBy: "human", note: "again" });
    // Said nothing of its use, what Sergio saves is reference-only.
    await run("pva_save_reference_picture", { channel: "lessons", id: "mine", file: put("elsewhere/other.png", fakePicture(10, 10, "other")) });
    expect(json("lessons/references/mine.reference.json")).toMatchObject({ use: "reference-only", useSetBy: "agent" });
  });

  it("a provider's still stays reference-only, by whoever and however it is given again, whatever its record says since", async () => {
    const run = tools();
    await run("pva_save_reference_picture", { ...SHOT, provider: "fake-stills", still: "ferry-1" });
    const folder = "tide/scenes/010-shore/shots/010-sky/references";
    const still = join(root, folder, "the-night-ferry-1975.png");
    const copy = put("tide/assets/copy.png", readFileSync(still));
    const again = { ...SHOT, id: "the-night-ferry-1975", replace: true };
    for (const params of [
      { channel: "tide", file: copy, use: "free" }, { ...again, use: "free" }, { ...again, file: "references/the-night-ferry-1975.png", use: "free" },
      // Its record is not made another picture's, which would leave this one with none.
      { ...again, file: put("elsewhere/other.png", fakePicture(10, 10, "other")), use: "free" }, { ...again, provider: "fake-stills", still: "ferry-2" }, { ...again, title: "Mine" },
    ]) await expect(run("pva_save_reference_picture", params, "human"), JSON.stringify(params)).rejects.toThrow(/whoever asks|not which picture it is of|the provider said/);
    // Its record gone, by the person's own hand, the still is the provider's all the same.
    const history = { origin: "human" as const };
    await placeOutputs(join(root, folder, ".."), [], history, { remove: ["references/the-night-ferry-1975.reference.json"] });
    await expect(run("pva_save_reference_picture", { channel: "tide", file: copy, use: "free" }, "human")).rejects.toThrow(/saved from fake-stills.*whatever its record says since/);
    expect(referenceLook(root, "tide").refusal(copy)).toMatch(/The Night Ferry/);
  });

  it("refuses what is no picture, what is not there, and what is said twice or by halves", async () => {
    const run = tools();
    const text = put("elsewhere/secret.png", "not a picture");
    for (const [params, why] of [
      [{ file: text, use: "reference-only" }, /is not a picture/], [{ file: join(root, "none.png"), use: "reference-only" }, /no file/], [{ file: "../../../../../elsewhere/secret.png", use: "reference-only" }, /outside|escapes/],
      [{}, /say what to save/], [{ provider: "fake-stills" }, /its provider and its id/], [{ provider: "fake-stills", still: "ferry-1", file: text }, /say what to save/],
      [{ file: text, use: "reference-only", director: "X" }, /say its title too/],
    ] as const) await expect(run("pva_save_reference_picture", { ...EPISODE, ...params })).rejects.toThrow(why);
    expect(existsSync(join(root, "lessons/series/physics/episodes/tides/references"))).toBe(false);
  });
});
