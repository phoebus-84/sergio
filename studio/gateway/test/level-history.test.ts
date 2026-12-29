// The history of a series' and a channel's own files, as a film's has one: a
// line for each change through every door, whose it is, what puts it back at
// the level's own address, and what is refused in the place of its journal. A
// whole gateway over a scratch library; every answer is held to its schema.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm } from "@studio/film";
import { listStyles } from "@studio/style";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { appendJournalEvent, buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { validateGenerations } from "@studio/contracts/src/generations.mjs";
import { markCache } from "@studio/contracts/src/cache-mark.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { createGateway } from "../src/server.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "gw-level-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const CHANNEL = "/api/channels/harbour";
const SERIES = `${CHANNEL}/series/tides`;
const EPISODE = `${SERIES}/episodes/neap`;
type Doc = Record<string, any>;
/** Ids of steps, as a client sends them. */
const [APPLY, AGAIN, THEIRS, MINE, FORGED, BOTH] = Array.from({ length: 6 }, (_, n) => `run_01KCAW2Q0000000000000000G${n}`) as [string, string, string, string, string, string];

async function studio(before: (root: string) => void = () => {}) {
  const root = scratch();
  const keys = scratch();
  const channel = join(root, "harbour");
  const series = join(channel, "series", "tides");
  const episode = join(series, "episodes", "neap");
  mkdirSync(join(episode, "journal"), { recursive: true });
  writeFileSync(join(episode, "journal", "events.jsonl"), "");
  writeFileSync(join(channel, "channel.md"), "# Harbour\n");
  writeFileSync(join(series, "series.md"), "# Tides\n");
  before(root);
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "fatal";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (event) => events.push(event), close: () => {}, isAlive: () => true });
  const ask = async (method: string, url: string, body?: unknown, { status = 200, by = "person", step }: { status?: number; by?: "person" | "agent"; step?: string } = {}): Promise<Doc> => {
    const response = await gateway.app.inject({
      method: method as "GET", url,
      headers: { authorization: `Bearer ${by === "person" ? operator : token}`, ...(step ? { "x-correlation-id": step } : {}) },
      ...(body === undefined || body === null ? {} : { payload: body as object }),
    });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
    // What a style's application answers has always named its folder.
    if (!url.startsWith("/api/style/")) expect(response.body).not.toContain(root);
    return response.json() as Doc;
  };
  const upload = async (at: string, name: string, bytes: string, by: "person" | "agent" = "person") => {
    const response = await gateway.app.inject({
      method: "POST", url: `${at}/upload`,
      headers: { authorization: `Bearer ${by === "person" ? operator : token}`, "content-type": "multipart/form-data; boundary=x" },
      payload: `--x\r\ncontent-disposition: form-data; name="files"; filename="${name}"\r\ncontent-type: image/png\r\n\r\n${bytes}\r\n--x--\r\n`,
    });
    expect(response.statusCode, response.body).toBe(201);
  };
  const journal = async (level: "channel" | "series", query = "own=true"): Promise<Doc> => {
    const answer = await ask("GET", `${level === "channel" ? CHANNEL : SERIES}/journal?${query}`);
    expect(validateSeriesAnswer(level === "channel" ? "ChannelJournal" : "SeriesJournal", answer), JSON.stringify(answer)).toEqual([]);
    return answer;
  };
  /** Ask what an entry says puts it back. */
  const undo = (entry: Doc, options: { status?: number; step?: string } = {}) => ask(entry.undo.method, entry.undo.path, entry.undo.body, options);
  const lines = (dir: string) => (existsSync(join(dir, "journal", "events.jsonl")) ? parseJournal(readFileSync(join(dir, "journal", "events.jsonl"), "utf-8")) as Doc[] : []);
  return { root, operator, channel, series, episode, gateway, events, ask, upload, journal, undo, lines };
}

/** Each level with a file of its own. */
const LEVELS = [
  { level: "series" as const, at: SERIES, unit: "harbour/tides/_", file: "series.md", text: "# Tides\n", ref: { channel: "harbour", series: "tides", episode: "_" } },
  { level: "channel" as const, at: CHANNEL, unit: "harbour/_/_", file: "channel.md", text: "# Harbour\n", ref: { channel: "harbour", series: "_", episode: "_" } },
];

describe.each(LEVELS)("a $level's own files", ({ level, at, unit, file, text, ref }) => {
  it("have an empty history until the first change, which starts it", async () => {
    const s = await studio();
    expect(await s.journal(level)).toMatchObject({ entries: [], earlier: null, unread: [], malformed: [] });
    expect(existsSync(join(s[level], "journal"))).toBe(false);
    await s.ask("PUT", `${at}/files`, { path: file, content: "Said anew.\n" });
    const { entries } = await s.journal(level);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ unit, level, event: { type: "file-changed", actor: "human", episodeRef: ref, data: { change: "written", path: file, origin: "human" } }, undo: { kind: "restore", path: `${at}/revisions/restore` } });
  });

  it("are undone and done again at the level's own address", async () => {
    const s = await studio();
    await s.ask("PUT", `${at}/files`, { path: file, content: "Said anew.\n" });
    await s.undo((await s.journal(level)).entries[0]);
    expect(readFileSync(join(s[level], file), "utf-8")).toBe(text);
    await s.undo((await s.journal(level)).entries[0]);
    expect(readFileSync(join(s[level], file), "utf-8")).toBe("Said anew.\n");
    // The first is not as it left the file any more, once the file moved on.
    const { entries } = await s.journal(level);
    await s.ask("PUT", `${at}/files`, { path: file, content: "And again.\n" });
    await s.undo(entries[0], { status: 409 });
  });

  it("are journaled through every file route, with who asked", async () => {
    const s = await studio();
    await s.ask("POST", `${at}/files`, { path: "notes/a.md", content: "a" }, { status: 201 });
    await s.ask("PUT", `${at}/file/notes/a.md`, { content: "b" }, { by: "agent" });
    await s.ask("POST", `${at}/move`, { from: "notes/a.md", to: "notes/b.md" });
    await s.ask("DELETE", `${at}/files?path=notes/b.md`);
    await s.upload(at, "p.png", "PNG", "agent");
    const { entries } = await s.journal(level);
    expect(entries.map(({ event }: Doc) => [event.data.change, event.data.path, event.data.origin])).toEqual([
      ["uploaded", "p.png", "agent"], ["deleted", "notes/b.md", "human"], ["moved", "notes/a.md", "human"], ["written", "notes/a.md", "agent"], ["created", "notes/a.md", "human"],
    ]);
    // A delete is undone too, and what was put back is taken away again.
    await s.undo(entries[1]);
    expect(readFileSync(join(s[level], "notes/b.md"), "utf-8")).toBe("b");
    await s.undo((await s.journal(level)).entries[0]);
    expect(existsSync(join(s[level], "notes/b.md"))).toBe(false);
  });

  it("have a style whose every change is undone", async () => {
    const s = await studio();
    const [style] = listStyles(s.root, {}).filter((one) => !one.levels || one.levels.includes(level as never));
    const base = `/api/style/harbour/${level === "channel" ? "_" : "tides"}`;
    await s.ask("POST", base, { style: style!.id }, { status: 201, step: APPLY });
    const applied = (await s.journal(level, "own=true&limit=200")).entries;
    expect(applied.length).toBeGreaterThan(2);
    expect(applied.every(({ event }: Doc) => event.correlationId === APPLY && event.data.path.startsWith("style/") && event.data.fromNothing && event.data.origin === "human")).toBe(true);
    const brief = readFileSync(join(s[level], "style/STYLE.md"), "utf-8");
    await s.ask("PUT", `${base}/brief`, { text: "Plain.\n" });
    const [entry] = (await s.journal(level)).entries;
    expect(entry.event.data).toMatchObject({ change: "written", path: "style/STYLE.md", origin: "human" });
    await s.undo(entry);
    expect(readFileSync(join(s[level], "style/STYLE.md"), "utf-8")).toBe(brief);
    // Another put in its place: undone as one step, the first is back whole.
    const other = listStyles(s.root, {}).find((one) => one.id !== style!.id && (!one.levels || one.levels.includes(level as never)))!;
    const whole = () => Object.fromEntries(readdirSync(join(s[level], "style"), { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => [join(one.parentPath, one.name), readFileSync(join(one.parentPath, one.name), "base64")]));
    const first = whole();
    await s.ask("POST", base, { style: other.id, replace: true }, { status: 201, step: AGAIN });
    expect(whole()).not.toEqual(first);
    const undone = await s.ask("POST", `${at}/generations/undo`, { step: AGAIN });
    expect(validateGenerations("StepUndone", undone)).toEqual([]);
    expect(whole()).toEqual(first);
    // And what that made is a step too, which does it again.
    await s.ask("POST", `${at}/generations/undo`, { step: undone.step });
    expect(JSON.parse(JSON.stringify(readdirSync(join(s[level], "style"))))).toContain("style.yaml");
    expect(whole()).not.toEqual(first);
  });

  it("have kept versions that a person sees and frees, and nobody else", async () => {
    const s = await studio();
    for (const n of [1, 2, 3]) await s.ask("PUT", `${at}/files`, { path: file, content: `${n}` });
    const space = await s.ask("GET", `${at}/space`);
    expect(validateUnitSpace("UnitSpace", space)).toEqual([]);
    expect(space).toMatchObject({ unit, level, keptVersions: { count: 3, files: [{ unit, path: file, count: 3 }] } });
    expect(space.notMeasured.map(({ what }: Doc) => what)).not.toContain("levelFiles");
    const plan = await s.ask("POST", `${at}/space/free`, { dryRun: true, olderThanDays: 1, keepLast: 1 });
    expect(validateUnitSpace("SpaceFreed", plan)).toEqual([]);
    expect(plan).toMatchObject({ unit, level, dryRun: true, bytes: 0 }); // all too recent: nothing goes by itself
    await s.ask("POST", `${at}/space/free`, { dryRun: false }, { by: "agent", status: 403 });
    const freed = await s.ask("POST", `${at}/space/free`, { dryRun: false, olderThanDays: 1, keepLast: 1 });
    expect(freed).toMatchObject({ dryRun: false, bytes: 0 });
    expect((await s.ask("GET", `${at}/revisions?path=${file}`)).revisions).toHaveLength(3);
  });

  it("say each line on the stream once, for the level", async () => {
    const s = await studio((root) => {
      const dir = level === "channel" ? join(root, "harbour") : join(root, "harbour/series/tides");
      // A line that was there before the start is not said.
      mkdirSync(join(dir, "journal"), { recursive: true });
      writeFileSync(join(dir, "journal/events.jsonl"), `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, data: { change: "created", path: "before.md", kind: "file", previous: null, origin: "human" } }))}\n`);
    });
    await s.gateway.start();
    await s.ask("PUT", `${at}/files`, { path: file, content: "Said anew.\n" });
    const said = () => s.events.filter((event) => event.type === "journal.appended");
    await vi.waitFor(() => expect(said()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    expect(said()[0]).toMatchObject({ channel: "pipeline", episodeSlug: unit, data: { unit, entry: { type: "file-changed", episodeRef: ref } } });
    expect(validateGatewayEvent(said()[0])).toEqual([]);
  });

  it("are changed all the same where something else is in the journal's place, which is never opened nor written", async () => {
    for (const put of [
      (dir: string) => { mkdirSync(join(dir, "journal")); execFileSync("mkfifo", [join(dir, "journal/events.jsonl")]); },
      (dir: string) => { mkdirSync(join(dir, "journal")); symlinkSync(join(dir, "..", "elsewhere.jsonl"), join(dir, "journal/events.jsonl")); writeFileSync(join(dir, "..", "elsewhere.jsonl"), ""); },
      (dir: string) => { mkdirSync(join(dir, "..", "apart")); symlinkSync(join(dir, "..", "apart"), join(dir, "journal")); },
      (dir: string) => writeFileSync(join(dir, "journal"), "a file"),
    ]) {
      const s = await studio();
      put(s[level]);
      await s.ask("PUT", `${at}/files`, { path: file, content: "Said anew.\n" });
      const { entries, unread } = await s.journal(level);
      expect(entries).toEqual([]);
      expect(unread).toEqual([{ unit, reason: expect.any(String) }]);
      for (const other of ["elsewhere.jsonl", "apart/events.jsonl"]) {
        const beside = join(s[level], "..", other);
        if (existsSync(beside)) expect(readFileSync(beside, "utf-8")).toBe("");
      }
      await s.ask("POST", `${at}/generations/undo`, { step: "x" }, { status: 403 });
    }
  });

  it("are written by no door in the engine's own records", async () => {
    const s = await studio();
    await s.ask("PUT", `${at}/files`, { path: file, content: "Said anew.\n" });
    const [kept] = readdirSync(join(s[level], ".revisions", file)).filter((name) => !name.endsWith(".json"));
    for (const record of ["journal/events.jsonl", `.revisions/${file}/${kept}`, ".locks/x"]) {
      for (const by of ["person", "agent"] as const) {
        await s.ask("PUT", `${at}/files`, { path: record, content: "x" }, { by, status: 403 });
        await s.ask("POST", `${at}/move`, { from: record, to: "taken" }, { by, status: record === ".locks/x" ? 404 : 403 });
        await s.ask("POST", `${at}/files`, { path: `${record}.d/journal/events.jsonl` }, { by, status: 403 });
      }
    }
    await s.ask("DELETE", `${at}/files?path=journal&recursive=true`, undefined, { status: 403 });
    expect(s.lines(s[level])).toHaveLength(1);
  });

  it("take no line of a spend, and are no unit that pays or runs", async () => {
    const s = await studio();
    const [, series] = at.split("/series/");
    for (const route of ["budget", "journal", "generations", "space", "agent/session"]) {
      const refused = await s.gateway.app.inject({ method: "GET", url: `${CHANNEL}/series/${series ?? "_"}/episodes/_/${route}`, headers: { authorization: `Bearer ${s.operator}` } });
      expect([400, 404], `${route}: ${refused.body}`).toContain(refused.statusCode);
    }
    const { journalChange } = await import("@studio/contracts/src/file-history.mjs");
    const warned: string[] = [];
    expect(await journalChange(s.root, ref, { type: "spend-reserved", data: { reserveId: "r", capability: "c", provider: "p", estimate: { amount: 1, currency: "USD" }, origin: "human" } } as never, { warn: (message) => warned.push(message) })).toBe(false);
    expect(warned).toHaveLength(1);
    expect(existsSync(join(s[level], "journal"))).toBe(false);
  });
});

describe("a series' journal and its episodes'", () => {
  const write = (s: Awaited<ReturnType<typeof studio>>, at: string, file: string, content: string, step?: string) => s.ask("PUT", `${at}/files`, { path: file, content }, step ? { step } : {});

  it("are one list by default, each line with its unit, and the level's own alone when asked", async () => {
    const s = await studio();
    await write(s, EPISODE, "e.md", "1");
    await write(s, SERIES, "s.md", "1");
    await write(s, CHANNEL, "c.md", "1");
    const units = (answer: Doc) => answer.entries.map((entry: Doc) => [entry.unit, entry.level]);
    expect(units(await s.journal("series", ""))).toEqual([["harbour/tides/_", "series"], ["harbour/tides/neap", "episode"]]);
    expect(units(await s.journal("series"))).toEqual([["harbour/tides/_", "series"]]);
    expect(units(await s.journal("channel", ""))).toEqual([["harbour/_/_", "channel"], ["harbour/tides/_", "series"], ["harbour/tides/neap", "episode"]]);
    expect(units(await s.journal("channel"))).toEqual([["harbour/_/_", "channel"]]);
    // Paged as a film's is.
    const first = await s.journal("channel", "limit=2");
    expect(units(first)).toHaveLength(2);
    expect(units(await s.journal("channel", `limit=2&before=${encodeURIComponent(first.earlier)}`))).toEqual([["harbour/tides/neap", "episode"]]);
    await s.ask("GET", `${SERIES}/journal?own=perhaps`, undefined, { status: 400 });
    await s.ask("GET", "/api/channels/nowhere/journal", undefined, { status: 404 });
  });

  it("hold each its own lines: a file belongs to the deepest level that holds it, whichever route names it", async () => {
    const s = await studio();
    await write(s, CHANNEL, "series/tides/series.md", "By the channel's route.");
    expect(s.lines(s.channel)).toEqual([]);
    expect(s.lines(s.series)).toMatchObject([{ data: { path: "series.md" }, episodeRef: { series: "tides", episode: "_" } }]);
    // An episode's file through a level's route: as before, in no journal.
    await write(s, SERIES, "episodes/neap/x.md", "1");
    await write(s, CHANNEL, "series/tides/episodes/neap/x.md", "2");
    expect([s.lines(s.channel).length, s.lines(s.series).length, s.lines(s.episode).length]).toEqual([0, 1, 0]);
    // A file that leaves the series for the channel is said where both are.
    await s.ask("POST", `${CHANNEL}/move`, { from: "series/tides/series.md", to: "kept.md" });
    expect(s.lines(s.channel)).toMatchObject([{ data: { change: "moved", path: "series/tides/series.md", to: "kept.md" } }]);
  });

  it("are the same in a channel its owner keeps on another disk, through a link: what was changed from the channel is undone at the series", async () => {
    const far = join(scratch(), "harbour");
    const s = await studio((root) => {
      cpSync(join(root, "harbour"), far, { recursive: true });
      rmSync(join(root, "harbour"), { recursive: true });
      symlinkSync(far, join(root, "harbour"));
    });
    await s.ask("PUT", `${CHANNEL}/files`, { path: "series/tides/series.md", content: "From the channel.\n" });
    await s.ask("PUT", `${CHANNEL}/files`, { path: "channel.md", content: "Its own.\n" });
    for (const [level, file, was] of [["series", "series.md", "# Tides\n"], ["channel", "channel.md", "# Harbour\n"]] as const) {
      const [entry] = (await s.journal(level)).entries;
      expect(entry, level).toMatchObject({ event: { data: { path: file } }, undo: { kind: "restore" } });
      await s.undo(entry);
      expect(readFileSync(join(s[level], file), "utf-8")).toBe(was);
      // The step itself too: the one that put it back, undone.
      const [back] = (await s.journal(level)).entries;
      await s.ask("POST", `${level === "series" ? SERIES : CHANNEL}/generations/undo`, { step: back.event.correlationId });
      expect(readFileSync(join(s[level], file), "utf-8")).not.toBe(was);
    }
  });

  it("an episode's step is never undone from the series' address", async () => {
    const s = await studio();
    await write(s, EPISODE, "e.md", "1", THEIRS);
    await write(s, SERIES, "s.md", "1", MINE);
    await s.ask("POST", `${SERIES}/generations/undo`, { step: THEIRS }, { status: 404 });
    // A line by hand that names an episode's file is offered no undo, and has none.
    const [line] = s.lines(s.series);
    appendFileSync(join(s.series, "journal/events.jsonl"), `${JSON.stringify({ ...line, id: `${line!.id.slice(0, -1)}${line!.id.endsWith("0") ? "1" : "0"}`, correlationId: FORGED, data: { ...line!.data, path: "episodes/neap/e.md", revision: "6b86b273ff34fce1" } })}\n`);
    expect((await s.journal("series", `own=true&correlationId=${FORGED}`)).entries).toMatchObject([{ undo: null }]);
    await s.ask("POST", `${SERIES}/generations/undo`, { step: FORGED }, { status: 409 });
    expect(readFileSync(join(s.episode, "e.md"), "utf-8")).toBe("1");
  });

  it("a series set aside, renamed or deleted keeps its history with it, and one made again under its name starts empty", async () => {
    const s = await studio();
    await write(s, SERIES, "s.md", "1");
    await s.ask("POST", `${CHANNEL}/move`, { from: "series/tides", to: "series/_tides" });
    expect(s.lines(join(s.channel, "series/_tides"))).toHaveLength(1);
    mkdirSync(join(s.series, "episodes"), { recursive: true });
    expect((await s.journal("series")).entries).toEqual([]);
    await write(s, SERIES, "s.md", "new");
    expect((await s.journal("series")).entries).toHaveLength(1);
    await s.ask("DELETE", `${CHANNEL}/files?path=series/tides&recursive=true`);
    mkdirSync(join(s.series, "episodes"), { recursive: true });
    expect(await s.journal("series")).toMatchObject({ entries: [], unread: [] });
    await write(s, SERIES, "s.md", "third");
    expect(await s.journal("series")).toMatchObject({ entries: [{ event: { data: { path: "s.md" } } }], unread: [] });
    expect((await s.journal("channel")).entries.map(({ event }: Doc) => [event.data.change, event.data.path])).toEqual([["deleted", "series/tides"], ["moved", "series/tides"]]);
  });

  it("a run at an episode leaves the episode's answer as it was, whatever it wrote above", async () => {
    const s = await studio();
    await write(s, EPISODE, "e.md", "1", BOTH);
    await write(s, SERIES, "s.md", "1", BOTH);
    const answer = await s.ask("GET", `${EPISODE}/journal?correlationId=${BOTH}`);
    expect(validateJournalAnswer("UnitJournal", answer)).toEqual([]);
    expect(answer).toMatchObject({ events: [{ data: { path: "e.md" } }], elsewhere: [] });
  });

  it("what is freed at a level is said in the level's journal, and its undo says it is no longer kept", async () => {
    const s = await studio();
    for (const n of [1, 2, 3]) await write(s, SERIES, "series.md", `${n}`);
    const store = join(s.series, ".revisions/series.md");
    // Kept long ago, as far as a clock can be set: the last change of any kind is the disk's own.
    for (const name of readdirSync(store)) utimesSync(join(store, name), new Date(0), new Date(0));
    const { freeSpace } = await import("@studio/contracts/src/unit-space.mjs");
    const freed = await freeSpace(s.root, { channel: "harbour", series: "tides", episode: "_" }, { dryRun: false, olderThanDays: 1, keepLast: 1 }, { origin: "human", parseYaml: JSON.parse, now: () => Date.now() + 3 * 86_400_000 });
    expect(freed).toMatchObject({ unit: "harbour/tides/_", journaled: true, keptVersions: { count: 2 } });
    const { entries } = await s.journal("series");
    expect(entries[0]).toMatchObject({ undo: null, event: { type: "space-freed", episodeRef: { episode: "_" } } });
    expect(entries.at(-1)).toMatchObject({ undo: null, noLongerKept: { droppedAt: expect.any(String) } });
  });

  it("a channel and a series made with a style begin with an empty history", async () => {
    const s = await studio();
    const style = listStyles(s.root, {}).find((one) => !one.levels || (one.levels.includes("channel") && one.levels.includes("series")))!;
    await s.ask("POST", "/api/channels", { slug: "bay", title: "Bay", style: style.id }, { status: 201 });
    await s.ask("POST", "/api/channels/bay/series", { slug: "fog", title: "Fog", style: style.id }, { status: 201 });
    expect(existsSync(join(s.root, "bay/series/fog/style/style.yaml"))).toBe(true);
    expect((await s.ask("GET", "/api/channels/bay/journal")).entries).toEqual([]);
    // What is asked of a style in a request never says that its level is being made.
    await s.ask("POST", "/api/style/bay/fog", { style: style.id, replace: true, withItsLevel: true }, { status: 201 });
    expect((await s.ask("GET", "/api/channels/bay/series/fog/journal")).entries.length).toBeGreaterThan(0);
  });

  it("`_` is no series: every route of a series refuses it as a name, and none answers for the channel", async () => {
    const s = await studio();
    await s.ask("PUT", `${CHANNEL}/files`, { path: "channel.md", content: "Its own.\n" }, { step: MINE });
    const before = await s.journal("channel");
    const under = "/api/channels/:channel/series/:series";
    // A body each route would take, so that nothing but the name is refused.
    const BODIES: Record<string, Doc> = {
      "/generations/undo": { step: MINE }, "/generations/finish": { step: MINE }, "/generations/drop": { step: MINE }, "/space/free": { dryRun: false, olderThanDays: 1, keepLast: 1 },
    };
    const routes = s.gateway.routes.filter(({ method, url }) => !["HEAD", "OPTIONS"].includes(method) && (url === under || url.startsWith(`${under}/`)) && !url.includes("/episodes/:episode"));
    expect(routes.map(({ url }) => url)).toEqual(expect.arrayContaining(["/journal", "/space", "/files", ...Object.keys(BODIES)].map((end) => under + end)));
    for (const { method, url } of routes) {
      const answer = await s.gateway.app.inject({
        method: method as "GET", url: url.replace(":channel", "harbour").replace(":series", "_").replace("*", "channel.md") + (url.endsWith("/revisions") ? "?path=channel.md" : ""),
        headers: { authorization: `Bearer ${s.operator}` },
        ...(method === "GET" || method === "DELETE" ? {} : { payload: BODIES[url.slice(under.length)] ?? {} }),
      });
      expect.soft([answer.statusCode, answer.json().error], `${method} ${url}: ${answer.body}`).toEqual([400, url.endsWith("/episodes") && method === "POST" ? "bad-input" : "BAD_REQUEST"]);
      if (Object.hasOwn(BODIES, url.slice(under.length)) || method === "GET") expect.soft(answer.json().message, `${method} ${url}`).toMatch(/no name/);
    }
    expect(await s.journal("channel")).toEqual(before);
    expect(readFileSync(join(s.channel, "channel.md"), "utf-8")).toBe("Its own.\n");
  });

  it("a section that an episode's cut cites stays when space is freed, at the episode, its series and its channel, until a person asks for it too; the agent has none go", async () => {
    for (const at of [`${SERIES}/episodes/neap`, SERIES, CHANNEL]) {
      const s = await studio();
      const put = (name: string, content: string) => { mkdirSync(join(s.episode, name, ".."), { recursive: true }); writeFileSync(join(s.episode, name), content); };
      await markCache(s.root, s.episode); // the records of one that is not marked name no file (ADR-0117)
      for (const id of ["cup", "opening"]) {
        const hash = createHash("sha256").update(id).digest("hex");
        put(`output/sections/${id}.mp4`, id);
        put(`.cut/sections/${id}~${hash.slice(0, 16)}.json`, JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section: id, file: { path: `output/sections/${id}.mp4`, bytes: id.length, hash: `sha256:${hash}` } }));
      }
      put("artifacts/cut.json", JSON.stringify({ tracks: [{ clips: [{ source: { path: "output/sections/opening.mp4" } }] }] }));
      const there = () => ["cup", "opening"].filter((id) => existsSync(join(s.episode, `output/sections/${id}.mp4`)));
      const free = (body: object, how = {}) => s.ask("POST", `${at}/space/free`, { keptVersions: false, sections: true, ...body }, how);
      const cited = { unit: "harbour/tides/neap", path: "output/sections/opening.mp4" };
      const plan = await free({ dryRun: true }, { by: "agent" });
      expect(plan.sections, at).toMatchObject({ files: 1, kept: { files: 1, bytes: 7, each: [{ ...cited, why: "cited" }] }, citedByCut: 0, cited: [], unread: [] });
      for (const more of [{}, { citedSections: true }]) await free({ dryRun: false, ...more }, { by: "agent", status: 403 });
      expect((await s.ask("POST", `${at}/space/free`, { dryRun: false, citedSections: true }, { status: 400 })).error, at).toBe("BAD_REQUEST");
      expect(there(), at).toEqual(["cup", "opening"]);
      const freed = await free({ dryRun: false });
      expect([validateUnitSpace("SpaceFreed", freed), freed.sections, there()], at).toEqual([[], plan.sections, ["opening"]]);
      const all = await free({ dryRun: false, citedSections: true });
      expect([all.sections.cited, there()], at).toEqual([[cited], []]);
    }
  });

  it("a unit called `_` is none of a channel: its space is refused by that address, and nothing of the level it could be taken for goes", async () => {
    const s = await studio();
    // What a freeing of the series, or of the channel, would take whatever its age: a section's file, with its record.
    const hash = createHash("sha256").update("opening").digest("hex");
    // In an episode the engine has marked as its own (ADR-0117): the record of another names no file.
    await markCache(s.root, s.episode);
    const files = { "output/sections/opening.mp4": "opening", [`.cut/sections/opening~${hash.slice(0, 16)}.json`]: JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section: "opening", file: { path: "output/sections/opening.mp4", bytes: 7, hash: `sha256:${hash}` } }) };
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(s.episode, name, ".."), { recursive: true });
      writeFileSync(join(s.episode, name), content);
    }
    const going = { keptVersions: false, sections: true };
    for (const at of [CHANNEL, SERIES]) expect((await s.ask("POST", `${at}/space/free`, { dryRun: true, ...going })).sections, at).toMatchObject({ files: 1, bytes: 7 });
    for (const at of [`${CHANNEL}/series/_/episodes/_`, `${SERIES}/episodes/_`]) {
      expect((await s.ask("GET", `${at}/space`, undefined, { status: 400 })).error, at).toBe("BAD_REQUEST");
      for (const dryRun of [true, false]) expect((await s.ask("POST", `${at}/space/free`, { dryRun, ...going }, { status: 400 })).error, `${at}, dry run ${dryRun}`).toBe("BAD_REQUEST");
      expect(readFileSync(join(s.episode, "output/sections/opening.mp4"), "utf-8"), at).toBe("opening");
    }
    for (const dir of [s.channel, s.series, s.episode]) expect(s.lines(dir), dir).toEqual([]);
  });

  it("`_` in a style's own addresses is the channel, by design, and never a series: each does the channel's", async () => {
    const s = await studio();
    const style = listStyles(s.root, {}).find((one) => !one.levels || one.levels.includes("channel"))!;
    const LEVEL = "/api/style/:project/:series";
    const at = LEVEL.replace(":project", "harbour").replace(":series", "_");
    const given = () => s.ask("GET", at);
    // In an order in which each finds what it changes; what each answers, and the files of the channel its lines are of.
    const TABLE: [string, () => Promise<Doc>, (answer: Doc) => unknown, unknown, RegExp | null][] = [
      [`POST ${LEVEL}`, () => s.ask("POST", at, { style: style.id }, { status: 201 }), (answer) => answer.target, { project: "harbour" }, /^style\//],
      [`GET ${LEVEL}`, () => s.ask("GET", at), (answer) => [answer.target, answer.level, answer.own !== null], [{ project: "harbour" }, "channel", true], null],
      [`PUT ${LEVEL}/brief`, () => s.ask("PUT", `${at}/brief`, { text: "Plain.\n" }), (answer) => answer.failed, [], /^style\/STYLE\.md$/],
      [`PUT ${LEVEL}/params/:param`, async () => {
        const [param, doc] = Object.entries((await given()).own.params as Record<string, Doc>)[0]!;
        return s.ask("PUT", `${at}/params/${param}`, { doc: { ...doc, title: "Anew" } });
      }, (answer) => answer.failed, [], /^style\/params\//],
      [`POST ${LEVEL}/renew`, () => s.ask("POST", `${at}/renew`, {}), (answer) => answer.failed, [], null],
    ];
    const routes = s.gateway.routes.filter(({ method, url }) => !["HEAD", "OPTIONS"].includes(method) && url.startsWith(LEVEL)).map(({ method, url }) => `${method} ${url}`);
    expect(TABLE.map(([route]) => route).sort()).toEqual(routes.sort());
    for (const [route, ask, said, expected, lines] of TABLE) {
      const had = s.lines(s.channel).length;
      expect.soft(said(await ask()), route).toEqual(expected);
      const paths = s.lines(s.channel).slice(had).map(({ data }) => data.path as string);
      if (lines === null) expect.soft(paths, route).toEqual([]);
      else expect.soft(paths.length > 0 && paths.every((path) => lines.test(path)), `${route}: ${paths.join(", ")}`).toBe(true);
    }
    expect([s.lines(s.series), existsSync(join(s.series, "style")), existsSync(join(s.channel, "series", "_"))]).toEqual([[], false, false]);
  });

  it("a film has no such address: it has the film's", async () => {
    const s = await studio((root) => createFilm(root, { slug: "shore", title: "Shore" }) as never);
    for (const route of ["journal", "space"]) await s.ask("GET", `/api/channels/shore/${route}`, undefined, { status: 404 });
    // A step of the film's that its own address would undo.
    await s.ask("PUT", "/api/channels/shore/series/_/episodes/_/files", { path: "notes.md", content: "one" }, { step: MINE });
    for (const route of ["undo", "finish", "drop"]) {
      for (const at of ["/api/channels/shore", "/api/channels/shore/series/_"]) expect((await s.ask("POST", `${at}/generations/${route}`, { step: MINE }, { status: 404 })).error, `${at} ${route}`).toBe("UNIT_NOT_FOUND");
    }
    expect(readFileSync(join(s.root, "shore/notes.md"), "utf-8")).toBe("one");
    await s.ask("POST", "/api/channels/shore/series/_/episodes/_/generations/undo", { step: MINE });
    expect(existsSync(join(s.root, "shore/notes.md"))).toBe(false);
  });

  it("an episode's lines are as they were, though the series has its own", async () => {
    const s = await studio();
    await appendJournalEvent(s.episode, { type: "file-changed", actor: "human", episode: { channel: "harbour", series: "tides", episode: "neap" }, data: { change: "created", path: "a", kind: "file", previous: null, origin: "human" } });
    expect((await s.ask("GET", `${EPISODE}/journal`)).events).toHaveLength(1);
  });
});
