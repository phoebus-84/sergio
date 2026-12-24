/**
 * What a run says of the assets it was asked for (ADR-0105): the agent's
 * calls leave the line a person's do, the text a tool is given is kept as its
 * asset's prompt when the run starts, and the one table of which tool makes
 * which asset holds to what the engine registers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { isNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { GENERATING_TOOLS, MAKING_TOOLS, assetsAsked, runName, sameAsset } from "../mcp/made-assets.mjs";
import { OPERATOR_TOOLS } from "../mcp/operator-tools.js";
import { journalingRuns, keepingPrompts } from "../src/generations.js";
import { stepPerCall, runBy, withRunContext } from "../src/run-context.js";
import { putInUnit } from "../src/unit-writes.js";

let library: string;
const EPISODE = { channel: "kitchen", series: "basics", episode: "one" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
type Ref = typeof EPISODE;
const dirOf = (ref: Ref) => episodePath(library, ref.channel, ref.series, ref.episode);
const journal = (ref: Ref): JournalEvent[] => {
  const file = join(dirOf(ref), JOURNAL_RELATIVE_PATH);
  return existsSync(file) ? parseJournal(readFileSync(file, "utf-8")) as JournalEvent[] : [];
};
const lines = (ref: Ref, type: string) => journal(ref).filter((line) => line.type === type);

beforeEach(() => {
  library = mkdtempSync(join(tmpdir(), "generations-"));
  mkdirSync(dirOf(EPISODE), { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide" });
  createScene(library, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
});
afterEach(() => { rmSync(library, { recursive: true, force: true }); vi.restoreAllMocks(); });

type Execute = (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
/** A tool as the extension registers it, with everything that is put round one here. */
function registered(name: string, execute: Execute): Execute {
  let found: { execute: Execute } | null = null;
  const api = { registerTool: (tool: never) => { found = tool; } };
  const wrapped = keepingPrompts(stepPerCall(journalingRuns(api, () => library)), () => library);
  (wrapped as unknown as { registerTool(tool: unknown): void }).registerTool({ name, execute });
  return found!.execute;
}
const answer = { content: [{ type: "text", text: "done" }], details: {} };
const draws = (ref: Ref): Execute => async (_id, params) => {
  await putInUnit(library, dirOf(ref), [{ path: join(dirOf(ref), `assets/images/${String(params.sceneId)}.jpg`), content: `drawn: ${String(params.prompt)}` }], { by: runBy() });
  return answer;
};

describe("the table of which tool makes which asset", () => {
  it("names every making tool a person may run, and none other", () => {
    const making = Object.entries(OPERATOR_TOOLS).filter(([, { kind, readOnly }]) => !readOnly && kind !== "research").map(([name]) => name);
    expect([...MAKING_TOOLS].sort()).toEqual(making.sort());
  });

  it.each([
    ["pva_generate_image", { sceneId: "s1", prompt: "a" }, [["assets/images/s1", "a"]]],
    ["pva_generate_images", { images: [{ sceneId: "s1", prompt: "a" }, { sceneId: "s2", prompt: "b" }] }, [["assets/images/s1", "a"], ["assets/images/s2", "b"]]],
    ["pva_generate_wan_video", { name: "dawn", prompt: "a" }, [["assets/video/wan/dawn", "a"]]],
    ["pva_synthesize_speech", { sceneId: "s1", text: "a" }, [["artifacts/narration/s1", "a"]]],
    ["pva_synthesize_speech", { lines: [{ sceneId: "s1", text: "a" }, { sceneId: "s2", text: "b" }] }, [["artifacts/narration/s1", "a"], ["artifacts/narration/s2", "b"]]],
    ["pva_synthesize_sound", { soundId: "surf", kind: "wind" }, [["assets/sounds/surf", undefined]]],
    ["pva_comfyui_run", { workflow: "w", name: "a", inputs: { prompt: "x" } }, [[null, "x"]]],
    ["pva_comfyui_run", { workflow: "w", name: "a", folder: "assets/images/", inputs: { text: "x" } }, [["assets/images/a", "x"]]],
    ["pva_generate_image", { sceneId: "../../out", prompt: "a" }, []],
    ["pva_generate_image", {}, []],
    ["pva_render_cut", { quality: "draft" }, []],
  ])("%s %j", (tool, params, asked) => {
    expect(assetsAsked(tool, params).map(({ asset, text }) => [asset, text])).toEqual(asked);
  });

  it("knows a piece of music by its render, and its code by its file", () => {
    expect(assetsAsked("pva_music_render", { path: "music/theme.strudel" })).toMatchObject([{ asset: "assets/sounds/theme", code: "music/theme.strudel" }]);
    expect(assetsAsked("pva_music_render", { path: "music/theme.strudel", output: "music/a.wav" })).toMatchObject([{ asset: "music/a" }]);
  });

  it("tells whether two calls are for one asset, whatever their tools, and says when it cannot", () => {
    const image = (sceneId: string) => ({ tool: "pva_generate_image", params: { sceneId, prompt: "a" } });
    const batch = (...ids: string[]) => ({ tool: "pva_generate_images", params: { images: ids.map((sceneId) => ({ sceneId, prompt: "a" })) } });
    const flow = (name: string, folder?: string) => ({ tool: "pva_comfyui_run", params: { workflow: "w", name, ...(folder ? { folder } : {}) } });
    expect(sameAsset(image("s1"), image("s2"))).toBe(false);
    expect(sameAsset(image("s1"), image("S1"))).toBe(true);
    expect(sameAsset(image("s2"), batch("s1", "s2"))).toBe(true);
    expect(sameAsset(flow("a"), flow("a", "assets/images"))).toBe(true);
    // Its folder not told, a workflow's may be any of its name.
    expect(sameAsset(flow("s1"), image("s1"))).toBe(true);
    expect(sameAsset(flow("s1", "assets/audio"), image("s1"))).toBe(false);
    expect(sameAsset({ tool: "pva_generate_wan_video", params: { name: "s1", prompt: "a" } }, image("s1"))).toBe(false);
    expect(sameAsset({ tool: "pva_render_cut", params: {} }, image("s1"))).toBeNull();
    for (const tool of GENERATING_TOOLS) expect(sameAsset({ tool, params: {} }, { tool, params: {} }), tool).toBeNull();
  });
});

describe("the agent's call of a making tool", () => {
  it.each([["an episode", EPISODE], ["a film's shot", SHOT]])("leaves in %s the line a person's leaves: its tool, what was sent, its files, its assets", async (_what, ref) => {
    await registered("pva_generate_image", draws(ref))("1", { ...ref, sceneId: "s1", prompt: "a lamp" });
    const all = journal(ref);
    expect(all.every(isJournalEvent)).toBe(true);
    expect(all.map((line) => [line.type, line.actor, line.data.path ?? null])).toEqual([
      ["tool-run-started", "pi", null], ["file-changed", "pi", "prompts/assets/images/s1.txt"], ["file-changed", "pi", "assets/images/s1.jpg"], ["tool-run", "pi", null],
    ]);
    expect(all[0]!.data).toEqual({ tool: "pva_generate_image", origin: "agent", params: { sceneId: "s1", prompt: "a lamp" }, assets: [{ asset: "assets/images/s1", kind: "image" }] });
    expect(new Set(all.map((line) => line.correlationId)).size).toBe(1);
    expect(all[3]!.data).toEqual({
      tool: "pva_generate_image", origin: "agent", outcome: "completed", correlationId: all[0]!.correlationId, params: { sceneId: "s1", prompt: "a lamp" }, files: 1, startedAt: expect.any(String),
      assets: [{ asset: "assets/images/s1", kind: "image", prompt: { path: "prompts/assets/images/s1.txt", revision: revisionOf("a lamp"), written: true } }],
    });
  });

  it("that fails, thrown or answered, says why, with no place of the machine, and its prompt has its version", async () => {
    const thrown = registered("pva_generate_image", async () => { throw new Error(`no ${library}/x.png`); });
    await expect(thrown("1", { ...EPISODE, sceneId: "s1", prompt: "a lamp" })).rejects.toThrow(/x\.png/);
    const answered = registered("pva_generate_image", async () => ({ content: [{ type: "text", text: "the provider refused" }], isError: true }));
    await answered("1", { ...EPISODE, sceneId: "s1", prompt: "a lamp in the fog" });
    const [one, two] = lines(EPISODE, "tool-run");
    expect(one!.data).toMatchObject({ outcome: "failed", files: 0, assets: [{ prompt: { written: true } }] });
    expect(String(one!.data.error)).not.toContain(library);
    expect(one!.data).not.toHaveProperty("partial");
    expect(two!.data).toMatchObject({ outcome: "failed", error: "the provider refused" });
    expect(readFileSync(join(dirOf(EPISODE), "prompts/assets/images/s1.txt"), "utf-8")).toBe("a lamp in the fog");
  });

  it("that is stopped says so, and when it was asked", async () => {
    const controller = new AbortController();
    const waits = registered("pva_generate_image", (_id, _params, signal) => new Promise((_resolve, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason)); setTimeout(() => controller.abort(), 5); }));
    await expect(waits("1", { ...EPISODE, sceneId: "s1", prompt: "a" }, controller.signal)).rejects.toThrow();
    expect(lines(EPISODE, "tool-run")[0]!.data).toMatchObject({ outcome: "cancelled", cancelRequestedAt: expect.any(String) });
  });

  it("holds its run's name while it works, and no longer", async () => {
    let id = "";
    await registered("pva_generate_image", async () => {
      id = runBy().correlationId;
      expect(await isNameHeld(library, runName(id))).toBe(true);
      return answer;
    })("1", { ...EPISODE, sceneId: "s1", prompt: "a" });
    expect(id).toMatch(/^run_/);
    expect(await isNameHeld(library, runName(id))).toBe(false);
  });

  it("leaves none when a person's run is in progress (the gateway writes it), when the tool makes nothing, or for a unit that is not there", async () => {
    const run = registered("pva_generate_image", draws(EPISODE));
    const assets: unknown[] = [];
    await withRunContext({ origin: "human", actor: "human", correlationId: "run_1", asset: (asset) => { assets.push(asset); } }, () => run("1", { ...EPISODE, sceneId: "s1", prompt: "a" }));
    expect(lines(EPISODE, "tool-run")).toEqual([]);
    expect(assets).toHaveLength(1);
    // The prompt is the person's change, in the run's step.
    expect(lines(EPISODE, "file-changed").map((line) => [line.actor, line.data.origin, line.correlationId])).toEqual([["human", "human", "run_1"], ["human", "human", "run_1"]]);
    const before = journal(EPISODE).length;
    await registered("pva_voices", async () => answer)("1", { ...EPISODE });
    await registered("pva_generate_image", async () => answer)("1", { ...EPISODE, episode: "none", sceneId: "s1", prompt: "a" });
    await registered("pva_generate_image", async () => answer)("1", { channel: "kitchen", source: "pantry", sceneId: "s1", prompt: "a" });
    expect(journal(EPISODE)).toHaveLength(before);
    expect(existsSync(join(library, "kitchen/series/basics/episodes/none"))).toBe(false);
  });
});

describe("the text a generating tool is given", () => {
  const prompt = "prompts/assets/images/s1.txt";
  const at = () => join(dirOf(EPISODE), prompt);

  it("is there before the tool works, makes a version when it changed, and none when it did not", async () => {
    const seen: string[] = [];
    const run = registered("pva_generate_image", async () => { seen.push(readFileSync(at(), "utf-8")); return answer; });
    for (const text of ["one", "one", "two"]) await run("1", { ...EPISODE, sceneId: "s1", prompt: text });
    expect(seen).toEqual(["one", "one", "two"]);
    expect(lines(EPISODE, "file-changed").map((line) => [line.data.path, line.data.revision])).toEqual([[prompt, revisionOf("one")], [prompt, revisionOf("two")]]);
    expect(lines(EPISODE, "tool-run").map((line) => (line.data.assets as { prompt: { written: boolean } }[])[0]!.prompt.written)).toEqual([true, false, true]);
  });

  it("that cannot be kept stops no run, and its line names no prompt", async () => {
    const out = mkdtempSync(join(tmpdir(), "elsewhere-"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    symlinkSync(out, join(dirOf(EPISODE), "prompts"));
    await registered("pva_generate_image", draws(EPISODE))("1", { ...EPISODE, sceneId: "s1", prompt: "a" });
    expect(lines(EPISODE, "tool-run")[0]!.data).toMatchObject({ outcome: "completed", assets: [{ asset: "assets/images/s1", kind: "image" }] });
    expect((lines(EPISODE, "tool-run")[0]!.data.assets as object[])[0]).not.toHaveProperty("prompt");
    expect(existsSync(join(out, "assets"))).toBe(false);
    rmSync(out, { recursive: true });
  });

  it("of a piece of music is its code, whose version it says and does not write", async () => {
    mkdirSync(join(dirOf(EPISODE), "music"), { recursive: true });
    writeFileSync(join(dirOf(EPISODE), "music/theme.strudel"), "sound('bd')");
    await registered("pva_music_render", async () => answer)("1", { ...EPISODE, path: "music/theme.strudel" });
    expect(lines(EPISODE, "tool-run")[0]!.data.assets).toEqual([{ asset: "assets/sounds/theme", kind: "music", prompt: { path: "music/theme.strudel", revision: revisionOf("sound('bd')"), written: false } }]);
    expect(lines(EPISODE, "file-changed")).toEqual([]);
  });
});

describe("a call its tool refuses", () => {
  it("in a unit that is a link out of the library leaves nothing there, nor in the library", async () => {
    const out = mkdtempSync(join(tmpdir(), "elsewhere-"));
    symlinkSync(out, join(library, "kitchen/series/basics/episodes/linked"));
    const before = readdirSync(library, { recursive: true }).sort();
    const refuses = registered("pva_generate_image", async () => { throw new Error("outside the library"); });
    await expect(refuses("1", { ...EPISODE, episode: "linked", sceneId: "s1", prompt: "a" })).rejects.toThrow(/outside/);
    expect(readdirSync(out)).toEqual([]);
    expect(readdirSync(library, { recursive: true }).sort()).toEqual(before);
    rmSync(out, { recursive: true });
  });

  it.each(["a/b", "a b", "a.b", "-a", "x".repeat(65)])("for a name no tool takes (%s) leaves no prompt", async (sceneId) => {
    const refuses = registered("pva_generate_image", async () => { throw new Error("sceneId must contain only letters"); });
    await expect(refuses("1", { ...EPISODE, sceneId, prompt: "a" })).rejects.toThrow();
    expect(existsSync(join(dirOf(EPISODE), "prompts"))).toBe(false);
  });
});

describe("a run that asks for a cost to be approved", () => {
  it("made nothing, and its line says that it did not go on, and why", async () => {
    const asks = registered("pva_synthesize_speech", async () => ({ content: [{ type: "text", text: "{}" }], details: { started: false, approval: "needed", next: "Nothing was reserved or started: tell the operator" } }));
    await asks("1", { ...EPISODE, sceneId: "s1", text: "hello" });
    expect(lines(EPISODE, "tool-run")[0]!.data).toMatchObject({ outcome: "failed", waitsFor: "cost-approval", error: "Nothing was reserved or started: tell the operator" });
  });
});

describe("the name a run holds", () => {
  it("is let go only once its line is written: it never reads as gone in between", async () => {
    const seen: [boolean, boolean][] = [];
    let id = "";
    const run = registered("pva_generate_image", async () => { id = runBy().correlationId; return answer; })("1", { ...EPISODE, sceneId: "s1", prompt: "a" });
    let over = false;
    void run.then(() => { over = true; });
    while (!over) {
      if (id) {
        const held = await isNameHeld(library, runName(id));
        seen.push([held, lines(EPISODE, "tool-run").length > 0]);
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(seen.filter(([held, written]) => !held && !written)).toEqual([]);
    expect(await isNameHeld(library, runName(id))).toBe(false);
  });
});

describe("a text of the parameters too long for a line", () => {
  const long = "slowly, and as if to a child. ".repeat(700);
  const read = (path: string) => readFileSync(join(dirOf(EPISODE), path), "utf-8");
  const leftOf = (type: string) => (lines(EPISODE, type).at(-1)!.data.left ?? []) as { at: string; path?: string }[];

  it("is kept beside the asset's prompt, and both lines of the run point at it, whatever becomes of the run", async () => {
    const fails = registered("pva_synthesize_speech", async () => { throw new Error("no voice"); });
    await expect(fails("1", { ...EPISODE, sceneId: "s1", text: "hello", instruct: long })).rejects.toThrow();
    const path = "prompts/artifacts/narration/s1.instruct.txt";
    for (const type of ["tool-run-started", "tool-run"]) expect(leftOf(type)).toMatchObject([{ at: "$.instruct", bytes: long.length, path }]);
    expect(read(path)).toBe(long);
    // The same again makes no version, and another is one.
    await expect(fails("1", { ...EPISODE, sceneId: "s1", text: "hello", instruct: long })).rejects.toThrow();
    expect(lines(EPISODE, "file-changed").filter((line) => line.data.path === path)).toHaveLength(1);
  });

  it("is the prompt's own file when it is the prompt, written once, as the run's", async () => {
    await registered("pva_generate_image", draws(EPISODE))("1", { ...EPISODE, sceneId: "s1", prompt: long });
    expect(leftOf("tool-run-started")).toMatchObject([{ at: "$.prompt", path: "prompts/assets/images/s1.txt" }]);
    expect(lines(EPISODE, "tool-run")[0]!.data.assets).toMatchObject([{ prompt: { written: true, revision: revisionOf(long) } }]);
  });

  it("of one picture of several is that picture's; what the call says for all is the first's; and a workflow's with no folder is the run's", async () => {
    const run = registered("pva_generate_images", async () => answer);
    await run("1", { ...EPISODE, images: [{ sceneId: "s1", prompt: "a" }, { sceneId: "s2", prompt: long, model: long }], extra: long });
    expect(leftOf("tool-run").map(({ at, path }) => [at, path])).toEqual([
      ["$.extra", "prompts/assets/images/s1.extra.txt"], ["$.images[1].model", "prompts/assets/images/s2.model.txt"], ["$.images[1].prompt", "prompts/assets/images/s2.txt"],
    ]);
    await registered("pva_comfyui_run", async () => answer)("1", { ...EPISODE, workflow: "w", name: "a", inputs: { "a/../b": long } });
    const [one] = leftOf("tool-run");
    expect(one!.path).toMatch(/^prompts\/runs\/run_[0-9A-Z]{26}\.inputs\.a-\.\.-b\.txt$/);
    expect(read(one!.path!)).toBe(long);
  });

  it.each([
    ["the folder of the prompts", "prompts"], ["the folder of the runs' texts", "prompts/runs"], ["the asset's folder", "prompts/artifacts"], ["the file itself", "prompts/artifacts/narration/s1.instruct.txt"],
  ])("is written only inside the unit (ADR-0104): not where %s is a link out of it, which stops no run, and its line names no file", async (_what, linked) => {
    // Out of the library, or in it and of another unit: neither is the unit's.
    const out = mkdtempSync(join(linked === "prompts" ? dirOf(SHOT) : tmpdir(), "elsewhere-"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mkdirSync(join(dirOf(EPISODE), linked, ".."), { recursive: true });
    const whole = linked.endsWith(".txt");
    if (whole) writeFileSync(join(out, "theirs.txt"), "theirs");
    symlinkSync(whole ? join(out, "theirs.txt") : out, join(dirOf(EPISODE), linked));
    const ofARun = linked === "prompts/runs";
    await registered(ofARun ? "pva_edit_audio" : "pva_synthesize_speech", async () => answer)("1", ofARun ? { ...EPISODE, instruct: long } : { ...EPISODE, sceneId: "s1", text: "hello", instruct: long });
    expect(lines(EPISODE, "tool-run")[0]!.data).toMatchObject({ outcome: "completed", left: [{ at: "$.instruct", bytes: long.length }] });
    expect(leftOf("tool-run")[0]).not.toHaveProperty("path");
    expect(readdirSync(out, { recursive: true })).toEqual(whole ? ["theirs.txt"] : []);
    if (whole) expect(readFileSync(join(out, "theirs.txt"), "utf-8")).toBe("theirs");
    rmSync(out, { recursive: true });
  });

  it("parameters whose bulk is no text are kept whole, as one file", async () => {
    const params = { recipe: { cuts: Array.from({ length: 30_000 }, (_, i) => i) } };
    await registered("pva_edit_audio", async () => answer)("1", { ...EPISODE, ...params });
    const [one] = leftOf("tool-run");
    expect(one).toMatchObject({ at: "$", path: expect.stringMatching(/^prompts\/runs\/step_[0-9a-f-]+\.params\.json$/) });
    expect(JSON.parse(read(one!.path!))).toEqual(params);
  });
});
