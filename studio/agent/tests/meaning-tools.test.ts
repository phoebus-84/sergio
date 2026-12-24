// A film's media found by what they show (ADR-0087), through the tools, on a
// scratch library. The embedder is a fake whose space is a picture's mean
// colour and whose words are colours' names, and that counts what it reads.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createArchive, licenceFromName, type ArchiveItem, type Provider } from "@av/archive-media";
import { MediaIndexError, type Embedder } from "@av/media-index";
import { MEANING_TOOLS, validateMeaningAnswer } from "@studio/contracts/src/media-meaning.mjs";
import { reconcileTurn, requestLedger, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { withLedger } from "@studio/contracts/src/write-ledger.mjs";
import { fetchIntoWorkspace, reuseLocalMedia } from "@studio/episode";
import { annotateFootage, createFilm, ingestFootage, readFootage } from "@studio/film";
import { clipInstants, footageAllowed } from "../src/media-meaning.js";
import { MODEL_MISSING, registerMeaningTools } from "../src/meaning-tools.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const COLOURS: Record<string, number[]> = { red: [1, 0, 0], rosso: [1, 0, 0], green: [0, 1, 0], verde: [0, 1, 0], blue: [0, 0, 1], blu: [0, 0, 1], yellow: [1, 1, 0] };

class FakeEmbedder implements Embedder {
  read: string[] = [];
  /** Called before each batch of pictures. */
  before: () => void = () => undefined;
  constructor(readonly model = "colours@1", readonly dimension = 3) {}
  async pictures(files: readonly string[], options: { signal?: AbortSignal } = {}): Promise<Float32Array[]> {
    this.before();
    if (options.signal?.aborted) throw new MediaIndexError("cancelled", "cancelled");
    this.read.push(...files);
    return files.map((file) => {
      const rgb = spawnSync("ffmpeg", ["-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "pipe:1"]).stdout;
      if (rgb.length !== 3) throw new MediaIndexError(`${file} is not a picture FFmpeg can read`, "unreadable-picture");
      return Float32Array.from({ length: this.dimension }, (_, k) => (rgb[k] ?? 0) + 1);
    });
  }
  async text(texts: readonly string[]): Promise<Float32Array[]> {
    return texts.map((text) => {
      const out = new Float32Array(this.dimension);
      for (const word of text.toLowerCase().split(/\s+/)) (COLOURS[word] ?? []).forEach((n, k) => { out[k]! += n; });
      return out.some((n) => n > 0) ? out : out.fill(1);
    });
  }
}

function toolsWith(embedder?: () => Embedder) {
  const registered = new Map<string, any>();
  registerMeaningTools({ on: () => undefined, registerTool: (t: { name: string }) => registered.set(t.name, t) } as never, embedder ? { embedder } : {});
  const run = async (name: string, params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: (u: any) => void) => {
    const result = await registered.get(name)!.execute("call", params, signal, onUpdate);
    // Whatever a tool answers is what its schema says.
    const definition = result.isError ? "MeaningRefusal" : MEANING_TOOLS[name as keyof typeof MEANING_TOOLS];
    expect(validateMeaningAnswer(definition, JSON.parse(JSON.stringify(result.details))), name).toEqual([]);
    return { ...result, text: result.content[0].text as string };
  };
  return Object.assign(run, { registered });
}

let scratch: string;
let template: string;
let root: string;
const previous = { library: process.env.AVG_LIBRARY_ROOT, models: process.env.SERGIO_MODELS_DIR };
const film = (...parts: string[]) => join(root, "tide", ...parts);
const colour = (file: string, name: string, size = "1600x900") => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${name}:s=${size}`, "-frames:v", "1", file]);

/** A film with a clip that goes red, green, blue; a still; and three archive pictures, one of a licence the film does not take. */
beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "meaning-tools-"));
  template = join(scratch, "template");
  if (!hasFfmpeg) return;
  createFilm(template, { slug: "tide", title: "Tide" } as never);
  const clip = join(scratch, "DSC 0001.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...["red", "lime", "blue"].flatMap((c) => ["-f", "lavfi", "-i", `color=${c}:s=320x180:r=10:d=6`]),
    "-filter_complex", "concat=n=3:v=1:a=0", "-pix_fmt", "yuv420p", clip]);
  colour(join(scratch, "wall.png"), "yellow", "320x180");
  await ingestFootage(template, "tide", clip, { scene: "010-shore" });
  await ingestFootage(template, "tide", join(scratch, "wall.png"), { origin: "stock", tags: ["texture"] });
  const items: Record<string, [string, string]> = { sky: ["blue", "CC0"], leaf: ["lime", "CC BY 4.0"], rose: ["red", "CC BY-NC 4.0"] };
  const item = (id: string): ArchiveItem => ({
    provider: "museum", id, mediaType: "image", title: `The ${id}`, landingUrl: `https://museum.example/${id}`, fileUrl: `https://files.example/${id}.png`,
    width: 1600, height: 900, licence: licenceFromName(items[id]![1])!, attribution: `«The ${id}»`, raw: { id },
  });
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [], item: async (id) => item(id) };
  const fake = (async (url: string) => new Response(new Uint8Array(readFileSync(join(scratch, url.split("/").pop()!))), { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
  const archive = createArchive({ userAgent: "test", registry: [provider], fetch: fake, sleep: async () => undefined, minIntervalMs: 0 });
  mkdirSync(join(template, "tide", "scenes", "010-shore", "shots", "010-sky"), { recursive: true });
  for (const [id, [name]] of Object.entries(items)) {
    colour(join(scratch, `${id}.png`), name);
    await fetchIntoWorkspace(id === "sky" ? join(template, "tide", "scenes", "010-shore", "shots", "010-sky") : join(template, "tide"), {
      archive, provider: "museum", id, name: id, policy: { allow: ["CC0", "CC-BY", "CC-BY-NC"] },
    });
  }
}, 60_000);
beforeEach(() => {
  root = mkdtempSync(join(scratch, "library-"));
  if (hasFfmpeg) cpSync(template, root, { recursive: true });
  process.env.AVG_LIBRARY_ROOT = root;
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  for (const [name, value] of [["AVG_LIBRARY_ROOT", previous.library], ["SERGIO_MODELS_DIR", previous.models]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const titles = (result: any): string[] => result.details.hits.map((hit: any) => hit.media.title);
const CLIP = () => `footage:${readFootage(root, "tide").find(({ kind }) => kind === "video")!.id}`;
const SKY = "held:scenes/010-shore/shots/010-sky/assets/images/sky.source.json";

describe("without the model", () => {
  it("each tool answers what is missing, how to install it and what works without it", async () => {
    process.env.SERGIO_MODELS_DIR = join(scratch, "no-models");
    const run = toolsWith();
    for (const [name, params] of [
      ["pva_index_media_meaning", {}], ["pva_find_by_meaning", { description: "rain" }], ["pva_find_similar_media", { id: "footage:x" }], ["pva_pick_different_media", { ids: ["footage:x"], keep: 1 }],
    ] as const) {
      const result = await run(name, { channel: "tide", ...params });
      expect(result.isError).toBe(true);
      expect(result.details).toEqual({ code: "model-missing", message: MODEL_MISSING });
    }
    expect(MODEL_MISSING).toMatch(/not installed.*`sergio meaning install`.*pva_footage/);
  });
});

describe("what is said of an input", () => {
  it("every parameter of every tool has a description: a panel is drawn from them", () => {
    const { registered } = toolsWith(() => new FakeEmbedder());
    expect([...registered.keys()]).toEqual(Object.keys(MEANING_TOOLS));
    for (const [name, tool] of registered) {
      for (const [key, schema] of Object.entries<any>(tool.parameters.properties)) expect(schema.description, `${name}.${key}`).toBeTruthy();
    }
  });
});

describe("the instants a clip is indexed by", () => {
  it("are the contact sheet's up to a minute, then closer together than its tiles would be", () => {
    expect(clipInstants(24)).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23]);
    expect(clipInstants(60)).toHaveLength(12);
    expect(clipInstants(61)).toHaveLength(24);
    expect(clipInstants(600)).toHaveLength(120);
    expect(clipInstants(36_000)).toHaveLength(240);
    expect(clipInstants(1.2)).toEqual([0.2, 0.6, 1]);
    expect(clipInstants(0.1)).toEqual([0.05]);
  });

  it("and the middle of each stretch between two cuts that they miss", () => {
    const at = clipInstants(24, [{ start: 0, end: 5.2 }, { start: 5.2, end: 6 }, { start: 6, end: 24 }]);
    expect(at).toHaveLength(13);
    expect(at).toContain(5.6);
  });
});

describe("the film's licence policy on footage", () => {
  const policy = { allow: ["CC0", "CC-BY"] };
  it("admits the film's own, a licence it can read and takes, and nothing it cannot tell", () => {
    expect(footageAllowed({ origin: "camera" }, policy).ok).toBe(true);
    expect(footageAllowed({ origin: "stock", licence: "CC BY 4.0" }, policy).ok).toBe(true);
    expect(footageAllowed({ origin: "stock", licence: "https://creativecommons.org/licenses/by-nc/4.0/" }, policy)).toMatchObject({ ok: false, reason: expect.stringContaining("CC-BY-NC-4.0") });
    expect(footageAllowed({ origin: "camera", licence: "ask the author" }, policy).ok).toBe(false);
    expect(footageAllowed({ origin: "stock" }, policy).ok).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)("a film's index", () => {
  it("finds each file once, a clip with its best instant, by a description in two languages", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    const made = await run("pva_index_media_meaning", { channel: "tide" });
    expect(made.text).toContain("5 files indexed by 16 pictures (5 read now, 0 unchanged)");
    expect(existsSync(film(".cache", "media-index", "index.json"))).toBe(true);

    for (const word of ["green", "verde"]) {
      const found = await run("pva_find_by_meaning", { channel: "tide", description: word, wordsWeight: 0 });
      expect(titles(found).slice(0, 2).sort()).toEqual(["DSC 0001.mp4", "The leaf"]);
      expect(titles(found)).toHaveLength(5);
      const hit = found.details.hits.find((h: any) => h.media.kind === "video");
      expect(hit.at).toBeGreaterThan(6);
      expect(hit.at).toBeLessThan(12);
      expect(hit.media).toMatchObject({ id: CLIP(), source: "footage", workspace: "", scene: "010-shore", origin: "camera", allowed: true, preview: null });
      for (const place of [hit.media.path, hit.media.sheet]) expect(existsSync(film(place))).toBe(true);
    }
    const sky = (await run("pva_find_by_meaning", { channel: "tide", description: "blu", kind: "image", limit: 1 })).details.hits[0];
    expect(sky).toMatchObject({ at: null, media: { id: SKY, workspace: "scenes/010-shore/shots/010-sky", path: "assets/images/sky.png", scene: "010-shore", shot: "010-sky", provider: "museum", licence: "CC0-1.0" } });
    expect(existsSync(film(sky.media.preview))).toBe(true);
  });

  // A film's index is in the film's own folder, which is a unit an agent works on (ADR-0090).
  it.each([
    ["the agent", (work: () => Promise<void>) => work()],
    ["a person", (work: () => Promise<void>) => withLedger(requestLedger(root, { origin: "human" }), work)],
  ])("built by %s in the agent's turn, over another and for the first time, is in no baseline, leaves no line and no kept copy", async (_who, ask) => {
    const unit = { channel: "tide", series: "_", episode: "_" };
    const journal = () => (existsSync(film("journal", "events.jsonl")) ? readFileSync(film("journal", "events.jsonl"), "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    const keptCopies = () => (existsSync(film(".revisions")) ? readdirSync(film(".revisions"), { recursive: true }).length : 0);
    const index = () => readFileSync(film(".cache", "media-index", "index.json"), "utf-8");
    for (const [turn, model] of [["turn_1", "colours@1"], ["turn_2", "colours@2"]] as const) {
      const was = turn === "turn_1" ? null : index();
      const before = { lines: journal().length, copies: keptCopies() };
      const taken = (await takeBaseline(root, unit, turn))!;
      try {
        const lists = film(".cache", "turns", turn, "files");
        const listed = readdirSync(lists).map((name) => readFileSync(join(lists, name), "utf-8")).join("");
        expect(listed).toContain("film.yaml");
        expect(listed).not.toContain("media-index");
        const run = toolsWith(() => new FakeEmbedder(model));
        await ask(async () => {
          expect((await run("pva_index_media_meaning", { channel: "tide" })).isError).toBeUndefined();
          const { hits } = (await run("pva_find_by_meaning", { channel: "tide", description: "blue", kind: "image" })).details;
          expect(existsSync(film(hits[0].media.preview))).toBe(true);
        });
        expect(index()).not.toBe(was);
        // The agent's own, beside it: the turn does tell what is its.
        writeFileSync(film(`${turn}.md`), "mine");
        expect((await reconcileTurn(root, unit, turn)).outcome).toBe("closed");
      } finally {
        taken.lease.letGo();
      }
      expect(journal().slice(before.lines).map(({ type, data }) => [type, data.path])).toEqual([["file-changed", `${turn}.md`]]);
      expect(keptCopies()).toBe(before.copies);
    }
  });

  it("holds to every filter", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    await run("pva_index_media_meaning", { channel: "tide" });
    const with_ = async (filters: object) => titles(await run("pva_find_by_meaning", { channel: "tide", description: "red", ...filters })).sort();
    expect(await with_({ scope: "footage" })).toEqual(["DSC 0001.mp4", "wall.png"]);
    expect(await with_({ scope: "held" })).toEqual(["The leaf", "The rose", "The sky"]);
    expect(await with_({ kind: "video" })).toEqual(["DSC 0001.mp4"]);
    expect(await with_({ origin: "camera" })).toEqual(["DSC 0001.mp4"]);
    expect(await with_({ origin: "stock", scope: "footage" })).toEqual(["wall.png"]);
    expect(await with_({ forScene: "010-shore" })).toEqual(["DSC 0001.mp4", "The sky"]);
    expect(await with_({ without: [CLIP(), SKY] })).toEqual(["The leaf", "The rose", "wall.png"]);
    expect(await with_({ limit: 1, wordsWeight: 0, scope: "held" })).toEqual(["The rose"]);
    // The film's own policy, not this tool's: the default takes no NC, and a stock clip with no licence cannot be told.
    expect(await with_({ onlyAllowed: true })).toEqual(["DSC 0001.mp4", "The leaf", "The sky"]);
    writeFileSync(film("settings.yaml"), "archiveMedia:\n  licences: [CC-BY-NC]\n");
    expect(await with_({ onlyAllowed: true, scope: "held" })).toEqual(["The rose"]);
    const none = await run("pva_find_by_meaning", { channel: "tide", description: "red", forScene: "nowhere" });
    expect([none.isError, none.details.hits, none.details.searched]).toEqual([undefined, [], 0]);
  });

  it("reads again only what changed, and says what it did", async () => {
    const embedder = new FakeEmbedder();
    const run = toolsWith(() => embedder);
    await run("pva_index_media_meaning", { channel: "tide" });
    expect(embedder.read).toHaveLength(16);
    embedder.read = [];
    const again = await run("pva_index_media_meaning", { channel: "tide" });
    expect(embedder.read).toEqual([]);
    expect(again.details).toMatchObject({ embedded: 0, pictures: 0, kept: 5, copied: 0, removed: 0 });

    // The same bytes in another shot cost nothing, and are answered once, their other place said.
    mkdirSync(film("scenes", "020-wood"), { recursive: true });
    await reuseLocalMedia(film(), SKY.slice("held:".length), "scenes/020-wood", "above", {});
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 0, copied: 1, items: 6 });
    expect(embedder.read).toEqual([]);
    const blue = await run("pva_find_by_meaning", { channel: "tide", description: "blue", scope: "held", limit: 1 });
    expect([blue.details.hits[0].media.id, ...blue.details.hits[0].media.alsoAt].sort()).toEqual([SKY, "held:scenes/020-wood/assets/images/above.source.json"]);
    expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "blue", scope: "held", without: [SKY] }))).not.toContain("The sky");

    // A file gone from the film, and a new one.
    for (const name of ["rose.png", "rose.source.json"]) rmSync(film("assets", "images", name));
    expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "red" }))).not.toContain("The rose");
    colour(join(scratch, "new.png"), "white", "64x64");
    await ingestFootage(root, "tide", join(scratch, "new.png"));
    const behind = await run("pva_find_by_meaning", { channel: "tide", description: "red" });
    expect(behind.details.notIndexed).toBe(1);
    expect(behind.text).toContain("pva_index_media_meaning brings it up to date");
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 1, removed: 1, items: 6 });
    expect(embedder.read).toHaveLength(1);
  }, 30_000);

  it("gives two files that changed places each its own picture", async () => {
    const embedder = new FakeEmbedder();
    const run = toolsWith(() => embedder);
    await run("pva_index_media_meaning", { channel: "tide" });
    const place = (name: string, file: string) => film("assets", "images", `${name}.${file}`);
    const [leaf, rose] = ["leaf", "rose"].map((name) => ({ png: readFileSync(place(name, "png")), record: JSON.parse(readFileSync(place(name, "source.json"), "utf-8")) }));
    for (const [name, other] of [["leaf", rose!], ["rose", leaf!]] as const) {
      writeFileSync(place(name, "png"), other.png);
      writeFileSync(place(name, "source.json"), JSON.stringify({ ...other.record, file: { ...other.record.file, path: `assets/images/${name}.png` } }));
    }
    embedder.read = [];
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ copied: 2, embedded: 0, items: 5 });
    expect(embedder.read).toEqual([]);
    const best = (await run("pva_find_by_meaning", { channel: "tide", description: "green", scope: "held", wordsWeight: 0, limit: 1 })).details.hits[0];
    expect(best.media).toMatchObject({ title: "The leaf", path: "assets/images/rose.png" });
    expect(best.picture).toBeGreaterThan(0.95);
  });

  it("counts an annotation at once, by the weight given", async () => {
    const embedder = new FakeEmbedder();
    const run = toolsWith(() => embedder);
    await run("pva_index_media_meaning", { channel: "tide" });
    const wall = readFootage(root, "tide").find(({ kind }) => kind === "image")!;
    annotateFootage(root, "tide", wall.id, { notes: "nonna in cucina" });
    embedder.read = [];
    const found = await run("pva_find_by_meaning", { channel: "tide", description: "nonna", wordsWeight: 1 });
    expect(found.details.hits[0]).toMatchObject({ words: 1, media: { title: "wall.png" } });
    expect((await run("pva_find_by_meaning", { channel: "tide", description: "nonna", wordsWeight: 0 })).details.hits[0].words).toBeNull();
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 0, kept: 5 });
    expect(embedder.read).toEqual([]);
  });

  it("can be stopped, keeps what was done and goes on from there", async () => {
    const embedder = new FakeEmbedder();
    const run = toolsWith(() => embedder);
    const stop = new AbortController();
    let batches = 0;
    // The stills are the first batch; the clip's frames follow.
    embedder.before = () => { if (++batches === 2) stop.abort(); };
    const seen: any[] = [];
    const stopped = await run("pva_index_media_meaning", { channel: "tide" }, stop.signal, (update) => seen.push(update.details));
    expect(stopped.details).toMatchObject({ code: "cancelled", message: expect.stringContaining("is kept") });
    expect(seen.map(({ done, total }) => [done, total])).toEqual([[0, 5], [4, 5]]);
    embedder.read = [];
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ kept: 4, embedded: 1, pictures: 12 });
    expect((await run("pva_index_media_meaning", { channel: "tide" }, AbortSignal.abort())).details.code).toBe("cancelled");
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith("sergio-meaning-"))).toEqual([]);
  });

  it("refuses to compare two models, and builds the index again when refreshed", async () => {
    await toolsWith(() => new FakeEmbedder())("pva_index_media_meaning", { channel: "tide" });
    const run = toolsWith(() => new FakeEmbedder("colours@2", 4));
    const refused = await run("pva_find_by_meaning", { channel: "tide", description: "red" });
    expect(refused.details).toMatchObject({ code: "other-model", message: expect.stringMatching(/colours@1.*not colours@2.*pva_index_media_meaning/) });
    const rebuilt = await run("pva_index_media_meaning", { channel: "tide" });
    expect(rebuilt.details).toMatchObject({ embedded: 5, kept: 0, model: "colours@2", rebuilt: expect.stringContaining("colours@1") });
    expect((await run("pva_find_by_meaning", { channel: "tide", description: "red" })).isError).toBeUndefined();
  });

  it("names a file it cannot read, and indexes the others", async () => {
    writeFileSync(film(readFootage(root, "tide").find(({ kind }) => kind === "image")!.path), "no longer a picture");
    const clip = readFootage(root, "tide").find(({ kind }) => kind === "video")!;
    for (const path of [clip.path, clip.proxy!]) rmSync(film(path));
    const made = await toolsWith(() => new FakeEmbedder())("pva_index_media_meaning", { channel: "tide" });
    expect(made.isError).toBeUndefined();
    expect(made.details.items).toBe(3);
    expect(made.details.problems.map(({ title }: any) => title).sort()).toEqual(["DSC 0001.mp4", "wall.png"]);
    expect(JSON.stringify(made.details)).not.toContain(root);
  });

  it("answers files like one, and the most different of a list", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    await run("pva_index_media_meaning", { channel: "tide" });
    const like = await run("pva_find_similar_media", { channel: "tide", id: CLIP(), at: 16, diversity: 0, limit: 1 });
    expect(titles(like)).toEqual(["The sky"]);
    expect(like.details.searched).toBe(4);
    const id = (name: string) => `held:assets/images/${name}.source.json`;
    const picked = await run("pva_pick_different_media", { channel: "tide", ids: [CLIP(), id("leaf"), id("rose"), SKY, "footage:nobody"], keep: 3 });
    expect(picked.details.picks.map(({ media }: any) => media.title).sort()).toEqual(["The leaf", "The rose", "The sky"]);
    expect(picked.details.notIndexed).toEqual(["footage:nobody"]);
    expect((await run("pva_find_similar_media", { channel: "tide", id: "footage:nobody" })).details.code).toBe("not-indexed");
  });

  it("makes a still to look at for a video with no contact sheet", async () => {
    const catalog = film("footage", "catalog.json");
    const log = JSON.parse(readFileSync(catalog, "utf-8"));
    for (const clip of log.clips) delete clip.sheet;
    writeFileSync(catalog, JSON.stringify(log));
    const run = toolsWith(() => new FakeEmbedder());
    await run("pva_index_media_meaning", { channel: "tide" });
    const { media } = (await run("pva_find_by_meaning", { channel: "tide", description: "red", kind: "video" })).details.hits[0];
    expect(media.sheet).toBeNull();
    expect(existsSync(film(media.preview))).toBe(true);
  });

  it("says when there is no index, no film, no slug, or a cache that leads elsewhere", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    expect((await run("pva_find_by_meaning", { channel: "tide", description: "red" })).details).toMatchObject({ code: "not-indexed", message: expect.stringContaining("pva_index_media_meaning") });
    expect((await run("pva_index_media_meaning", { channel: "nowhere" })).details).toEqual({ code: "failed", message: "there is no film or channel nowhere" });
    expect(existsSync(join(root, "nowhere"))).toBe(false);
    expect((await run("pva_index_media_meaning", { channel: "../tide" })).details.message).toContain("is not a slug");
    const outside = mkdtempSync(join(scratch, "outside-"));
    symlinkSync(outside, film(".cache"));
    expect((await run("pva_index_media_meaning", { channel: "tide" })).details.message).toContain("is not a folder of its own: it is a link");
    expect(readdirSync(outside)).toEqual([]);
  });

  describe("when the files are no longer what was logged", () => {
    const clipOf = (kind: "video" | "image") => readFootage(root, "tide").find((clip) => clip.kind === kind)!;
    const footage = async (run: ReturnType<typeof toolsWith>, description = "red") => (await run("pva_find_by_meaning", { channel: "tide", description, scope: "footage", wordsWeight: 0 })).details;

    it("reads a still that was written over again, and does not answer it before", async () => {
      const embedder = new FakeEmbedder();
      const run = toolsWith(() => embedder);
      await run("pva_index_media_meaning", { channel: "tide" });
      colour(film(clipOf("image").path), "blue", "320x180");
      const before = await footage(run, "blue");
      expect(before.hits.map((hit: any) => hit.media.title)).toEqual(["DSC 0001.mp4"]);
      expect(before.notIndexed).toBe(1);
      embedder.read = [];
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 1, kept: 4, removed: 0, problems: [] });
      expect(embedder.read).toHaveLength(1);
      expect(await footage(run, "blue")).toMatchObject({ notIndexed: 0, hits: [{ media: { title: "wall.png" } }, {}] });
      embedder.read = [];
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 0, kept: 5 });
      expect(embedder.read).toEqual([]);
    });

    it("reads a clip that was written over from the file and not from its old proxy, and shows no old sheet", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=yellow:s=320x180:r=10:d=3", "-pix_fmt", "yuv420p", film(clipOf("video").path)]);
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 1, pictures: 6 });
      const hit = (await footage(run, "yellow")).hits.find((h: any) => h.media.kind === "video");
      expect(hit.picture).toBeGreaterThan(0.95);
      expect(hit.at).toBeLessThan(3);
      expect(hit.media.sheet).toBeNull();
      expect(existsSync(film(hit.media.preview))).toBe(true);
    });

    it("never answers a file that is not there, and takes it out", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      const [wall, clip] = [clipOf("image"), clipOf("video")];
      rmSync(film(wall.path));
      // Its proxy is still there: the film cannot use the clip all the same.
      rmSync(film(clip.path));
      rmSync(film("assets", "images", "rose.png"));
      const found = await run("pva_find_by_meaning", { channel: "tide", description: "red" });
      expect(titles(found).sort()).toEqual(["The leaf", "The sky"]);
      expect((await run("pva_find_similar_media", { channel: "tide", id: `footage:${wall.id}` })).details.code).toBe("not-indexed");
      const done = (await run("pva_index_media_meaning", { channel: "tide" })).details;
      expect(done).toMatchObject({ items: 2, removed: 3, embedded: 0 });
      expect(done.problems.map(({ title, message }: any) => [title, message]).sort()).toEqual([["DSC 0001.mp4", "the file is not there"], ["wall.png", "the file is not there"]]);
    });

    it("hashes a file only touched once, and embeds nothing", async () => {
      const embedder = new FakeEmbedder();
      const run = toolsWith(() => embedder);
      await run("pva_index_media_meaning", { channel: "tide" });
      const wall = film(clipOf("image").path);
      utimesSync(wall, new Date(), new Date(Date.now() + 60_000));
      embedder.read = [];
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 0, kept: 5 });
      expect(embedder.read).toEqual([]);
      expect((await footage(run)).notIndexed).toBe(0);
      // Not hashed again: bytes changed under the same size and time are not seen, which shows that none are read.
      const { atime, mtime, size } = statSync(wall);
      writeFileSync(wall, Buffer.alloc(size, 1));
      utimesSync(wall, atime, mtime);
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ embedded: 0, kept: 5, problems: [] });
    });

    it("trusts the log for a file as it was brought in, and reads one changed before it was ever indexed", async () => {
      colour(film(clipOf("image").path), "blue", "320x180");
      utimesSync(film(clipOf("image").path), new Date(), new Date(Date.now() + 60_000));
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      expect((await footage(run, "blue")).hits[0].media.title).toBe("wall.png");
    });
  });

  describe("what leads out of the film", () => {
    const outside = () => {
      const dir = mkdtempSync(join(scratch, "outside-"));
      colour(join(dir, "secret.png"), "red", "64x64");
      return dir;
    };
    const relog = (change: (clip: any) => void) => {
      const log = JSON.parse(readFileSync(film("footage", "catalog.json"), "utf-8"));
      log.clips.filter((clip: any) => clip.kind === "image").forEach(change);
      writeFileSync(film("footage", "catalog.json"), JSON.stringify(log));
    };

    it("is not written to, wherever in the index's folder the link is", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      const log = JSON.parse(readFileSync(film("footage", "catalog.json"), "utf-8"));
      for (const clip of log.clips) delete clip.sheet;
      writeFileSync(film("footage", "catalog.json"), JSON.stringify(log));
      for (const at of [[".cache"], [".cache", "media-index"], [".cache", "media-index", "stills"]]) {
        rmSync(film(".cache"), { recursive: true, force: true });
        mkdirSync(film(...at.slice(0, -1)), { recursive: true });
        const dir = outside();
        symlinkSync(dir, film(...at));
        const refused = await run("pva_index_media_meaning", { channel: "tide" });
        expect(refused.details, at.join("/")).toMatchObject({ code: "failed", message: expect.stringContaining("is not a folder of its own: it is a link") });
        expect(readdirSync(dir), at.join("/")).toEqual(["secret.png"]);
      }
    });

    it("is not used, for a question either, when it stays in the film (ADR-0088)", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      renameSync(film(".cache", "media-index"), film("notes"));
      symlinkSync(film("notes"), film(".cache", "media-index"));
      const before = readdirSync(film("notes"));
      for (const [name, params] of [["pva_index_media_meaning", {}], ["pva_find_by_meaning", { description: "red" }]] as const) {
        expect((await run(name, { channel: "tide", ...params })).details, name).toMatchObject({ code: "failed", message: expect.stringContaining("is not a folder of its own: it is a link") });
      }
      expect(readdirSync(film("notes"))).toEqual(before);
    });

    it("stops the making of the index when it is laid while it runs", async () => {
      const embedder = new FakeEmbedder();
      const dir = outside();
      let laid = false;
      embedder.before = () => {
        if (laid) return;
        laid = true;
        rmSync(film(".cache"), { recursive: true, force: true });
        symlinkSync(dir, film(".cache"));
      };
      const refused = await toolsWith(() => embedder)("pva_index_media_meaning", { channel: "tide" });
      expect(laid).toBe(true);
      expect(refused.details).toMatchObject({ code: "failed", message: expect.stringContaining("is not a folder of its own: it is a link") });
      expect(readdirSync(dir)).toEqual(["secret.png"]);
    });

    it("is said once, with what to remove, when it is where a file of the index goes", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      const rows = film(".cache", "media-index", "rows.1.jsonl");
      rmSync(rows);
      symlinkSync(film("film.yaml"), rows);
      for (const [name, params] of [["pva_index_media_meaning", {}], ["pva_find_by_meaning", { description: "red" }]] as const) {
        const refused = await run(name, { channel: "tide", ...params });
        expect(refused.details).toEqual({ code: "failed", message: ".cache/media-index/rows.1.jsonl is a link, where the index keeps a file of its own: remove it, then try again" });
      }
      rmSync(rows);
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ items: 5, rebuilt: expect.stringContaining("not whole") });
    });

    it("says that a damaged index has to be refreshed, and the refresh makes it again", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      const head = film(".cache", "media-index", "index.json");
      writeFileSync(head, readFileSync(head, "utf-8").replace('"generation":1', '"generation":0'));
      expect((await run("pva_find_by_meaning", { channel: "tide", description: "red" })).details).toMatchObject({ code: "damaged", message: expect.stringContaining("pva_index_media_meaning") });
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ items: 5, embedded: 5, rebuilt: expect.any(String) });
    });

    it("is not read: a path of the log that climbs out, or a link the log does not say", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      const dir = outside();
      cpSync(join(dir, "secret.png"), join(root, "secret.png"));
      const wall = readFootage(root, "tide").find(({ kind }) => kind === "image")!;
      for (const harm of [
        () => relog((clip) => { clip.path = "../secret.png"; }),
        () => relog((clip) => { clip.path = "footage/media/linked.png"; }),
      ]) {
        rmSync(film("footage", "media", "linked.png"), { force: true });
        symlinkSync(join(dir, "secret.png"), film("footage", "media", "linked.png"));
        harm();
        const embedder = new FakeEmbedder();
        const made = await toolsWith(() => embedder)("pva_index_media_meaning", { channel: "tide" });
        expect(made.details.items).toBe(4);
        expect(made.details.problems).toEqual([{ id: `footage:${wall.id}`, title: "wall.png", message: "its place in the log is outside the film: it is not read" }]);
        expect(embedder.read.filter((file) => /secret|linked/.test(file))).toEqual([]);
        expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "red" }))).not.toContain("wall.png");
      }
    });

    it("is not answered when the log is changed after the index was made", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", { channel: "tide" });
      const wall = readFootage(root, "tide").find(({ kind }) => kind === "image")!;
      cpSync(film(wall.path), join(root, "wall.png"), { preserveTimestamps: true });
      relog((clip) => { clip.path = "../wall.png"; });
      expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "red" }))).not.toContain("wall.png");
    });

    it("is read when the log says the footage is linked, and gone with its disk", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      const dir = outside();
      await ingestFootage(root, "tide", join(dir, "secret.png"), { link: true });
      expect((await run("pva_index_media_meaning", { channel: "tide" })).details).toMatchObject({ items: 6, problems: [] });
      expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "red" }))).toContain("secret.png");
      rmSync(join(dir, "secret.png"));
      expect(titles(await run("pva_find_by_meaning", { channel: "tide", description: "red" }))).not.toContain("secret.png");
    });
  });

  it("refuses a name a tool does not take, dropping none", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    await run("pva_index_media_meaning", { channel: "tide" });
    for (const [name, params] of [
      ["pva_index_media_meaning", { channel: "tide", film: "tide" }], ["pva_find_by_meaning", { channel: "tide", description: "red", shot: "010-sky" }],
      ["pva_find_similar_media", { channel: "tide", id: SKY, licence: "CC0" }], ["pva_pick_different_media", { channel: "tide", ids: [SKY], keep: 1, scope: "held" }],
    ] as const) {
      const extra = Object.keys(params).at(-1)!;
      const refused = await run(name, params);
      expect(refused.details).toMatchObject({ code: "bad-input", message: expect.stringContaining(`${name} takes no "${extra}"`) });
      expect(run.registered.get(name).parameters.additionalProperties).toBe(false);
    }
  });

  describe("from an episode of a series", () => {
    const EPISODES = "series/one/episodes";
    const asking = { channel: "sample", series: "one", episode: "today" };
    /** A channel with two episodes: the leaf and the rose held by an earlier one, the sky by the one asking. */
    beforeEach(() => {
      for (const [from, episode] of [[film(), "earlier"], [film("scenes", "010-shore", "shots", "010-sky"), "today"]] as const) {
        const to = join(root, "sample", EPISODES, episode);
        mkdirSync(to, { recursive: true });
        for (const folder of ["assets", "artifacts"]) cpSync(join(from, folder), join(to, folder), { recursive: true });
      }
    });

    it("finds by description what the episode and its channel hold, and says which it has already", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      const made = await run("pva_index_media_meaning", asking);
      expect(made.details).toMatchObject({ project: "sample", unit: "sample/one/today", items: 3, inUnit: 1, embedded: 3 });
      expect(existsSync(join(root, "sample", ".cache", "media-index", "index.json"))).toBe(true);

      const verde = await run("pva_find_by_meaning", { ...asking, description: "verde" });
      expect(titles(verde)[0]).toBe("The leaf");
      expect(verde.details.hits[0].media).toMatchObject({ workspace: `${EPISODES}/earlier`, inUnit: false, recordPath: `${EPISODES}/earlier/assets/images/leaf.source.json`, scene: null });
      expect(verde.text).toContain(`pva_reuse_local_media with sourceRecordPath ${EPISODES}/earlier/assets/images/leaf.source.json`);
      expect((await run("pva_find_by_meaning", { ...asking, description: "blue", limit: 1 })).details.hits[0].media).toMatchObject({ title: "The sky", workspace: `${EPISODES}/today`, inUnit: true });

      // What it names is what the reuse takes; then the episode's own copy is the one answered.
      await reuseLocalMedia(join(root, "sample"), verde.details.hits[0].media.recordPath, `${EPISODES}/today`, "leaf", {});
      expect((await run("pva_index_media_meaning", { ...asking, episode: "earlier" })).details).toMatchObject({ unit: "sample/one/earlier", embedded: 0, copied: 1 });
      const own = (await run("pva_find_by_meaning", { ...asking, description: "verde", limit: 1 })).details.hits[0].media;
      expect(own).toMatchObject({ workspace: `${EPISODES}/today`, inUnit: true, alsoAt: [`held:${EPISODES}/earlier/assets/images/leaf.source.json`] });
      expect((await run("pva_find_by_meaning", { ...asking, episode: "earlier", description: "verde", limit: 1 })).details.hits[0].media.workspace).toBe(`${EPISODES}/earlier`);
    });

    it("does not take for its own what an episode whose name starts as its own holds", async () => {
      cpSync(join(root, "sample", EPISODES, "earlier"), join(root, "sample", EPISODES, "today-again"), { recursive: true });
      rmSync(join(root, "sample", EPISODES, "earlier"), { recursive: true });
      const run = toolsWith(() => new FakeEmbedder());
      expect((await run("pva_index_media_meaning", asking)).details).toMatchObject({ items: 3, inUnit: 1 });
      const { hits } = (await run("pva_find_by_meaning", { ...asking, description: "red" })).details;
      expect(hits.map(({ media }: any) => [media.title, media.inUnit]).sort()).toEqual([["The leaf", false], ["The rose", false], ["The sky", true]]);
    });

    it("admits for an episode what its series admits, not what its channel does", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", asking);
      writeFileSync(join(root, "sample", "settings.yaml"), "archiveMedia:\n  licences: [CC0, CC-BY]\n");
      writeFileSync(join(root, "sample", "series", "one", "settings.yaml"), "archiveMedia:\n  licences: [CC0]\n");
      const leaf = async (unit: object) => (await run("pva_find_by_meaning", { ...unit, description: "verde", limit: 1 })).details.hits[0].media;
      expect(await leaf({ ...asking, episode: "earlier" })).toMatchObject({ title: "The leaf", licence: "CC-BY-4.0", allowed: false, inUnit: true });
      expect(await leaf({ channel: "sample" })).toMatchObject({ title: "The leaf", allowed: true });
      expect(titles(await run("pva_find_by_meaning", { ...asking, episode: "earlier", description: "verde", onlyAllowed: true }))).toEqual(["The sky"]);
    });

    it("holds it to its series' licences over the channel's", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", asking);
      writeFileSync(join(root, "sample", "settings.yaml"), "archiveMedia:\n  licences: [CC0]\n");
      writeFileSync(join(root, "sample", "series", "one", "settings.yaml"), "archiveMedia:\n  licences: [CC-BY-NC]\n");
      expect(titles(await run("pva_find_by_meaning", { ...asking, description: "red", onlyAllowed: true }))).toEqual(["The rose"]);
      expect(titles(await run("pva_find_by_meaning", { channel: "sample", description: "red", onlyAllowed: true }))).toEqual(["The sky"]);
    });

    it("answers likeness and difference too, finds no footage, and refuses an episode that is not there or half named", async () => {
      const run = toolsWith(() => new FakeEmbedder());
      await run("pva_index_media_meaning", asking);
      const ids = (await run("pva_find_by_meaning", { ...asking, description: "red" })).details.hits.map((hit: any) => hit.media.id);
      expect((await run("pva_find_similar_media", { ...asking, id: ids[0] })).details.hits).toHaveLength(2);
      expect((await run("pva_pick_different_media", { ...asking, ids, keep: 2 })).details.picks).toHaveLength(2);
      expect((await run("pva_find_by_meaning", { ...asking, description: "red", scope: "footage" })).details.hits).toEqual([]);
      expect((await run("pva_find_by_meaning", { ...asking, episode: "nobody", description: "red" })).details.message).toBe("there is no unit sample/one/nobody");
      expect((await run("pva_find_by_meaning", { channel: "sample", series: "one", description: "red" })).isError).toBe(true);
    });
  });

  it("does not hold the thread that asks while it reads what a channel holds", async () => {
    const unit = join(root, "large", "series", "one", "episodes", "today");
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    for (const folder of ["assets/images", "artifacts/provenance"]) mkdirSync(join(unit, folder), { recursive: true });
    const record = JSON.parse(readFileSync(film("assets", "images", "leaf.source.json"), "utf-8"));
    const evidence = JSON.stringify({ id: "all" });
    writeFileSync(join(unit, "artifacts/provenance", `${sha(evidence)}.json`), evidence);
    for (let k = 0; k < 1200; k++) {
      writeFileSync(join(unit, "assets/images", `p${k}.png`), `picture ${k}`);
      writeFileSync(join(unit, "assets/images", `p${k}.source.json`), JSON.stringify({
        ...record, file: { ...record.file, path: `assets/images/p${k}.png`, hash: `sha256:${sha(`picture ${k}`)}`, bytes: `picture ${k}`.length },
        evidence: { path: `artifacts/provenance/${sha(evidence)}.json`, hash: `sha256:${sha(evidence)}` },
      }));
    }
    let n = 0;
    const embedder: Embedder = { model: "many@1", dimension: 256, pictures: async (files) => files.map(() => Float32Array.from({ length: 256 }, (_, k) => Math.sin(++n * (k + 1)))), text: async () => [new Float32Array(256).fill(1)] };
    const run = toolsWith(() => embedder);
    const asking = { channel: "large", series: "one", episode: "today" };
    expect((await run("pva_index_media_meaning", asking)).details.items).toBe(1200);
    const { hits } = (await run("pva_find_by_meaning", { ...asking, description: "leaf", limit: 50 })).details;
    for (const [name, params] of [["pva_find_by_meaning", { description: "leaf" }], ["pva_find_similar_media", { id: hits[0].media.id, limit: 50 }]] as const) {
      // The share of its time in which nobody else had the thread, at the best of three: a loaded machine adds to any one.
      let share = 1;
      for (let k = 0; k < 3; k++) {
        let last = performance.now(), longest = 0, going = true;
        const others = (): void => { longest = Math.max(longest, performance.now() - last); last = performance.now(); if (going) setImmediate(others); };
        setImmediate(others);
        const start = performance.now();
        const { execute } = run.registered.get(name)!;
        expect((await execute("call", { ...asking, ...params })).isError).toBeUndefined();
        going = false;
        share = Math.min(share, longest / (performance.now() - start));
      }
      expect(share, name).toBeLessThan(0.5);
    }
  }, 60_000);

  it("tells a model that cannot run from one that is not installed, and advises an install only where it helps", async () => {
    await toolsWith(() => new FakeEmbedder())("pva_index_media_meaning", { channel: "tide" });
    const failing = async (code: "runtime-missing" | "runtime-failed") => {
      const embedder = new FakeEmbedder();
      embedder.text = async () => { throw new MediaIndexError("it did not load", code); };
      return (await toolsWith(() => embedder)("pva_find_by_meaning", { channel: "tide", description: "red" })).details;
    };
    expect(await failing("runtime-missing")).toMatchObject({ code: "runtime-missing", message: expect.stringContaining("sergio meaning install") });
    const failed = await failing("runtime-failed");
    expect(failed).toMatchObject({ code: "runtime-failed", message: expect.stringContaining("start Sergio") });
    expect(failed.message).not.toContain("install");
  });

  it("says, from a shot of a film, which media are the shot's", async () => {
    const run = toolsWith(() => new FakeEmbedder());
    const shot = { channel: "tide", series: "010-shore", episode: "010-sky" };
    await run("pva_index_media_meaning", shot);
    const found = await run("pva_find_by_meaning", { ...shot, description: "blue", kind: "image" });
    expect(found.details.unit).toBe("tide/010-shore/010-sky");
    expect(found.details.hits.filter((hit: any) => hit.media.inUnit).map((hit: any) => hit.media.title)).toEqual(["The sky"]);
    expect((await run("pva_find_by_meaning", { channel: "tide", description: "blue" })).details).toMatchObject({ unit: "tide/_/_", project: "tide" });
  });
});
