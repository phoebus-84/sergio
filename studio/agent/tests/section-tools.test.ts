import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { CACHE_MARK_PATH, isCacheMarked, markCache } from "@studio/contracts/src/cache-mark.mjs";
import { moveFolder, putCopy, putFile, putMade } from "@studio/contracts/src/guarded-write.mjs";
import { validateEpisodeSections } from "@studio/contracts/src/episode-sections.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { decideSpec, specEpisode } from "@studio/episode/testing";
import { recordDenials } from "../cli/code-denials.mjs";
import { blockedEdit } from "../src/producer-guard.js";
import { inTurn } from "../src/in-turn.js";
import { withRunContext } from "../src/run-context.js";
import { registerSectionTools } from "../src/section-tools.js";
import { putInUnit } from "../src/unit-writes.js";

/**
 * pva_episode_sections and pva_render_sections (ADR-0117). What a section's
 * file is and when it is stale is @studio/episode's to test, and the drawing
 * the composer's: here is who asks, in which turn, and what is answered.
 */

const asked: any[] = [];
let answer: any;
vi.mock("@studio/episode", async (importOriginal) => ({
  ...await importOriginal<object>(),
  renderSections: async (dir: string, options: any) => {
    asked.push({ dir, options });
    options.onProgress?.(0.5, "poem");
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
const dir = () => join(root, "sample", "series", "poetry", "episodes", "morning");
beforeAll(async () => { await import("../src/rented-render.js"); }, 60_000);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-sections-"));
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  specEpisode(dir(), REF);
  asked.length = 0;
  answer = { rendered: [{ id: "poem", path: "output/sections/poem.mp4", bytes: 2_097_152, frames: 324, seconds: 12 }], kept: [], failed: [], warnings: [] };
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const tools = new Map<string, { parameters: any; execute: (...args: any[]) => Promise<any> }>();
registerSectionTools({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never);
const run = (name: string, params: object = {}, signal?: AbortSignal, onUpdate?: (update: any) => void) => tools.get(name)!.execute("call", { ...REF, ...params }, signal, onUpdate);

it("pva_episode_sections says where each stands, as the gateway does, and writes nothing", async () => {
  const { content, details } = await run("pva_episode_sections");
  expect(validateEpisodeSections("EpisodeSections", details)).toEqual([]);
  expect(details.sections).toMatchObject([{ id: "poem", title: "Morning", state: "missing", from: 0, duration: 324 }]);
  expect(content[0].text).toBe("1 of the 1 sections of sample/poetry/morning is not current\n- poem (Morning): missing, 10.80 s from 0.00 s. it was not rendered yet");
  await expect(run("pva_episode_sections", { episode: "evening" })).rejects.toThrow("there is no episode sample/poetry/evening in the library");
});

describe("pva_render_sections", () => {
  it("renders those named, for who asked, and says how far it is", async () => {
    const updates: any[] = [];
    const context = { origin: "human", actor: "human", correlationId: "run_1" } as const;
    const { content, details } = await withRunContext(context, () => run("pva_render_sections", { sections: ["poem"], force: true }, undefined, (update) => updates.push(update)));
    expect(asked).toMatchObject([{ dir: dir(), options: { episodeRef: REF, sections: ["poem"], force: true, by: { origin: "human", correlationId: "run_1" } } }]);
    expect(content[0].text).toBe("✅ poem: output/sections/poem.mp4, 324 frames, 2.0 MB, in 12.0 s");
    expect(updates[0].details).toEqual({ progress: 0.5, section: "poem" });
    expect(validateEpisodeSections("EpisodeSections", details.sections)).toEqual([]);
    await run("pva_render_sections");
    expect(asked[1].options).toMatchObject({ by: { origin: "agent" } });
    expect(asked[1].options).not.toHaveProperty("sections");
  });

  it("fails when one failed, and says which were made", async () => {
    answer = { ...answer, failed: [{ id: "end", message: "the browser is gone" }] };
    await expect(run("pva_render_sections")).rejects.toThrow("✅ poem: output/sections/poem.mp4, 324 frames, 2.0 MB, in 12.0 s\n❌ end: the browser is gone. What was there before stays");
  });

  it("takes no machine, and draws here whatever the library prefers for a render: nothing of it can be paid", async () => {
    expect(Object.keys(tools.get("pva_render_sections")!.parameters.properties).sort()).toEqual(["channel", "episode", "force", "sections", "series"]);
    writeFileSync(join(root, "sample", "settings.yaml"), "executors:\n  render: runpod-a40\n");
    const { content } = await run("pva_render_sections");
    expect(content[0].text).toContain("Drawn on this machine: the channel's executors.render names runpod-a40, which renders whole episodes only");
    expect(asked[0].options).not.toHaveProperty("render");
  });

  it("waits for its turn with the episode's render", async () => {
    let end = () => {};
    const whole = inTurn(join(dir(), "output", "current.json"), "the render of the episode", () => new Promise<void>((done) => { end = done; }));
    const stop = new AbortController();
    const waiting = run("pva_render_sections", {}, stop.signal);
    const refused = expect(waiting).rejects.toThrow(/was cancelled while it waited for the render of the episode/);
    // It has asked for its turn once it is in the line, and not before.
    const { fileLockAsked } = await import("@studio/contracts/src/file-locks.mjs");
    expect(fileLockAsked(`turn:${join(dir(), "output", "current.json")}`)).toBe(true);
    await vi.waitFor(() => new Promise<void>((later) => { setImmediate(later); }));
    stop.abort();
    await refused;
    expect(asked).toEqual([]);
    end();
    await whole;
    await run("pva_render_sections");
    expect(asked).toHaveLength(1);
  });

  it("is refused for a spec a person sent back, with what frees it", async () => {
    mkdirSync(join(dir(), ".video-studio"), { recursive: true });
    writeFileSync(join(dir(), ".video-studio", "control.yaml"), "pipeline: series-production\n");
    decideSpec(dir(), REF, "rejected", "Shorter.");
    const result = await run("pva_render_sections");
    expect(result.isError).toBe(true);
    expect(result.details).toMatchObject({ code: "spec-sent-back", note: "Shorter.", tools: expect.arrayContaining(["pva_render_sections"]) });
    expect(validateProductionAnswer("SpecHold", result.details)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("is not for a film", async () => {
    mkdirSync(join(root, "tide"), { recursive: true });
    writeFileSync(join(root, "tide", "film.yaml"), "title: Tide\n");
    for (const name of tools.keys()) await expect(run(name, { channel: "tide", series: "_", episode: "_" })).rejects.toThrow(/tide is a film/);
  });
});

it("no tool puts, or takes away, a file in what is kept of an episode's renders, nor among the records", async () => {
  for (const folder of [...["segments", "video", "audio", "loudness", "stills"].flatMap((kind) => [`.cache/remotion/${kind}`, `.cache/remotion-sections/${kind}`]), ".cut/sections"]) {
    const [entry, fresh] = [`${folder}/${"a".repeat(64)}.mp4`, `${folder}/${"b".repeat(64)}.mp4`];
    mkdirSync(join(dir(), folder), { recursive: true });
    writeFileSync(join(dir(), entry), "drawn");
    for (const path of [entry, fresh]) await expect(putInUnit(root, dir(), [{ path: join(dir(), path), content: "x" }], { by: { origin: "agent" }, rescue: false }), path).rejects.toThrow(/only the engine|engine/);
    await expect(putInUnit(root, dir(), [{ path: join(dir(), "mine.txt"), content: "x" }], { by: { origin: "agent" }, remove: [entry], rescue: false })).rejects.toThrow(/engine/);
    expect(readdirSync(join(dir(), folder))).toEqual([`${"a".repeat(64)}.mp4`]);
    expect(readFileSync(join(dir(), entry), "utf-8")).toBe("drawn");
  }
});

it("no tool brings, writes over or takes away the mark that says what is kept is the engine's, nor another lock", async () => {
  const [mark, bare] = [join(dir(), CACHE_MARK_PATH), join(root, "sample", "series", "poetry", "episodes", "evening")];
  await markCache(root, dir());
  mkdirSync(join(bare, "bag"), { recursive: true });
  writeFileSync(join(bare, "bag", "render-cache.json"), readFileSync(mark));
  writeFileSync(join(bare, "mine.json"), readFileSync(mark));
  const agent = <T,>(work: () => T) => askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, work));
  for (const [unit, path] of [[dir(), mark], [bare, join(bare, CACHE_MARK_PATH)]] as const) {
    const before = readFileSync(mark, "utf-8");
    await expect(putInUnit(root, unit, [{ path, content: "{}" }], { by: { origin: "agent" }, rescue: false }), path).rejects.toThrow(/engine/);
    await expect(agent(() => putFile(path, "{}")), path).rejects.toMatchObject({ code: "ENGINE_RECORD", details: { record: "locks" } });
    await expect(agent(() => putCopy(join(bare, "mine.json"), path)), path).rejects.toMatchObject({ code: "ENGINE_RECORD" });
    expect(readFileSync(mark, "utf-8")).toBe(before);
  }
  await expect(agent(() => moveFolder(join(bare, "bag"), join(bare, ".locks"), ["render-cache.json"]))).rejects.toMatchObject({ code: "ENGINE_RECORD" });
  await expect(putInUnit(root, dir(), [{ path: join(dir(), "mine.txt"), content: "x" }], { by: { origin: "agent" }, remove: [CACHE_MARK_PATH], rescue: false })).rejects.toThrow(/engine/);
  expect([await isCacheMarked(dir()), await isCacheMarked(bare)]).toEqual([true, false]);
});

it("no tool puts a file where a render keeps its folders", async () => {
  for (const place of [".cache", ".cache/remotion", ".cache/remotion-sections"]) {
    await expect(putInUnit(root, dir(), [{ path: join(dir(), place), content: "x" }], { by: { origin: "agent" }, rescue: false }), place).rejects.toThrow(/engine/);
    await expect(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => putFile(join(dir(), place), "x"))), place).rejects.toMatchObject({ code: "ENGINE_RECORD", details: { record: "render-cache" } });
  }
  // Nor by a file or a folder made beside, or moved, that brings one.
  const agent = <T,>(work: () => T) => askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, work));
  const refused = { code: "ENGINE_RECORD", details: { record: "render-cache" } };
  for (const name of ["remotion", "remotion-sections"]) {
    mkdirSync(join(dir(), "bag"), { recursive: true });
    writeFileSync(join(dir(), "bag", name), "x");
    writeFileSync(join(dir(), "made.txt"), "x");
    await expect(agent(() => moveFolder(join(dir(), "bag"), join(dir(), ".cache"), [name])), name).rejects.toMatchObject(refused);
    await expect(agent(() => putMade(join(dir(), "bag"), join(dir(), ".cache"))), name).rejects.toMatchObject(refused);
    await expect(agent(() => putMade(join(dir(), "made.txt"), join(dir(), ".cache", name), { fresh: true })), name).rejects.toMatchObject(refused);
    expect(existsSync(join(dir(), ".cache"))).toBe(false);
    rmSync(join(dir(), "bag"), { recursive: true });
  }
  await agent(() => putFile(join(dir(), ".cache", "remotion", "notes.txt"), "x"));
  expect(readFileSync(join(dir(), ".cache", "remotion", "notes.txt"), "utf-8")).toBe("x");
});

it("what a section's file was made from is off the producer's own edit tools", () => {
  const library = "/work/library";
  expect(recordDenials(library)).toContain("Edit(//work/library/**/.cut/sections/**)");
  for (const name of ["poem~0123456789abcdef.json", "poem~attempt.json"]) {
    expect(blockedEdit({ toolName: "write", path: join(dir(), ".cut", "sections", name), cwd: root, library: root })).toMatch(/only the engine writes there\. pva_render_sections/);
  }
  for (const cache of ["remotion", "remotion-sections"]) {
    expect(recordDenials(library)).toContain(`Edit(//work/library/**/.cache/${cache}/**)`);
    expect(blockedEdit({ toolName: "write", path: join(dir(), ".cache", cache, "video", "a.mp4"), cwd: root, library: root })).toMatch(/only the engine writes there/);
  }
  expect(recordDenials(library)).toContain("Edit(//work/library/**/.locks/**)");
  // A name a disk may take for one of theirs is one, as at the engine's own doors.
  for (const names of [[".locks", "render-cache.json"], [".locks", "deeper", "a.lock"], [".Locks", "render-cache.json"], [".locks.", "a"], [".cut", "sections.", "a.json"], [".CACHE", "Remotion", "video", "a.mp4"]]) {
    for (const toolName of ["write", "edit"]) expect(blockedEdit({ toolName, path: join(dir(), ...names), cwd: root, library: root }), names.join("/")).toMatch(/only the engine writes there/);
  }
  expect(blockedEdit({ toolName: "write", path: join(dir(), "output", "notes.md"), cwd: root, library: root })).toBeNull();
  expect(readFileSync(join(dir(), "episode-spec.json"), "utf-8")).toContain("poetry-short");
});
