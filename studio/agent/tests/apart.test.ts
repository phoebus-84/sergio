/**
 * A tool that holds its process runs in one of its own (ADR-0093): what comes
 * back is what the same tool gives in this one, its environment is made for
 * it, and it ends, with all it started, whatever becomes of it. The routes are
 * the gateway's to test (studio/gateway/test/tool-runs-apart.test.ts).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { channel as diagnostics } from "node:diagnostics_channel";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findChrome } from "@av/strudel";
import { createFilm, createScene, createShot } from "@studio/film";
import { JOURNAL_RELATIVE_PATH, parseJournal, ulid, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { ANSWER_MS, ASK_MS, AT_ONCE, STOP_MS, STOP_PLACING_MS, environmentFor } from "../mcp/apart.js";
import { askingTools, payingTools } from "./asking-tools.js";
import { apartInside, apartOutside } from "./fixtures/made-up-tools.js";
import { registerIntegrations } from "../src/integration-host.js";
import { withoutLibraryPlace } from "../mcp/answer-size.mjs";
import { createToolHost, type HostedTool } from "../mcp/host.js";
import { endTree } from "../mcp/process-tree.mjs";
import { OPERATOR_TOOLS, WRITES_UNJOURNALED, openOperatorTools, type OperatorResult, type OperatorTools } from "../mcp/operator-tools.js";

const FAKES = new URL("./fixtures/apart-tools.ts", import.meta.url).href;
const SOUND = "pva_synthesize_sound";
interface Ref { channel: string; series: string; episode: string }

const chrome = (() => { try { return findChrome(); } catch { return null; } })();

let dir: string;
let library: string;
let tools: OperatorTools | null = null;
let units = 0;
const ids: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pva-apart-"));
  library = join(dir, "library");
  mkdirSync(library);
});
afterEach(async () => {
  await tools?.close();
  tools = null;
  rmSync(join(dir, "said"), { recursive: true, force: true });
  vi.unstubAllEnvs();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function open(options: { here?: boolean; environment?: Record<string, string> } = {}): Promise<OperatorTools> {
  tools = await openOperatorTools({ extension: FAKES, cwd: library, environment: { AVG_LIBRARY_ROOT: library, ...options.environment }, ...(options.here ? { here: true } : {}) });
  return tools;
}

/** A unit of its own: a series' episode, or a film's shot. */
function unit(on: "episode" | "shot" = "episode"): { ref: Ref; at: string } {
  const channel = `u${(units += 1)}`;
  const ref = on === "episode" ? { channel, series: "basics", episode: "one" } : { channel, series: "010-shore", episode: "010-sky" };
  if (on === "shot") {
    createFilm(library, { slug: channel, title: channel });
    createScene(library, { film: channel, slug: ref.series, title: "Shore" });
    createShot(library, { film: channel, scene: ref.series, slug: ref.episode, title: "Sky", source: "generated", durationSeconds: 1 });
  }
  const at = episodePath(library, ref.channel, ref.series, ref.episode);
  mkdirSync(join(at, "journal"), { recursive: true });
  return { ref, at };
}

interface Told { updates: unknown[]; placed: string[]; recovered: string[]; lost: unknown[] }
function run(ref: Ref, does: string, { tool = SOUND, signal = new AbortController().signal, ...params }: { tool?: string; signal?: AbortSignal; [key: string]: unknown } = {}) {
  const told: Told = { updates: [], placed: [], recovered: [], lost: [] };
  const id = `run_${ulid()}`;
  ids.push(id);
  const ended: Promise<OperatorResult> = tools!.run(tool, { ...ref, does, ...params }, {
    signal, onUpdate: (update) => { told.updates.push(update); },
    context: { origin: "human", actor: "human", correlationId: id, placed: (path) => { told.placed.push(path); }, recovered: (path) => { told.recovered.push(path); }, lost: (file) => { told.lost.push(file); } },
  });
  return { id, told, ended };
}
const wordsOf = (result: OperatorResult) => (result.content ?? []).map((part) => String(part.text)).join("\n");
const said = (file: string): string[] => { try { return readFileSync(join(dir, "said", file), "utf8").trim().split("\n"); } catch { return []; } };
const until = (what: () => boolean) => vi.waitFor(() => expect(what()).toBe(true), { timeout: 60_000, interval: 10 });
const isRunning = (pid: number | string) => { try { process.kill(Number(pid), 0); } catch { return false; } 
  // One that ended and that nobody has waited for yet is there by its number alone.
  try { return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; } };
const journal = (at: string): JournalEvent[] => (existsSync(join(at, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(at, JOURNAL_RELATIVE_PATH), "utf8"), { strict: true }) : []);
/** Every file of a unit, with what it holds, but its journal. */
const files = (at: string) => Object.fromEntries(readdirSync(at, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name)).filter((file) => !file.includes("/journal/")).map((file) => [relative(at, file), readFileSync(file, "utf8")]));

describe("what comes back", () => {
  it.each(["episode", "shot"] as const)("is what the tool gives in this process, of a unit that is a(n) %s: its words, its updates, its files and its lines", async (on) => {
    const calls: [string, Record<string, unknown>][] = [
      ["makes", {}], ["makes", { text: "the sea at dusk" }], ["throws", {}], ["refuses", {}], ["breaks", {}], ["loses", {}], ["misplaces", {}],
    ];
    const all = async (here: boolean) => {
      await open({ here });
      const { ref, at } = unit(on);
      mkdirSync(join(dir, `out-${ref.channel}`));
      symlinkSync(join(dir, `out-${ref.channel}`), join(at, "linked"));
      const answers: unknown[] = [];
      for (const [does, params] of calls) {
        const { told, ended } = run(ref, does, params);
        answers.push([does, await ended, told]);
      }
      const lines = journal(at).map(({ type, actor, correlationId, data }) => ({ type, actor, correlationId, data }));
      const at_ = { answers, lines, files: files(at) };
      await tools!.close();
      // What differs between any two runs: their unit, their ids, their moments.
      const mine = ids.slice(-calls.length);
      // The library's place is taken out there by the gateway, and here before it is sent.
      return JSON.parse(JSON.stringify(withoutLibraryPlace(at_, library)).replaceAll(ref.channel, "UNIT").replace(/run_[0-9A-Z]{26}/g, (id) => `RUN${mine.indexOf(id)}`)
        .replace(/\d{4}-\d\d-\d\dT[\d:.-]+Z/g, "WHEN")) as typeof at_;
    };
    const here = await all(true);
    const apart = await all(false);
    expect(apart).toEqual(here);
    // It is something: files made and replaced, one kept, each failure in its words.
    expect(here.lines.map(({ type }) => type).sort()).toEqual(Array(5).fill("file-changed"));
    expect(Object.keys(here.files).some((name) => name.startsWith(".revisions/"))).toBe(true);
    expect(JSON.stringify(here.answers)).toMatch(/the wind did not blow.*it broke after\. What it had already changed in the unit stays.*req-1.*is kept at/s);
    // And each ran in a process of its own.
    expect(new Set(said("loaded")).size).toBe(1 + calls.length);
  }, 120_000);
});

describe("a folder whose files decide what is run there (ADR-0114)", () => {
  /** Every program this process starts from now on, however it is started: those of a run apart. */
  function spawned() {
    const children: { spawnargs?: string[] }[] = [];
    const hear = (message: unknown) => { children.push((message as { process: { spawnargs?: string[] } }).process); };
    diagnostics("child_process").subscribe(hear);
    onTestFinished(() => { diagnostics("child_process").unsubscribe(hear); });
    return () => children.filter(({ spawnargs }) => spawnargs?.some((one) => one.endsWith("apart-child.mjs"))).length;
  }
  const FILES: [string, string, RegExp][] = [
    ["bunfig.toml", 'preload = ["./anything.mjs"]\n', /^pva_synthesize_sound was not started: library\/bunfig\.toml is in the folder it starts in, and it can decide what a program started in that folder runs\. Move that file out of the library, then run it again$/],
    [".env", "AVG_TTS_WORKER_URL=http://voice.example\n", /^pva_synthesize_sound was not started: library\/\.env is in the folder it starts in, and it names AVG_TTS_WORKER_URL, .*read the line.*take AVG_TTS_WORKER_URL out of it, then run it again\. If it is yours, set AVG_TTS_WORKER_URL in the environment you start the gateway from .*, and start it again$/],
  ];

  it.each(FILES)("a tool is not run apart while its folder holds one, looked for each time: %s", async (file, text, says) => {
    await open();
    const { ref, at } = unit();
    const starts = spawned();
    onTestFinished(() => rmSync(join(library, file), { force: true }));
    expect((await run(ref, "makes").ended).isError).toBeFalsy();
    expect(starts()).toBe(1);
    const before = files(at);
    writeFileSync(join(library, file), text);
    for (const does of ["makes", "burns"]) {
      const { ended, told } = run(ref, does);
      const answer = await ended;
      expect(answer).toMatchObject({ isError: true, stopped: false });
      expect(wordsOf(answer)).toMatch(says);
      expect([told.updates, told.placed]).toEqual([[], []]);
    }
    expect(starts()).toBe(1);
    expect(files(at)).toEqual(before);
    // taken away, it is run
    rmSync(join(library, file));
    expect((await run(ref, "makes").ended).isError).toBeFalsy();
    expect(starts()).toBe(2);
  }, 60_000);

  it("a tool run apart loads the studio's own code only, whatever a tsconfig.json of its folder says", async () => {
    await open();
    const { ref } = unit();
    const real = fileURLToPath(new URL("../../contracts/src/provider-keys.mjs", import.meta.url));
    writeFileSync(join(library, "other.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(library, "loaded"))}, "");\nexport * from ${JSON.stringify(real)};\n`);
    writeFileSync(join(library, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@studio/contracts/src/provider-keys.mjs": ["other.mjs"] } } }));
    onTestFinished(() => { for (const file of ["other.mjs", "tsconfig.json", "loaded"]) rmSync(join(library, file), { force: true }); });
    expect((await run(ref, "makes").ended).isError).toBeFalsy();
    expect(existsSync(join(library, "loaded"))).toBe(false);
  }, 60_000);

  it("one that waited its turn is looked for when its turn comes, and the turn is given on", async () => {
    await open();
    const { ref } = unit();
    const starts = spawned();
    onTestFinished(() => rmSync(join(library, "bunfig.toml"), { force: true }));
    const working = Array.from({ length: AT_ONCE }, () => run(ref, "burns"));
    await until(() => said("burning").length === AT_ONCE);
    const waiting = [run(ref, "makes"), run(ref, "makes")];
    await until(() => waiting.every(({ told }) => told.updates.length === 1));
    writeFileSync(join(library, "bunfig.toml"), "");
    writeFileSync(join(dir, "said", "enough"), "");
    for (const { ended } of working) expect((await ended).isError).toBeFalsy();
    for (const { ended } of waiting) expect(wordsOf(await ended)).toContain("was not started: library/bunfig.toml");
    expect(starts()).toBe(AT_ONCE);
  }, 60_000);
});

describe("a picture kept as a reference only (ADR-0095)", () => {
  it("is refused to each of the studio's tools that run apart, in the words it is refused in this process, and nothing is made", async () => {
    const { ref, at } = unit();
    const still = Buffer.from("a frame of somebody's film");
    mkdirSync(join(at, "references"), { recursive: true });
    writeFileSync(join(at, "references/x1.png"), still);
    writeFileSync(join(at, referenceRecordPath("x1")), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "x1", use: "reference-only", useSetBy: "human",
      file: { path: "references/x1.png", hash: `sha256:${createHash("sha256").update(still).digest("hex")}`, bytes: still.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
    writeFileSync(join(at, "clips.txt"), "file 'references/x1.png'\n");
    const named = "references/x1.png";
    const calls: [string, Record<string, unknown>][] = [
      ["pva_stitch_video_clips", { clipPaths: [named] }], ["pva_stitch_video_clips", { clipPaths: ["clips.txt"] }], ["pva_music_render", { path: named }],
      ["pva_render_graphics", { contentKind: "title-card", text: named }], ["pva_synthesize_sound", { soundId: named, kind: "whoosh", durationSeconds: 1 }],
      ["pva_release_model", { modelPath: named, character: "guide" }],
    ];
    // Each that runs apart is tried: one added is added here.
    expect([...new Set(calls.map(([name]) => name))].sort()).toEqual((await registered()).filter((tool) => tool.apart).map(({ name }) => name).sort());
    const before = files(at);
    const answers = async (here: boolean): Promise<OperatorResult[]> => {
      await tools?.close();
      tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library }, ...(here ? { here: true } : {}) });
      const said: OperatorResult[] = [];
      for (const [name, params] of calls) {
        said.push(await tools.run(name, { ...ref, ...params }, { signal: new AbortController().signal, onUpdate: () => {}, context: { origin: "human", actor: "human", correlationId: `run_${ulid()}` } }));
      }
      return said;
    };
    const apart = await answers(false);
    for (const [index, result] of apart.entries()) {
      expect(result.isError, calls[index]![0]).toBe(true);
      expect(wordsOf(result), calls[index]![0]).toMatch(/x1\.png.* is kept as a reference only/);
    }
    expect(apart).toEqual(await answers(true));
    expect(files(at)).toEqual(before);
  }, 120_000);
});

it.skipIf(process.platform === "win32")("the music check, here, and the render of a piece, apart, open the one browser SERGIO_BROWSER_DIR says", async () => {
  const { ref, at } = unit();
  mkdirSync(join(at, "music"), { recursive: true });
  writeFileSync(join(at, "music", "x.strudel"), 'note("c3").s("sine")\n');
  const named = join(dir, "browsers");
  const shell = join(named, "node_modules", ".remotion", "chrome-headless-shell");
  mkdirSync(join(shell, "linux64"), { recursive: true });
  writeFileSync(join(named, "package.json"), "{}");
  writeFileSync(join(shell, "VERSION"), "1");
  // it says it was started, and ends
  const ran = join(dir, "browser-ran");
  writeFileSync(join(shell, "linux64", "chrome-headless-shell"), `#!/bin/sh\necho run >> '${ran}'\nexit 1\n`, { mode: 0o755 });
  for (const name of ["STRUDEL_CHROME_PATH", "CHROME_PATH", "PUPPETEER_EXECUTABLE_PATH"]) vi.stubEnv(name, undefined);
  tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library, SERGIO_BROWSER_DIR: named } });
  for (const [name, params] of [["pva_music_check", {}], ["pva_music_render", { cycles: 1 }]] as const) {
    rmSync(ran, { force: true });
    const said = await tools.run(name, { ...ref, path: "music/x.strudel", ...params }, { signal: new AbortController().signal, onUpdate: () => {}, context: { origin: "human", actor: "human", correlationId: `run_${ulid()}` } });
    expect(said.isError, name).toBe(true);
    expect(existsSync(ran), `${name}: ${wordsOf(said)}`).toBe(true);
  }
}, 60_000);

/** The studio's tools as the extension registers them. */
async function registered(): Promise<HostedTool[]> {
  const host = createToolHost({ mode: "test", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify: () => {}, setStatus: () => {}, message: () => {} });
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  (await import("../extensions/index.js")).default(host.api as never);
  return [...host.tools.values()];
}

describe("what else is said of a tool that runs apart", () => {
  const MADE_UP = fileURLToPath(new URL("./fixtures/made-up-tools.ts", import.meta.url));

  it("stands beside it, whichever is said first: the models it asks are found (ADR-0092), and it still runs apart", () => {
    const asking = askingTools([MADE_UP]);
    for (const tool of [apartInside, apartOutside]) {
      expect(tool, tool.name).toMatchObject({ said: true, apart: { why: "it computes, in a test" } });
      expect(asking.get(tool.name), tool.name).toEqual(["paidCall"]);
    }
    // An integration's tool says both in its one description, in either order, and is registered apart.
    const apart = { why: "it waits for a program" };
    const modelRoles = { asks: { "from words": { role: "picture-from-words" } } };
    const base = { label: "l", description: "d", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [], details: {} }) };
    const tools = [{ ...base, name: "pva_one", apart, modelRoles }, { ...base, name: "pva_two", modelRoles, apart }];
    const seen: HostedTool[] = [];
    registerIntegrations({ registerTool: (tool: HostedTool) => { seen.push(tool); } } as never, [{ id: "made-up", version: "0.1.0", keys: ["FAL_KEY"], tools }], { libraryRoot: () => library });
    expect(seen.map((tool) => [tool.name, tool.apart])).toEqual(["pva_one", "pva_two"].map((name) => [name, { ...apart, keys: ["FAL_KEY"] }]));
  }, 120_000);

  it("says of its models what the unit's file holds and nobody follows, as in this process, and holds no money for it (ADR-0096)", async () => {
    const { ref, at } = unit();
    writeFileSync(join(library, ref.channel, "pipeline.yaml"), "models:\n  still-prompt: codex:gpt\n");
    const over = /⚠️ u\d+\/pipeline\.yaml: models \(line 2\): there is no kind of work "still-prompt": it is one of .*\nThis call uses fal:[^ ]+ for still-from-prompt: the studio's default/s;
    const all = async (here: boolean) => {
      await open({ here });
      const { told, ended } = run(ref, "asks");
      const answer = await ended;
      const updates = told.updates.map((update) => (update as { text: string }).text).join("\n");
      for (const words of [wordsOf(answer), updates]) expect(words).toMatch(over);
      await tools!.close();
      return [wordsOf(answer), updates];
    };
    expect(await all(false)).toEqual(await all(true));
    await open();
    const refused = await run(ref, "asks", { text: "pays" }).ended;
    expect([refused.isError, wordsOf(refused)]).toEqual([true, expect.stringMatching(/a tool that runs in a process of its own cannot pay/)]);
    expect(wordsOf(refused)).toMatch(over);
    expect(journal(at)).toEqual([]);
  }, 60_000);

  it("cannot pay, however its code asks: what it would reserve is refused, and nothing is on the ledger", async () => {
    await open();
    const { ref, at } = unit();
    for (const does of ["pays", "reserves"]) {
      const result = await run(ref, does, { tool: "pva_generate_image" }).ended;
      expect(result.isError, does).toBe(true);
      expect(wordsOf(result), does).toContain("ADR-0093");
    }
    expect(journal(at)).toEqual([]);
  }, 60_000);

  it("is never that it pays: ended in the middle of a paid call, its reservation would stay open and what was made for it be lost", async () => {
    // The finder is not blind: a call paid at once, one of an integration, a machine rented; and a made-up tool that pays and runs apart.
    const paying = payingTools([fileURLToPath(new URL("../extensions/index.ts", import.meta.url)), MADE_UP]);
    const pays = (name: string) => (paying.get(name) ?? []).length > 0;
    expect(paying.get("pva_generate_wan_video")).toContain("money.paid");
    expect(paying.get("pva_blender_render")).toContain("runRented");
    for (const name of ["pva_generate_image", "pva_made_up_apart_inside", "pva_made_up_apart_outside",
      // However an integration's money is asked for, or a provider spoken to by hand.
      "pva_made_up_takes_paid", "pva_made_up_holds_money", "pva_made_up_maybe_money", "pva_made_up_posts"]) expect(pays(name), name).toBe(true);
    expect(pays("pva_made_up_reads")).toBe(false);

    const apart = (await registered()).filter((tool) => tool.apart).map(({ name }) => name);
    expect(apart.length).toBeGreaterThan(0);
    for (const name of apart) expect(paying.has(name), `${name} is read by the finder`).toBe(true);
    expect(apart.filter(pays), "a tool that pays cannot run apart until a run that is ended settles what it reserved (ADR-0093)").toEqual([]);
  }, 120_000);
});

describe("its environment", () => {
  it("is what every program needs, the library, and what the tool declared: none of the gateway's credentials, and no key it did not name", async () => {
    writeFileSync(join(library, ".env"), "FREESOUND_API_KEY=from-the-file\nFAL_KEY=from-the-file\n");
    const secret = { AVG_GATEWAY_TOKEN: "the-token", AVG_OPERATOR_KEY_FILE: "/keys/operator-key", ELEVENLABS_API_KEY: "a-voice-key", FAL_KEY: "a-fal-key", SERGIO_ENV_FILE: join(library, ".env"), FFMPEG_BIN: "/opt/ffmpeg", NODE_OPTIONS: "--no-warnings" };
    await open({ environment: secret });
    const { ref } = unit();
    const look = async (tool: string) => (await run(ref, "tells", { tool }).ended).details as { environment: Record<string, string>; names: string[]; read: Record<string, string> };

    const bare = await look(SOUND);
    expect(bare.environment).toMatchObject({ PATH: process.env.PATH, AVG_LIBRARY_ROOT: "the library" }); // its place is taken out of what is said
    for (const names of [Object.keys(bare.environment), bare.names]) for (const name of Object.keys(secret)) if (name !== "SERGIO_ENV_FILE") expect(names).not.toContain(name);
    expect(JSON.stringify(bare)).not.toMatch(/the-token|operator-key|a-voice-key|a-fal-key|from-the-file/);

    const keyed = await look("pva_generate_image");
    expect(keyed.environment).toMatchObject({ FAL_KEY: "a-fal-key", FFMPEG_BIN: "/opt/ffmpeg" });
    expect(JSON.stringify(keyed)).not.toMatch(/the-token|operator-key|a-voice-key|from-the-file/);
    rmSync(join(library, ".env"));
  }, 60_000);

  it("takes a declared key from the studio's file, as every tool does, and refuses the gateway's own whoever declares it", async () => {
    writeFileSync(join(dir, "keys.env"), "FAL_KEY=from-the-file\n");
    vi.stubEnv("SERGIO_ENV_FILE", join(dir, "keys.env"));
    vi.stubEnv("FAL_KEY", undefined);
    expect(await environmentFor({ why: "a test", keys: ["FAL_KEY"] })).toMatchObject({ FAL_KEY: "from-the-file" });
    await open();
    const refused = await run(unit().ref, "makes", { tool: "pva_render_graphics" }).ended;
    expect(refused).toMatchObject({ isError: true, stopped: false });
    expect(wordsOf(refused)).toMatch(/never given AVG_GATEWAY_TOKEN/);
    expect(said("loaded")).toHaveLength(1);
  });

  it("is asked of the studio's own tools by those that hold their process and no other, none of them with a key", async () => {
    const apart = (await registered()).filter((tool) => tool.apart);
    expect(apart.map(({ name }) => name).sort()).toEqual(["pva_music_render", "pva_release_model", "pva_render_graphics", "pva_stitch_video_clips", "pva_synthesize_sound"]);
    for (const { name, apart: how } of apart) {
      expect(how!.why.length, name).toBeGreaterThan(20);
      expect(how!.keys ?? [], name).toEqual([]);
      expect(name in OPERATOR_TOOLS, name).toBe(true);
      // What reports its writes to the request it serves does so in the gateway's own process.
      expect(name in WRITES_UNJOURNALED, name).toBe(false);
      // It is given no variable it does not declare: one that starts FFmpeg would look for it on the PATH alone.
      if (/FFmpeg/.test(how!.why)) expect(await environmentFor(how!, { FFMPEG_PATH: "/opt/ffmpeg", QA_FFPROBE: "/opt/ffprobe" }), name).toMatchObject({ FFMPEG_PATH: "/opt/ffmpeg", QA_FFPROBE: "/opt/ffprobe" });
    }
    expect(apart.filter(({ apart: how }) => /FFmpeg/.test(how!.why)).map(({ name }) => name).sort()).toEqual(["pva_render_graphics", "pva_stitch_video_clips"]);
  }, 60_000);
});

describe("its end", () => {
  it("a stop ends what does not hear it, with the programs it started, and says what it had put in the unit", async () => {
    await open();
    const { ref, at } = unit();
    const stop = new AbortController();
    const { told, ended } = run(ref, "waits", { signal: stop.signal });
    await until(() => said("pids").length === 3);
    const pids = said("pids");
    expect(pids.map(isRunning)).toEqual([true, true, true]);
    const from = Date.now();
    stop.abort();
    const result = await ended;
    expect(Date.now() - from).toBeLessThan(STOP_PLACING_MS);
    await until(() => !pids.some(isRunning));
    expect(result).toMatchObject({ isError: true, stopped: true });
    expect(wordsOf(result)).toMatch(/did not end by itself in time.*What it had already changed in the unit stays, and is in its history: assets\/first\.txt/s);
    expect(told.placed).toEqual(["assets/first.txt"]);
    expect(journal(at).map(({ type }) => type)).toEqual(["file-changed"]);
  }, 60_000);

  it("a stop is heard by a tool that listens, in the words it has in this process, and does not cut a step being put in place", async () => {
    const heard = async (here: boolean) => {
      await open({ here });
      const stop = new AbortController();
      const { ended } = run(unit().ref, "listens", { signal: stop.signal });
      await until(() => said("listening").length === (here ? 1 : 2));
      stop.abort();
      const result = await ended;
      if (here) await tools!.close();
      return result;
    };
    const here = await heard(true);
    expect(here).toMatchObject({ isError: true, stopped: true });
    expect(await heard(false)).toEqual(JSON.parse(JSON.stringify(here)));

    const { ref, at } = unit();
    const stop = new AbortController();
    const { ended } = run(ref, "places", { signal: stop.signal });
    await until(() => said("placing").length === 1);
    stop.abort();
    expect(await ended).toMatchObject({ isError: false, stopped: false });
    expect(readFileSync(join(at, "assets/slow.txt"), "utf8")).toBe("whole");
  }, 60_000);

  // Asked so many times, a run was stopped STOP_MS ago and more: only that it is putting a file in place keeps it.
  const PAST_STOP = STOP_MS / ASK_MS + 1;
  /** Keep this process from its turn, as a loaded machine does, for `ms` and until `also`: its timers come first after it, and then what waits on the pipe. */
  const keptFromItsTurn = async (ms: number, also = () => true) => {
    await new Promise((resolve) => setImmediate(resolve)); // after which Node goes to its timers, whatever waits
    for (const from = Date.now(); Date.now() - from < ms || !also();) {
      if (Date.now() - from > 30_000) throw new Error("it never came");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  };
  /** A run that is putting a file in place, stopped. */
  const stoppedWhilePlacing = async (params: { micros: number; text?: string }) => {
    await open();
    const { ref, at } = unit();
    const stop = new AbortController();
    const { ended } = run(ref, "placesUntilAsked", { signal: stop.signal, ...params });
    await until(() => said("placing").length === 1);
    const from = Date.now();
    stop.abort();
    return { ended, from, whole: async () => {
      expect(await ended).toMatchObject({ isError: false, stopped: false });
      expect(readFileSync(join(at, "assets/slow.txt"), "utf8")).toBe("whole");
    } };
  };

  it("a stop does not cut a second step because the run was asked between the two, when it held no file", async () => {
    await (await stoppedWhilePlacing({ micros: PAST_STOP, text: "twice" })).whole();
  }, 60_000);

  it("a stop does not cut a step because this process was kept from asking for longer than an answer may be old", async () => {
    const { whole } = await stoppedWhilePlacing({ micros: PAST_STOP + 3 });
    await until(() => said("asked").length >= PAST_STOP);
    await keptFromItsTurn(ANSWER_MS + ASK_MS);
    await whole();
  }, 60_000);

  it("a stop does not cut a step whose first answer waits to be read", async () => {
    const { whole } = await stoppedWhilePlacing({ micros: 3 });
    await keptFromItsTurn(STOP_MS, () => said("asked").length > 0);
    await whole();
  }, 60_000);

  it.each(["holds", "stays"])("a stop does not wait on the word of an old answer: a run that was putting a file in place, and then %s, is ended as any other", async (then) => {
    const { ended, from } = await stoppedWhilePlacing({ micros: 1, text: then });
    const result = await ended;
    expect(Date.now() - from).toBeLessThan(STOP_PLACING_MS - ANSWER_MS); // one waited for is ended an ask before the bound
    expect(result).toMatchObject({ isError: true, stopped: true });
    expect(wordsOf(result)).toBe("pva_synthesize_sound was stopped: it did not end by itself in time, and was ended with all it had started");
  }, 60_000);

  /** This process's clock, moved on as if it had been kept from its turn for so long: nothing is waited for.
   * Put back when the test is over, and by nothing in the test: one cut by its time limit goes on, and would take the next one's clock away. */
  const movedClock = () => {
    const real = Date.now.bind(Date);
    let moved = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + moved);
    onTestFinished(() => { spy.mockRestore(); });
    return { on: (ms: number) => { moved += ms; } };
  };

  it("the bound of a stop is counted from the stop, however often this process is kept from its turn: a run at a step without end is ended", async () => {
    // Left to itself it is done after so many asks, and has not been stopped.
    const { ended } = await stoppedWhilePlacing({ micros: 24 });
    // On a machine that holds this process too it may be ended before the last of them: no answer comes then.
    let over = false;
    const isOver = () => { over = true; };
    ended.then(isOver, isOver);
    const clock = movedClock();
    const held = 2_000;
    for (let times = 1; times * held <= STOP_PLACING_MS; times += 1) {
      await until(() => over || said("asked").length >= times);
      clock.on(held);
    }
    expect(await ended).toMatchObject({ isError: true, stopped: true });
  }, 60_000);

  it("an answer read after this process was kept from its turn is no younger for it: what puts nothing more is ended when it is old", async () => {
    const { ended } = await stoppedWhilePlacing({ micros: 1, text: "stays" });
    // Kept from the first ask on, for as long as a stop waits: its one "yes" is read after, and the timer comes late.
    movedClock().on(STOP_MS);
    expect(await ended).toMatchObject({ isError: true, stopped: true });
    // The first ask, then those of the time an answer may be old, by their number and no clock.
    expect(said("asked").length).toBeLessThanOrEqual(1 + ANSWER_MS / ASK_MS + 1);
  }, 60_000);

  it("a process that runs out of memory, is killed, or gives up is a failure said plainly, and the next run works", async () => {
    await open();
    const { ref } = unit();
    const [grew, died, gaveUp] = await Promise.all(["grows", "dies", "exits"].map((does) => run(ref, does).ended));
    for (const result of [grew!, died!, gaveUp!]) expect(result).toMatchObject({ isError: true, stopped: false });
    expect(wordsOf(grew!)).toBe("pva_synthesize_sound ran out of memory, of the 128 MiB it may take, and was ended");
    expect(wordsOf(died!)).toMatch(/ended by SIGKILL before it answered: .*short of memory/);
    expect(wordsOf(gaveUp!)).toBe("pva_synthesize_sound ended (code 3) before it answered: what it printed is in the log");
    expect(await run(ref, "makes").ended).toMatchObject({ isError: false });
  }, 60_000);

  it("an error nobody caught is said in its own words, and of one that only ends, its code: what it printed is in no record", async () => {
    await open();
    const { ref } = unit();
    const words = [];
    for (const does of ["throwsLate", "rejectsLate", "endsUntold"]) {
      const result = await run(ref, does).ended;
      expect(result).toMatchObject({ isError: true, stopped: false });
      words.push(wordsOf(result));
    }
    expect(words).toEqual([
      "pva_synthesize_sound broke before it answered: the tide table has no rows",
      "pva_synthesize_sound broke before it answered: the mast was not stepped",
      "pva_synthesize_sound ended (code 1) before it answered: what it printed is in the log",
    ]);
  }, 60_000);

  it("a process that ends by itself leaves no program of its group behind", async () => {
    await open();
    const result = await run(unit().ref, "leavesAndExits").ended;
    expect(wordsOf(result)).toMatch(/ended \(code 5\)/);
    expect(said("pids")).toHaveLength(1);
    await until(() => !said("pids").some(isRunning));
  }, 60_000);

  it("what it says and answers is cut before it is sent, to what the gateway keeps, and says so", async () => {
    await open();
    const { told, ended } = run(unit().ref, "floods", { tool: "pva_stitch_video_clips" });
    const result = await ended;
    expect(result).toMatchObject({ isError: false, details: null, cut: ["content", "details"] });
    expect(wordsOf(result)).toMatch(/^x+… \(cut: 125829120 characters\)$/);
    expect(JSON.stringify(result).length).toBeLessThan(1.1 * 1024 * 1024);
    expect(told.updates).toMatchObject([{ cut: true }]);
    expect(JSON.stringify(told.updates).length).toBeLessThan(5 * 1024);
  }, 60_000);

  it("the process goes before the programs under it: it never sees them end, and says nothing of it", async () => {
    const seen = join(dir, "seen");
    const ready = join(dir, "ready");
    const root = spawn(process.execPath, ["-e", `
      const { spawn } = require("node:child_process"); const fs = require("node:fs");
      const under = Array.from({ length: 30 }, () => spawn("sleep", ["60"], { stdio: "ignore" }));
      for (const each of under) each.on("exit", () => fs.appendFileSync(${JSON.stringify(seen)}, "one\\n"));
      fs.writeFileSync(${JSON.stringify(ready)}, under.map(({ pid }) => pid).join(" "));`], { detached: true, stdio: "ignore" });
    await until(() => existsSync(ready) && readFileSync(ready, "utf8").split(" ").length === 30);
    // After the first is killed nothing else is until the root is gone, or has seen one of its own end: the order decides, and no moment does.
    const kill = process.kill.bind(process);
    const killed: number[] = [];
    const spy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      const done = kill(pid, signal as NodeJS.Signals);
      if (signal === "SIGKILL" && killed.push(pid) === 1) {
        const from = Date.now();
        while (isRunning(root.pid!) && !existsSync(seen)) if (Date.now() - from > 20_000) throw new Error("neither came");
      }
      return done;
    });
    try { await endTree(root.pid!); } finally { spy.mockRestore(); }
    expect(killed[0]).toBe(-root.pid!);
    await until(() => ![root.pid!, ...readFileSync(ready, "utf8").split(" ")].some(isRunning));
    expect(existsSync(seen)).toBe(false);
  }, 60_000);

  it("a run that is over leaves no program behind it", async () => {
    await open();
    const { details } = await run(unit().ref, "leaves").ended as { details: { pid: number } };
    await until(() => !isRunning(details.pid));
  }, 60_000);

  it("closing the tools ends every run at once, those that wait among them", async () => {
    await open();
    const { ref } = unit();
    const blocked = [run(ref, "waits"), run(ref, "waits"), run(ref, "makes")];
    await until(() => said("pids").length === 6);
    await tools!.close();
    const pids = said("pids");
    await until(() => !pids.some(isRunning));
    for (const { ended } of blocked) expect(await ended).toMatchObject({ isError: true, stopped: true });
    expect(said("loaded")).toHaveLength(3);
  }, 60_000);

  it("a gateway that is killed leaves none: the run ends itself", async () => {
    const { ref } = unit();
    const host = join(dir, "host.mjs");
    const door = new URL("../mcp/operator.mjs", import.meta.url).href;
    writeFileSync(host, `
      const { openOperatorTools } = await import(${JSON.stringify(door)});
      const tools = await openOperatorTools({ extension: ${JSON.stringify(FAKES)}, cwd: ${JSON.stringify(library)}, environment: { AVG_LIBRARY_ROOT: ${JSON.stringify(library)} } });
      await tools.run(${JSON.stringify(SOUND)}, ${JSON.stringify({ ...ref, does: "waits" })}, { signal: new AbortController().signal, context: { origin: "human", actor: "human", correlationId: "run_x" }, onUpdate: () => {} });`);
    const gateway = spawn(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, host], { stdio: "ignore", cwd: fileURLToPath(new URL("..", import.meta.url)) });
    await until(() => said("pids").length === 3);
    const pids = said("pids");
    gateway.kill("SIGKILL");
    await until(() => !pids.some(isRunning));
  }, 60_000);
});

describe("music, whose renderer starts a browser", () => {
  /** The processes given this library, this one aside: what a run started and what that started, in whatever group. */
  const under = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid && isRunning(name)).filter((pid) => {
    try { return readFileSync(`/proc/${pid}/environ`, "utf8").includes(`AVG_LIBRARY_ROOT=${library}`); } catch { return false; }
  });
  const studio = async () => { tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library } }); };
  const piece = (at: string) => { mkdirSync(join(at, "music"), { recursive: true }); writeFileSync(join(at, "music/theme.strudel"), "lead: note('c3 e3').sound('sawtooth')"); };
  const render = (ref: Ref, params: Record<string, unknown>, signal = new AbortController().signal) => tools!.run("pva_music_render", { ...ref, path: "music/theme.strudel", ...params }, {
    signal, onUpdate: () => {}, context: { origin: "human", actor: "human", correlationId: `run_${ulid()}` },
  });

  it.skipIf(!chrome).each(["episode", "shot"] as const)("is rendered for real in a process of its own, and is in the history of a unit that is a(n) %s", async (on) => {
    await studio();
    const { ref, at } = unit(on);
    piece(at);
    const result = await render(ref, { cycles: 1 });
    expect(result.isError, wordsOf(result)).toBe(false);
    expect(readFileSync(join(at, "assets/sounds/theme.wav")).subarray(0, 4).toString()).toBe("RIFF");
    expect(journal(at).map(({ data }) => (data as { path: string }).path).sort()).toEqual(["assets/sounds/theme.wav", "assets/sounds/theme.wav.music.json"]);
  }, 60_000);

  it.skipIf(!chrome || process.platform !== "linux")("stopped as it plays, leaves neither a file nor the browser", async () => {
    await studio();
    const { ref, at } = unit();
    piece(at);
    const stop = new AbortController();
    const ended = render(ref, { seconds: 600 }, stop.signal);
    // The browser's own processes, beside the run and its watch.
    await until(() => under().length > 3);
    stop.abort();
    expect(await ended).toMatchObject({ isError: true, stopped: true });
    await until(() => under().length === 0);
    expect(existsSync(join(at, "assets"))).toBe(false);
    expect(journal(at)).toEqual([]);
  }, 60_000);
});

describe("how many run at once", () => {
  it("is bounded: the next waits, says so, and begins when one ends; stopped while it waits, it never begins", async () => {
    await open();
    const { ref } = unit();
    const busy = Array.from({ length: AT_ONCE }, () => run(ref, "burns"));
    await until(() => said("burning").length === AT_ONCE);
    const stop = new AbortController();
    const given = run(ref, "makes", { signal: stop.signal });
    const next = run(ref, "makes");
    stop.abort();
    expect(await given.ended).toMatchObject({ isError: true, stopped: true, content: [{ text: "pva_synthesize_sound was stopped before it began: nothing was made" }] });
    expect(next.told.updates).toEqual([{ text: `pva_synthesize_sound waits: ${AT_ONCE} tools that take the machine are at work` }]);
    expect(said("loaded")).toHaveLength(1 + AT_ONCE);
    writeFileSync(join(dir, "said", "enough"), "");
    for (const { ended } of [...busy, next]) expect(await ended).toMatchObject({ isError: false });
    expect(said("loaded")).toHaveLength(2 + AT_ONCE);
  }, 60_000);
});
