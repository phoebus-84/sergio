// A unit's journal, and the other records only the engine writes, could be
// rewritten through the file routes (#264): `PUT {level}/files` with
// `{ path: "journal/events.jsonl", content: "" }` answered 200 and the unit's
// stages read as never run. Every route of a level's files that changes
// something refuses such a record now, 403 `ENGINE_RECORD`, at every level and
// however the path reaches it (through a link, or in another case where the
// file system folds case); reading it stays.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { deriveExecutionState } from "@studio/contracts/src/execution-state.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { engineRecordAt, guardedName, isUnread } from "@studio/contracts/src/engine-records.mjs";
import { probeCaseFolding, type CaseProbeFs } from "@studio/contracts/src/file-place.mjs";
import { isSessionRecord } from "../src/agent/session-record.js";

const REF = { channel: "acme", series: "s1", episode: "ep-01" };
const EPISODE = ["acme", "series", "s1", "episodes", "ep-01"];
const SERIES = ["acme", "series", "s1"];

/** Each level, and how a path of the episode is spelled from it. */
const LEVELS = {
  channel: { prefix: "/api/channels/acme", toEpisode: "series/s1/episodes/ep-01/" },
  series: { prefix: "/api/channels/acme/series/s1", toEpisode: "episodes/ep-01/" },
  episode: { prefix: "/api/channels/acme/series/s1/episodes/ep-01", toEpisode: "" },
} as const;
type LevelName = keyof typeof LEVELS;
const LEVEL_NAMES = Object.keys(LEVELS) as LevelName[];

describe("the engine's records, refused to the file routes (#264)", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let operator: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  const auth = (who: "agent" | "operator" = "agent") => ({ authorization: `Bearer ${who === "agent" ? token : operator}` });
  const json = (who: "agent" | "operator" = "agent") => ({ ...auth(who), "content-type": "application/json" });
  const at = (...parts: string[]) => join(root, ...parts);
  const journalFile = () => at(...EPISODE, "journal", "events.jsonl");

  /** The journal's text, and its stage as the engine reads it. */
  const journalState = () => {
    const text = readFileSync(journalFile(), "utf-8");
    const stages = deriveExecutionState(parseJournal(text), ["script"], new Date("2030-01-01T00:00:00Z"));
    return { text, stages: [...stages.values()].map((s: any) => [s.stageId, s.status, s.attempts.length]) };
  };

  async function refused(res: Response, path?: string): Promise<void> {
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["correlationId", "details", "error", "message"]);
    expect(body.error).toBe("ENGINE_RECORD");
    if (path !== undefined) expect(body.details.path).toBe(path);
    expect(validateLevelFiles("EngineRecordRefusal", body)).toEqual([]);
  }

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-engine-records-"));
    keys = mkdtempSync(join(tmpdir(), "gw-engine-records-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    operator = readFileSync(config.operatorKey.file, "utf-8").trim();
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  let before: ReturnType<typeof journalState>;
  beforeEach(async () => {
    await fs.rm(at("acme"), { recursive: true, force: true });
    await fs.mkdir(at(...EPISODE, "journal"), { recursive: true });
    await fs.writeFile(journalFile(), "");
    const dir = at(...EPISODE);
    const lease = { stageId: "script", leaseId: "L1", attemptNumber: 1 };
    await appendJournalEvent(dir, {
      type: "stage-leased", actor: "runtime", episode: REF,
      data: { ...lease, ttlMs: 60_000, expiresAt: "2030-01-01T00:00:00.000Z", holder: "test" },
    });
    await appendJournalEvent(dir, { type: "stage-started", actor: "runtime", episode: REF, data: lease });
    await appendJournalEvent(dir, { type: "stage-completed", actor: "runtime", episode: REF, data: { ...lease, outputs: [] } });
    await fs.writeFile(at(...EPISODE, "journal", "agent-session.jsonl"), "{}\n");
    await fs.mkdir(at(...EPISODE, "artifacts", "layout-sheet"), { recursive: true });
    await fs.writeFile(at(...EPISODE, "artifacts", "layout-sheet", "review.json"), "{\"signed\":true}\n");
    await fs.mkdir(at(...SERIES, "templates", "look", "references"), { recursive: true });
    await fs.writeFile(at(...SERIES, "templates", "look", "references", "first.json"), "{\"signed\":true}\n");
    await fs.writeFile(at(...EPISODE, "notes.md"), "notes\n");
    before = journalState();
    expect(before.stages).toEqual([["script", "completed", 1]]);
  });

  /** The journal as it was, and its stage read as before. */
  const untouched = () => {
    expect(journalState()).toEqual(before);
  };

  describe("the one list of them", () => {
    it("names the journal, the session record, the review receipt, a reference's signed decision and the store of earlier contents", () => {
      expect(engineRecordAt(["journal", "events.jsonl"])).toBe("journal");
      expect(engineRecordAt(["series", "s1", "episodes", "e", "journal", "agent-session.jsonl"])).toBe("agent-session");
      expect(engineRecordAt(["artifacts", "layout-sheet", "review.json"])).toBe("sheet-review");
      expect(engineRecordAt(["templates", "look", "references", "first.json"])).toBe("reference");
      expect(engineRecordAt(["templates", "look", "references", "first.withdrawal.json"])).toBe("reference");
      expect(engineRecordAt([".revisions", "notes.md", "x.meta.json"])).toBe("revisions");
      expect(engineRecordAt(["series", "s1", ".revisions"])).toBe("revisions");
      expect(engineRecordAt([".locks", "YnVkZ2V0.lock"])).toBe("locks");
      expect(engineRecordAt([".making", "a1", "clip.mp4"])).toBe("staging");
      expect(engineRecordAt([".cut", "history", "3.json"])).toBe("cut-history");
      expect(engineRecordAt(["scenes", "010", ".cut", "history"])).toBe("cut-history");
      expect(engineRecordAt([".cache", "media", "ab", "proxy.mp4"])).toBe("media-copies");
      expect(engineRecordAt([".cut", "sections", "opening~0123456789abcdef.json"])).toBe("sections");
      expect(engineRecordAt(["output", "sections", "opening.mp4"])).toBeNull();
      for (const cache of ["remotion", "remotion-sections"]) {
        for (const kind of ["segments", "video", "audio", "loudness", "stills"]) expect(engineRecordAt([".cache", cache, kind, "a.mp4"])).toBe("render-cache");
        expect(engineRecordAt([".cache", cache, "video"])).toBe("render-cache");
        expect(engineRecordAt([".cache", cache, "a.png"])).toBeNull();
      }
      for (const at of [[".cut", "pieces"], [".cache", "media", "cut-pieces"]]) expect(engineRecordAt([...at, "3.mp4"])).toBe("render-cache");
      expect(engineRecordAt([".cache", "media", "cut-journal", "a.json"])).toBe("cut-work");
      for (const work of [["scratch", "picture.txt"], ["render.lease.json"]]) expect(engineRecordAt([".cut", ...work])).toBe("cut-work");
      expect(engineRecordAt(["artifacts", "cut.json.lock"])).toBe("cut-work");
      expect(engineRecordAt([".cache", "previews", "3.jpg"])).toBeNull();
      expect(engineRecordAt(["journal", "notes.md"])).toBeNull();
      expect(engineRecordAt(["journal"])).toBeNull();
      expect(engineRecordAt(["templates", "look", "1.0.0", "series-template.json"])).toBeNull();
    });

    it("folds case where the file system does, and only there", () => {
      expect(engineRecordAt(["Journal", "Events.jsonl"], true)).toBe("journal");
      expect(engineRecordAt([".Revisions", "a.md"], true)).toBe("revisions");
      expect(engineRecordAt(["Journal", "Events.jsonl"], false)).toBeNull();
    });

    // No disk that folds was tried: the names are asked of the function, as if one had answered that it does.
    it("folds as such a disk may: a letter whose other case is another letter's, a mark in one character or two, a dot or a space at the end", () => {
      for (const name of ["event\u017f.jsonl", "events.jsonl.", "events.jsonl ", "events.jsonl . .", "events.jsonl::$DATA", "eve\u200cnts.jsonl", "ev\u00adents.jsonl", "events\u034f.jsonl", "events\ufe0f.jsonl", " events.jsonl"]) {
        expect(engineRecordAt(["journal", name], true), JSON.stringify(name)).toBe("journal");
        expect(engineRecordAt(["journal", name], false), JSON.stringify(name)).toBeNull();
      }
      expect(engineRecordAt([".loc\u212as", "a.lock"], true)).toBe("locks");
      expect(engineRecordAt([".revi\u017fions ", "a.md"], true)).toBe("revisions");
      expect(engineRecordAt([".making.", "a1"], true)).toBe("staging");
      expect(engineRecordAt(["journal", "events.jsonl.md"], true)).toBeNull();
      expect(guardedName("stra\u00dfe.MD")).toBe(guardedName("STRASSE.md"));
      expect(guardedName("caf\u00e9")).toBe(guardedName("CAFE\u0301"));
      expect(guardedName("..a")).toBe("..a");
      // A folder only the engine reads is held by every such name on any disk.
      for (const name of [".reque\u017fts", ".requests.", ".Requests "]) expect(isUnread(["acme", name, "k.json"]), JSON.stringify(name)).toBe(true);
    });

    it("asks the disk whether it folds case, and takes either answer", async () => {
      // This machine's disk keeps case: the level's folder says so.
      expect(await probeCaseFolding(tmpdir())).toBe(false);
      /** A folder of `names` whose entries are one whatever their case (`folds`), or not. */
      const disk = (names: string[], folds: boolean): CaseProbeFs => {
        const made = new Set<string>();
        const key = (file: string) => (folds ? file.toLowerCase() : file);
        const all = () => [...names.map((n) => `/lib/acme/${n}`), ...made].map(key);
        return {
          readdir: async () => names,
          lstat: async (file) => {
            const at = all().indexOf(key(file));
            if (at < 0 && key(file) !== key("/lib/acme")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            return { ino: at + 10, dev: 1 };
          },
          writeFile: async (file) => void made.add(file),
          rm: async (file) => void made.delete(file),
        };
      };
      expect(await probeCaseFolding("/lib/acme", disk(["Notes.md"], true))).toBe(true);
      expect(await probeCaseFolding("/lib/acme", disk(["Notes.md"], false))).toBe(false);
      // A name whose other case is not one letter for one (ß, SS) tells nothing: one with an ASCII letter does.
      expect(await probeCaseFolding("/lib/acme", disk(["ß", "Notes.md"], true))).toBe(true);
      expect(await probeCaseFolding("/lib/acme", disk(["ß", "Notes.md"], false))).toBe(false);
      expect(await probeCaseFolding("/lib/acme", disk(["ß", "é"], true))).toBe(true);
      // No name with a letter in the folder: the folder's own name, then a file made for it.
      expect(await probeCaseFolding("/lib/acme", disk(["1"], true))).toBe(true);
      expect(await probeCaseFolding("/lib/acme", disk(["1"], false))).toBe(false);
      expect(await probeCaseFolding("/lib/007", disk([], true))).toBe(true);
      expect(await probeCaseFolding("/lib/007", disk([], false))).toBe(false);
    });

    it("is what the watcher and the listings leave out as the session record", () => {
      expect(isSessionRecord("/lib/acme/series/s1/episodes/e/journal", "agent-session.jsonl")).toBe(true);
      expect(isSessionRecord("/lib/acme/series/s1/episodes/e/journal", "events.jsonl")).toBe(false);
      expect(isSessionRecord("/lib/acme/series/s1/episodes/e/notes", "agent-session.jsonl")).toBe(false);
    });
  });

  for (const level of LEVEL_NAMES) {
    const { prefix, toEpisode } = LEVELS[level];
    const journal = `${toEpisode}journal/events.jsonl`;

    describe(`at the ${level} level`, () => {
      it("refuses a write of the journal, and the journal and its stages are as they were", async () => {
        const res = await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: journal, content: "" }) });
        await refused(res, journal);
        untouched();
        // Nothing of it was kept as an earlier content either.
        await expect(fs.stat(at(...EPISODE, ".revisions"))).rejects.toThrow();
        await expect(fs.stat(at("acme", ".revisions"))).rejects.toThrow();
      });

      it("refuses it to a person's credential too", async () => {
        const res = await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json("operator"), body: JSON.stringify({ path: journal, content: "" }) });
        await refused(res, journal);
        untouched();
      });

      it("refuses a write through file/*", async () => {
        const res = await fetch(`${base}${prefix}/file/${journal}`, { method: "PUT", headers: json(), body: JSON.stringify({ content: "" }) });
        await refused(res, journal);
        untouched();
      });

      it("refuses a make of the session record, a review receipt or a reference over the folder", async () => {
        await fs.rm(at(...EPISODE, "journal", "agent-session.jsonl"));
        const session = `${toEpisode}journal/agent-session.jsonl`;
        await refused(await fetch(`${base}${prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: session, kind: "file", content: "x" }) }), session);
        await expect(fs.stat(at(...EPISODE, "journal", "agent-session.jsonl"))).rejects.toThrow();
        const receipt = `${toEpisode}artifacts/layout-sheet/review.json`;
        await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: receipt, content: "{}" }) }), receipt);
        expect(readFileSync(at(...EPISODE, "artifacts", "layout-sheet", "review.json"), "utf-8")).toBe("{\"signed\":true}\n");
        const store = `${toEpisode}.revisions/notes.md`;
        await refused(await fetch(`${base}${prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: store, kind: "directory" }) }), store);
        await expect(fs.stat(at(...EPISODE, ".revisions"))).rejects.toThrow();
        untouched();
      });

      it("answers 409 for a store of earlier contents that is a link, and reads and writes nothing through it", async () => {
        const file = `${toEpisode}notes.md`;
        await fs.writeFile(at(...EPISODE, "notes.md"), "mine");
        await fs.mkdir(at("elsewhere"), { recursive: true });
        await fs.symlink(at("elsewhere"), at(...EPISODE, ".revisions"));
        const asked = [
          fetch(`${base}${prefix}/files`, { method: "PUT", headers: json("operator"), body: JSON.stringify({ path: file, content: "new" }) }),
          fetch(`${base}${prefix}/files?path=${encodeURIComponent(file)}`, { method: "DELETE", headers: auth() }),
          fetch(`${base}${prefix}/revisions?path=${encodeURIComponent(file)}`, { headers: auth() }),
          fetch(`${base}${prefix}/revisions/restore`, { method: "POST", headers: json("operator"), body: JSON.stringify({ path: file, id: "2026-01-01T00-00-00-000Z__0123456789abcdef" }) }),
        ];
        for (const res of await Promise.all(asked)) expect([res.status, (await res.json()).error]).toEqual([409, "ENGINE_FOLDER"]);
        expect(readFileSync(at(...EPISODE, "notes.md"), "utf-8")).toBe("mine");
        expect(await fs.readdir(at("elsewhere"))).toEqual([]);
        await fs.rm(at("elsewhere"), { recursive: true });
      });

      it("neither lists nor changes what a tool at work is making", async () => {
        const making = `${toEpisode}.making/a1`;
        await fs.mkdir(at(...EPISODE, ".making", "a1"), { recursive: true });
        await fs.writeFile(at(...EPISODE, ".making", "a1", "clip.mp4"), "half");
        await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json("operator"), body: JSON.stringify({ path: `${making}/clip.mp4`, content: "" }) }), `${making}/clip.mp4`);
        for (const path of [`${toEpisode}.making`, making]) {
          await refused(await fetch(`${base}${prefix}/files?path=${encodeURIComponent(path)}&recursive=true`, { method: "DELETE", headers: auth() }));
        }
        const listed = await (await fetch(`${base}${prefix}/files?recursive=true&showIgnored=true`, { headers: auth() })).text();
        expect(listed).not.toContain(".making");
        expect(readFileSync(at(...EPISODE, ".making", "a1", "clip.mp4"), "utf-8")).toBe("half");
      });

      it("refuses an upload onto the journal, and writes none of the files sent with it", async () => {
        const form = new FormData();
        form.append("dir", `${toEpisode}journal`);
        form.append("file", new Blob(["fine"]), "other.txt");
        form.append("file", new Blob([""]), "events.jsonl");
        const res = await fetch(`${base}${prefix}/upload`, { method: "POST", headers: auth(), body: form });
        await refused(res, `${toEpisode}journal/events.jsonl`);
        await expect(fs.stat(at(...EPISODE, "journal", "other.txt"))).rejects.toThrow();
        untouched();
      });

      it("refuses a move of the journal, of its folder, and onto a record", async () => {
        const move = (from: string, to: string) => fetch(`${base}${prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from, to }) });
        await refused(await move(journal, `${toEpisode}old.jsonl`), journal);
        await refused(await move(`${toEpisode}journal`, `${toEpisode}old-journal`));
        await fs.rm(at(...EPISODE, "journal", "agent-session.jsonl"));
        await refused(await move(`${toEpisode}notes.md`, `${toEpisode}journal/agent-session.jsonl`));
        expect(readFileSync(at(...EPISODE, "notes.md"), "utf-8")).toBe("notes\n");
        // A folder moved so that a file of it lands on a record's place.
        await fs.mkdir(at(...EPISODE, "draft"), { recursive: true });
        await fs.writeFile(at(...EPISODE, "draft", "events.jsonl"), "");
        await refused(await move(`${toEpisode}draft`, `${toEpisode}x/journal`));
        await expect(fs.stat(at(...EPISODE, "x"))).rejects.toThrow();
        untouched();
      });

      it("refuses a delete of the journal, of its folder, and of the store of earlier contents", async () => {
        const del = (path: string, recursive = false) =>
          fetch(`${base}${prefix}/files?path=${encodeURIComponent(path)}${recursive ? "&recursive=true" : ""}`, { method: "DELETE", headers: auth() });
        await refused(await del(journal), journal);
        await refused(await del(`${toEpisode}journal`, true));
        await fs.mkdir(at(...EPISODE, ".revisions", "notes.md"), { recursive: true });
        await refused(await del(`${toEpisode}.revisions`, true));
        await expect(fs.stat(at(...EPISODE, ".revisions", "notes.md"))).resolves.toBeTruthy();
        untouched();
      });

      it("refuses a restore over the journal, whatever the id", async () => {
        const res = await fetch(`${base}${prefix}/revisions/restore`, { method: "POST", headers: json(), body: JSON.stringify({ path: journal, id: "anything" }) });
        await refused(res, journal);
        untouched();
      });

      it("still reads the journal", async () => {
        const res = await fetch(`${base}${prefix}/file/${journal}`, { headers: auth() });
        expect(res.status).toBe(200);
        expect((await res.json()).content).toBe(before.text);
      });

      it("removes or moves a link to the journal, or to its folder, and never what it leads to", async () => {
        const del = (path: string) => fetch(`${base}${prefix}/files?path=${encodeURIComponent(path)}&recursive=true`, { method: "DELETE", headers: auth() });
        const move = (from: string, to: string) => fetch(`${base}${prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from, to }) });
        await fs.symlink("journal", at(...EPISODE, "j"));
        await fs.symlink("journal/events.jsonl", at(...EPISODE, "events-link.jsonl"));
        expect((await move(`${toEpisode}j`, `${toEpisode}j2`)).status).toBe(200);
        expect((await fs.lstat(at(...EPISODE, "j2"))).isSymbolicLink()).toBe(true);
        expect((await del(`${toEpisode}j2`)).status).toBe(200);
        await expect(fs.lstat(at(...EPISODE, "j2"))).rejects.toThrow();
        expect((await move(`${toEpisode}events-link.jsonl`, `${toEpisode}renamed.jsonl`)).status).toBe(200);
        // Writing through it is still refused.
        await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: `${toEpisode}renamed.jsonl`, content: "" }) }));
        expect((await del(`${toEpisode}renamed.jsonl`)).status).toBe(200);
        await expect(fs.lstat(at(...EPISODE, "renamed.jsonl"))).rejects.toThrow();
        // The journal keeps every line it had (the episode's own routes say what they did after them).
        expect(journalState().text.startsWith(before.text)).toBe(true);
        expect(journalState().stages).toEqual(before.stages);
        expect((await fs.lstat(at(...EPISODE, "journal"))).isDirectory()).toBe(true);
      });

      it("refuses the journal reached through a link, to its folder or to the file", async () => {
        await fs.symlink("journal", at(...EPISODE, "j"));
        await fs.symlink("journal/events.jsonl", at(...EPISODE, "events-link.jsonl"));
        for (const path of [`${toEpisode}j/events.jsonl`, `${toEpisode}events-link.jsonl`]) {
          await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path, content: "" }) }), path);
        }
        untouched();
      });
    });
  }

  it("refuses the journal kept through a link by the name of where it is kept, at every level", async () => {
    await fs.mkdir(at(...EPISODE, "kept"));
    await fs.rename(journalFile(), at(...EPISODE, "kept", "lines.jsonl"));
    await fs.symlink("../kept/lines.jsonl", journalFile());
    for (const level of LEVEL_NAMES) {
      const { prefix, toEpisode } = LEVELS[level];
      const path = `${toEpisode}kept/lines.jsonl`;
      await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path, content: "" }) }), path);
      await refused(await fetch(`${base}${prefix}/files?path=${path}`, { method: "DELETE", headers: auth() }), path);
      await refused(await fetch(`${base}${prefix}/files?path=${toEpisode}kept&recursive=true`, { method: "DELETE", headers: auth() }));
      await refused(await fetch(`${base}${prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from: `${toEpisode}kept`, to: `${toEpisode}other` }) }));
    }
    untouched();
  });

  /** Asked with both credentials: a record of the engine's is nobody's. */
  const both = async (method: string, url: string, body?: unknown) => {
    for (const who of ["agent", "operator"] as const) {
      const res = await fetch(`${base}${url}`, { method, headers: body === undefined ? auth(who) : json(who), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect(res.status, `${who}: ${method} ${url} ${JSON.stringify(body)}`).toBe(403);
      await refused(res);
    }
  };
  const channel = LEVELS.channel.prefix;

  it("holds the journal at the end of a chain: no link of it, nor a folder that holds one, is taken away, and nothing is put in the place of one", async () => {
    await fs.mkdir(at("acme", "a"));
    await fs.mkdir(at("acme", "b"));
    await fs.rename(at(...EPISODE, "journal"), at("acme", "b", "end"));
    await fs.symlink(at("acme", "a", "middle"), at(...EPISODE, "journal"));
    await fs.symlink("../b/end", at("acme", "a", "middle"));
    for (const path of ["a/middle", "a", "b", "b/end", "b/end/events.jsonl", "series/s1/episodes/ep-01/journal"]) {
      await both("DELETE", `${channel}/files?path=${path}&recursive=true`);
      await both("POST", `${channel}/move`, { from: path, to: "elsewhere" });
    }
    await both("PUT", `${channel}/files`, { path: "b/end/events.jsonl", content: "" });
    untouched();
    // The middle gone by a person's own hand: no folder of anyone's takes its place.
    await fs.rm(at("acme", "a", "middle"));
    await fs.mkdir(at("acme", "mine"));
    await fs.writeFile(at("acme", "mine", "events.jsonl"), "{}\n");
    await fs.symlink(at("acme", "mine"), at("acme", "way"));
    await both("POST", `${channel}/move`, { from: "mine", to: "a/middle" });
    await both("POST", `${channel}/move`, { from: "way", to: "a/middle" });
    const beside = await fetch(`${base}${channel}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: "b/notes.md", content: "n" }) });
    expect(beside.status).toBe(200);
  });

  it("holds a journal that its episode keeps in the channel's folder, and that of an episode kept through a link", async () => {
    await fs.mkdir(at("acme", "lines"));
    await fs.rename(journalFile(), at("acme", "lines", "one.jsonl"));
    await fs.symlink(at("acme", "lines", "one.jsonl"), journalFile());
    await both("PUT", `${channel}/files`, { path: "lines/one.jsonl", content: "" });
    await both("PUT", `${channel}/file/lines/one.jsonl`, { content: "" });
    await fs.rename(at(...EPISODE), at("acme", "store"));
    await fs.symlink(at("acme", "store"), at(...EPISODE));
    await both("PUT", `${channel}/files`, { path: "lines/one.jsonl", content: "" });
    await both("PUT", `${channel}/files`, { path: "store/journal/events.jsonl", content: "" });
    await both("PUT", `${LEVELS.episode.prefix}/files`, { path: "journal/events.jsonl", content: "" });
    untouched();
  });

  it.each([
    ...["segments", "video", "audio", "loudness", "stills"].flatMap((kind) => [`.cache/remotion/${kind}`, `.cache/remotion-sections/${kind}`]), ".cut/sections", ".cut/pieces", ".cache/media/cut-pieces", ".cache/media/cut-journal", ".cut/scratch",
  ])("holds %s: no route of files makes, writes, moves, uploads, restores or deletes there, for an episode as for a film's units", async (folder) => {
    await fs.mkdir(at("tide", "scenes", "010"), { recursive: true });
    await fs.writeFile(at("tide", "film.yaml"), "title: Tide\n");
    await fs.mkdir(at("tide", "scenes", "010", "shots", "a"), { recursive: true });
    await fs.writeFile(at("tide", "scenes", "010", "scene.yaml"), "title: One\n");
    await fs.writeFile(at("tide", "scenes", "010", "shots", "a", "shot.yaml"), "title: A\n");
    try {
      for (const [prefix, unit] of [[LEVELS.episode.prefix, at(...EPISODE)], ["/api/channels/tide/series/010/episodes/_", at("tide", "scenes", "010")],
        ["/api/channels/tide/series/010/episodes/a", at("tide", "scenes", "010", "shots", "a")], ["/api/channels/tide/series/_/episodes/_", at("tide")]] as const) {
        const entry = `${folder}/${"a".repeat(64)}.mp4`;
        const fresh = `${folder}/${"b".repeat(64)}.mp4`;
        await fs.mkdir(join(unit, folder), { recursive: true });
        await fs.writeFile(join(unit, entry), "drawn");
        await fs.writeFile(join(unit, "mine.mp4"), "mine");
        for (const path of [entry, fresh]) {
          await both("PUT", `${prefix}/files`, { path, content: "x" });
          await both("PUT", `${prefix}/file/${path}`, { content: "x" });
          await both("POST", `${prefix}/files`, { path, kind: "file", content: "x" });
          await both("POST", `${prefix}/revisions/restore`, { path, id: "2026-01-01T00-00-00-000Z__0123456789abcdef" });
        }
        await both("POST", `${prefix}/move`, { from: "mine.mp4", to: fresh });
        // Onto what is there, a move is refused for any file.
        const onto = await fetch(`${base}${prefix}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "mine.mp4", to: entry }) });
        expect(onto.status).toBe(409);
        await both("POST", `${prefix}/move`, { from: entry, to: "taken.mp4" });
        await both("DELETE", `${prefix}/files?path=${entry}`);
        await both("DELETE", `${prefix}/files?path=${folder}&recursive=true`);
        for (let above = folder; above.includes("/");) {
          above = above.slice(0, above.lastIndexOf("/"));
          await both("DELETE", `${prefix}/files?path=${above}&recursive=true`);
          await both("POST", `${prefix}/move`, { from: above, to: "elsewhere" });
        }
        const form = new FormData();
        form.append("dir", folder);
        form.append("file", new Blob(["x"]), `${"b".repeat(64)}.mp4`);
        await refused(await fetch(`${base}${prefix}/upload`, { method: "POST", headers: auth(), body: form }));
        expect(await fs.readdir(join(unit, folder))).toEqual([`${"a".repeat(64)}.mp4`]);
        expect(await fs.readFile(join(unit, entry), "utf-8")).toBe("drawn");
        // A cut's are read through no link, whichever name on the way is one: where it would lead is nothing of the engine's.
        if (folder.startsWith(".cache/media/")) continue;
        // Kept through a link, it is held where it is.
        await fs.rename(join(unit, folder), join(unit, "kept"));
        await fs.symlink(join(unit, "kept"), join(unit, folder));
        await both("PUT", `${prefix}/files`, { path: `kept/${"b".repeat(64)}.mp4`, content: "x" });
        await both("DELETE", `${prefix}/files?path=kept&recursive=true`);
        if (!folder.startsWith(".cache/")) continue;
        // And where the folder it is in is the link.
        await fs.rm(join(unit, folder));
        await fs.rename(join(unit, "kept"), join(unit, folder));
        const [cache, kind] = [folder.slice(0, folder.lastIndexOf("/")), folder.slice(folder.lastIndexOf("/") + 1)];
        await fs.rename(join(unit, cache), join(unit, "cached"));
        await fs.symlink(join(unit, "cached"), join(unit, cache));
        await both("PUT", `${prefix}/files`, { path: `cached/${kind}/${"b".repeat(64)}.mp4`, content: "x" });
      }
    } finally {
      await fs.rm(at("tide"), { recursive: true, force: true });
    }
  });

  it("puts no link on the way to what is kept of a render, by a move of it, of a folder that has it, or back from the history", async () => {
    const { prefix } = LEVELS.episode;
    const empty = at(...EPISODE, "empty");
    await fs.mkdir(empty, { recursive: true });
    const aside = at(...EPISODE, "aside");
    for (const place of [".cache", ".cache/remotion", ".cache/remotion-sections"]) {
      await fs.symlink(empty, aside);
      await both("POST", `${prefix}/move`, { from: "aside", to: place });
      expect(await fs.readlink(aside)).toBe(empty);
      await fs.rm(aside);
    }
    await fs.mkdir(aside);
    await fs.symlink(empty, join(aside, "remotion"));
    await both("POST", `${prefix}/move`, { from: "aside", to: ".cache" });
    // One that is there goes, and does not come back.
    await fs.symlink(empty, at(...EPISODE, ".cache"));
    const gone = await fetch(`${base}${prefix}/files?path=.cache`, { method: "DELETE", headers: auth("operator") });
    expect([gone.status, await gone.text()]).toEqual([200, expect.any(String)]);
    const kept = await (await fetch(`${base}${prefix}/revisions?path=.cache`, { headers: auth() })).json();
    for (const { id } of [...(kept.revisions ?? []), { id: "2026-01-01T00-00-00-000Z__0123456789abcdef" }]) {
      const back = await fetch(`${base}${prefix}/revisions/restore`, { method: "POST", headers: json("operator"), body: JSON.stringify({ path: ".cache", id }) });
      expect(back.status).toBeGreaterThanOrEqual(400);
    }
    await expect(fs.lstat(at(...EPISODE, ".cache"))).rejects.toThrow();
    expect(await fs.readdir(empty)).toEqual([]);
  });

  it("the agent makes no unit whose cache is a link, by however many moves; a person moves theirs whole", async () => {
    const move = async (who: "agent" | "operator", from: string, to: string) => {
      const res = await fetch(`${base}${LEVELS.channel.prefix}/move`, { method: "POST", headers: json(who), body: JSON.stringify({ from, to }) });
      return [res.status, (await res.json()).details?.record];
    };
    const link = async () => { await fs.mkdir(at("acme", "empty"), { recursive: true }); await fs.symlink(at("acme", "empty"), at("acme", "a-link")); };
    const refusal = [403, "render-cache"];
    // An episode set aside, a link put in it, and the episode put back.
    await link();
    expect((await move("operator", "series/s1/episodes/ep-01", "aside"))[0]).toBe(200);
    expect((await move("agent", "a-link", "aside/.cache/remotion"))[0]).toBe(200);
    expect(await move("agent", "aside", "series/s1/episodes/ep-01")).toEqual(refusal);
    expect(await move("agent", "aside", "series/s1/episodes/ep-02")).toEqual(refusal);
    // By a folder that is a series, with an episode in it.
    expect((await move("operator", "aside", "made/episodes/ep-03"))[0]).toBe(200);
    expect(await move("agent", "made", "series/s2")).toEqual(refusal);
    // A person may keep a cache on another disk, and move what has it.
    expect((await move("operator", "made/episodes/ep-03", "series/s1/episodes/ep-01"))[0]).toBe(200);
    expect((await move("operator", "series/s1/episodes/ep-01", "series/s1/episodes/ep-04"))[0]).toBe(200);
    expect(await move("agent", "series/s1/episodes/ep-04", "series/s1/episodes/ep-05")).toEqual(refusal);
    expect((await move("agent", "series/s1/episodes/ep-04/notes.md", "series/s1/episodes/ep-04/other.md"))[0]).toBe(200);
  });

  it("of a unit that has a folder of the engine's through a link, the agent renames one whose link is a cut's, whose render looks for itself, and none whose link is an episode's renders'", async () => {
    const rename = async (who: "agent" | "operator") => {
      const res = await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json(who), body: JSON.stringify({ from: "episodes/ep-08", to: "episodes/ep-09" }) });
      return [res.status, (await res.json()).details?.record];
    };
    const place = (name: string) => at("acme", "series", "s1", "episodes", "ep-08", name);
    for (const [name, answer] of [
      [".cut/pieces", [200, undefined]], [".cache/media/cut-pieces", [200, undefined]], [".cache/media", [200, undefined]],
      [".cache/remotion", [403, "render-cache"]], [".cache/remotion/video", [403, "render-cache"]], [".cache/remotion-sections", [403, "render-cache"]],
    ] as const) {
      for (const unit of ["ep-08", "ep-09"]) await fs.rm(at("acme", "series", "s1", "episodes", unit), { recursive: true, force: true });
      await fs.mkdir(at("acme", "empty"), { recursive: true });
      await fs.mkdir(dirname(place(name)), { recursive: true });
      await fs.symlink(at("acme", "empty"), place(name));
      expect(await rename("agent"), name).toEqual(answer);
      if (answer[0] !== 200) expect((await rename("operator"))[0], name).toBe(200);
    }
  });

  it("the agent puts no file where a render keeps its folders; a person may, and the folders that are there are nobody's to replace", async () => {
    const { prefix } = LEVELS.episode;
    const send = (who: "agent" | "operator", method: string, url: string, body: object) => fetch(`${base}${prefix}${url}`, { method, headers: json(who), body: JSON.stringify(body) });
    const refused403 = async (res: Response) => { expect([res.status, (await res.json()).details?.record]).toEqual([403, "render-cache"]); };
    for (const place of [".cache", ".cache/remotion", ".cache/remotion-sections"]) {
      await refused403(await send("agent", "PUT", "/files", { path: place, content: "x" }));
      await refused403(await send("agent", "POST", "/files", { path: place, kind: "file", content: "x" }));
      await refused403(await send("agent", "POST", "/move", { from: "notes.md", to: place }));
    }
    const form = new FormData();
    form.append("dir", ".cache");
    form.append("file", new Blob(["x"]), "remotion");
    await refused403(await fetch(`${base}${prefix}/upload`, { method: "POST", headers: auth("agent"), body: form }));
    expect((await send("agent", "PUT", "/files", { path: ".cache/other", content: "x" })).status).toBe(200);
    expect((await send("agent", "POST", "/files", { path: ".cache/remotion-sections", kind: "directory" })).status).toBeLessThan(300);
    expect((await send("operator", "PUT", "/files", { path: ".cache/remotion", content: "x" })).status).toBe(200);
    // Theirs goes as any file.
    expect((await fetch(`${base}${prefix}/files?path=.cache/remotion`, { method: "DELETE", headers: auth("operator") })).status).toBe(200);
  });

  it("nor does a folder the agent moves bring one there, at an episode, a film, a scene and a shot; what is no such file comes with it", async () => {
    const units = [["episode", EPISODE, LEVELS.episode.prefix], ["film", ["tide"], "/api/channels/tide/series/_/episodes/_"], ["scene", ["tide", "scenes", "010"], "/api/channels/tide/series/010/episodes/_"], ["shot", ["tide", "scenes", "010", "shots", "a"], "/api/channels/tide/series/010/episodes/a"]] as const;
    const move = async (who: "agent" | "operator", prefix: string, from: string, to: string) => {
      const res = await fetch(`${base}${prefix}/move`, { method: "POST", headers: json(who), body: JSON.stringify({ from, to }) });
      return [res.status, (await res.json()).details];
    };
    try {
      await fs.mkdir(at("tide", "scenes", "010", "shots", "a"), { recursive: true });
      await fs.writeFile(at("tide", "film.yaml"), "title: Tide\n");
      for (const [level, parts, prefix] of units) {
        const unit = at(...parts);
        const fresh = async (files: string[]) => {
          for (const name of ["bag", "bag2", ".cache", ".cut", "kept"]) await fs.rm(join(unit, name), { recursive: true, force: true });
          await fs.mkdir(join(unit, "bag"), { recursive: true });
          for (const name of files) {
            await fs.mkdir(join(unit, name, ".."), { recursive: true });
            await fs.writeFile(join(unit, name), "mine");
          }
        };
        for (const name of ["remotion", "remotion-sections", "Remotion", "remotion."]) {
          await fresh([`bag/${name}`, "bag/notes.txt"]);
          expect(await move("agent", prefix, "bag", ".cache"), `${level}: ${name}`).toEqual([403, expect.objectContaining({ record: "render-cache", path: `.cache/${name}` })]);
          expect((await fs.readdir(join(unit, "bag"))).sort()).toEqual([name, "notes.txt"].sort());
          await expect(fs.lstat(join(unit, ".cache"))).rejects.toThrow();
        }
        // A person has a use for the name; and a folder that has none of them is anyone's.
        expect((await move("operator", prefix, "bag", ".cache"))[0]).toBe(200);
        await fresh(["bag/notes.txt", "bag/remotion/notes.txt"]);
        expect((await move("agent", prefix, "bag", ".cache"))[0]).toBe(200);
        // One that is not of this unit yet is no other thing.
        await fresh(["bag/remotion"]);
        expect((await move("agent", prefix, "bag", "bag2/.cache"))[0]).toBe(403);
        for (const name of ["sections", "history"]) {
          await fresh([`bag/${name}`]);
          expect((await move("agent", prefix, "bag", ".cut"))[0], `${level}: .cut/${name}`).toBe(403);
        }
      }
    } finally {
      await fs.rm(at("tide"), { recursive: true, force: true });
    }
  });

  it("the agent puts no file where a link of a unit's cache leads, by itself or in a folder", async () => {
    const { prefix } = LEVELS.episode;
    const unit = at(...EPISODE);
    await fs.mkdir(join(unit, ".cache"), { recursive: true });
    await fs.symlink(join(unit, "kept", "rem"), join(unit, ".cache", "remotion"));
    const post = (who: "agent" | "operator", method: string, url: string, body: object) => fetch(`${base}${prefix}${url}`, { method, headers: json(who), body: JSON.stringify(body) });
    const [written, moved] = [await post("agent", "PUT", "/files", { path: "kept/rem", content: "x" }), await post("agent", "POST", "/move", { from: "notes.md", to: "kept/rem" })];
    await fs.mkdir(join(unit, "bag"));
    await fs.writeFile(join(unit, "bag", "rem"), "x");
    const brought = await post("agent", "POST", "/move", { from: "bag", to: "kept" });
    for (const res of [written, moved, brought]) expect([res.status, (await res.json()).details?.record]).toEqual([403, "render-cache"]);
    await expect(fs.lstat(join(unit, "kept"))).rejects.toThrow();
    expect((await post("agent", "PUT", "/files", { path: "kept-too/rem", content: "x" })).status).toBe(200);
  });

  it("lets an episode with what its renders keep be moved, and go, whole", async () => {
    await fs.mkdir(at(...EPISODE, ".cache", "remotion", "segments"), { recursive: true });
    await fs.writeFile(at(...EPISODE, ".cache", "remotion", "segments", "a.mp4"), "drawn");
    const moved = await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "episodes/ep-01", to: "episodes/ep-02" }) });
    expect(moved.status).toBe(200);
    expect(readFileSync(at(...SERIES, "episodes", "ep-02", ".cache", "remotion", "segments", "a.mp4"), "utf-8")).toBe("drawn");
    const gone = await fetch(`${base}${LEVELS.series.prefix}/files?path=episodes/ep-02&recursive=true`, { method: "DELETE", headers: { ...auth("operator") } });
    expect(gone.status).toBe(200);
  });

  it("holds the engine's folders kept through a link: a step, a turn, a signed reference, by their own names and by where they are", async () => {
    await fs.rename(at(...EPISODE, "journal"), at(...EPISODE, "kept"));
    await fs.symlink("kept", at(...EPISODE, "journal"));
    await fs.mkdir(at(...EPISODE, "kept", "steps"));
    for (const folder of ["journal", "kept"]) {
      for (const path of ["steps/y.json", "turns/t.json"]) await both("PUT", `${LEVELS.episode.prefix}/files`, { path: `${folder}/${path}`, content: "{}" });
    }
    await both("DELETE", `${LEVELS.episode.prefix}/files?path=journal`);
    await both("DELETE", `${LEVELS.episode.prefix}/files?path=kept/steps&recursive=true`);
    await fs.writeFile(at(...EPISODE, "one.json"), "{}");
    await both("POST", `${LEVELS.episode.prefix}/move`, { from: "one.json", to: "kept/steps/one.json" });
    await fs.rename(at(...SERIES, "templates"), at(...SERIES, "looks"));
    await fs.symlink("looks", at(...SERIES, "templates"));
    for (const folder of ["templates", "looks"]) {
      await both("PUT", `${LEVELS.series.prefix}/files`, { path: `${folder}/look/references/first.json`, content: "{}" });
      await both("PUT", `${LEVELS.series.prefix}/files`, { path: `${folder}/look/references/second.json`, content: "{}" });
    }
    await both("DELETE", `${LEVELS.series.prefix}/files?path=templates`);
    await both("DELETE", `${LEVELS.series.prefix}/files?path=looks/look&recursive=true`);
    untouched();
    // The rest of those folders is the unit's.
    const notes = await fetch(`${base}${LEVELS.episode.prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: "kept/notes.md", content: "n" }) });
    expect(notes.status).toBe(200);
  });

  it("keeps an episode whose journal is kept through a link where episodes are, and one that is itself a link", async () => {
    await fs.rename(at(...EPISODE, "journal"), at(...EPISODE, "kept"));
    await fs.symlink("kept", at(...EPISODE, "journal"));
    await both("POST", `${channel}/move`, { from: "series/s1/episodes/ep-01", to: "work" });
    await both("POST", `${LEVELS.series.prefix}/move`, { from: "episodes", to: "aside" });
    await fs.rename(at(...EPISODE), at("acme", "store"));
    await fs.symlink(at("acme", "store"), at(...EPISODE));
    await both("POST", `${channel}/move`, { from: "series/s1/episodes/ep-01", to: "work" });
    await both("POST", `${channel}/move`, { from: "store", to: "work" });
    // Said to a person: who reads what through it, and what to do.
    const said = await (await fetch(`${base}${channel}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "store", to: "work" }) })).json();
    expect(said.message).toContain("acme/series/s1/episodes/ep-01 reads through a link as a unit's journal");
    expect(said.message).toContain("change that link first");
    // One with its journal in it is anyone's to set aside, as ever: its journal is known there too.
    untouched();
  });

  it("no film.yaml is made in a channel where an episode keeps its journal through a link, by anyone", async () => {
    await fs.rename(at(...EPISODE, "journal"), at("acme", "kept"));
    await fs.symlink("../../../../kept", at(...EPISODE, "journal"));
    await both("PUT", `${channel}/files`, { path: "kept/events.jsonl", content: "" });
    for (const who of ["agent", "operator"] as const) {
      for (const [method, body] of [["PUT", { path: "film.yaml", content: "" }], ["POST", { path: "film.yaml", kind: "directory" }], ["POST", { path: "film.yaml/x", content: "" }]] as const) {
        const res = await fetch(`${base}${channel}/files`, { method, headers: json(who), body: JSON.stringify(body) });
        expect(res.status, `${who}: ${method} ${JSON.stringify(body)}: ${await res.text()}`).toBe(403);
      }
    }
    await both("PUT", `${channel}/files`, { path: "kept/events.jsonl", content: "" });
  });

  it("holds a signed reference of a template that is not there yet, where a series keeps its templates through a link, to nothing too", async () => {
    await fs.mkdir(at("acme", "tpl"), { recursive: true });
    await fs.rm(at("acme", "series", "s1", "templates"), { recursive: true, force: true });
    await fs.symlink("../../tpl", at("acme", "series", "s1", "templates"));
    const own = "series/s1/templates/new2/references/r.json";
    await both("PUT", `${channel}/files`, { path: "tpl/new/references/r.json", content: "{}" });
    await both("PUT", `${channel}/files`, { path: own, content: "{}" });
    await both("POST", `${channel}/files`, { path: "tpl/new/references/r.json", content: "{}" });
    // By a move too, of the file or of a folder; and none of it is what a template holds beside.
    for (const [path, content] of [["mine/r.json", "{}"], ["tpl/new/notes.md", "x"], ["tpl/new/references/notes.md", "x"], ["tpl/r.json", "{}"]] as const) {
      expect((await fetch(`${base}${channel}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path, content }) })).status, path).toBe(200);
    }
    await both("POST", `${channel}/move`, { from: "mine/r.json", to: "tpl/other/references/r.json" });
    await both("POST", `${channel}/move`, { from: "mine", to: "tpl/other/references" });
    await fs.rm(at("acme", "tpl"), { recursive: true });
    await both("PUT", `${channel}/files`, { path: "tpl/new/references/r.json", content: "{}" });
    await both("PUT", `${channel}/files`, { path: own, content: "{}" });
  });

  it("sets an episode aside whose records are its own, which are held there as well", async () => {
    const aside = await fetch(`${base}${channel}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "series/s1/episodes/ep-01", to: "work" }) });
    expect(aside.status, await aside.text()).toBe(200);
    await both("PUT", `${channel}/files`, { path: "work/journal/events.jsonl", content: "" });
  });

  it("holds the library's proven pairings kept through a link into a channel", async () => {
    await fs.mkdir(at("acme", "proven"));
    await fs.symlink("acme/proven", at(".pairings"));
    try {
      await both("PUT", `${channel}/files`, { path: "proven/one.json", content: "{}" });
      await both("DELETE", `${channel}/files?path=proven&recursive=true`);
    } finally {
      await fs.rm(at(".pairings"));
    }
  });

  it("lets an episode with links of its own be renamed, and one kept through a link go whole", async () => {
    await fs.rename(at(...EPISODE, "journal"), at(...EPISODE, "kept"));
    await fs.symlink("kept", at(...EPISODE, "journal"));
    const move = await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "episodes/ep-01", to: "episodes/ep-02" }) });
    expect(move.status, await move.text()).toBe(200);
    expect(readFileSync(at(...SERIES, "episodes", "ep-02", "journal", "events.jsonl"), "utf-8")).toBe(before.text);
    await fs.rename(at(...SERIES, "episodes", "ep-02"), at("acme", "store"));
    await fs.symlink(at("acme", "store"), at(...SERIES, "episodes", "ep-02"));
    const away = `${base}${channel}/files?path=series/s1/episodes/ep-02`;
    await refused(await fetch(away, { method: "DELETE", headers: auth() }));
    const link = await fetch(away, { method: "DELETE", headers: auth("operator") });
    expect(link.status, await link.text()).toBe(200);
    expect(readFileSync(at("acme", "store", "kept", "events.jsonl"), "utf-8")).toBe(before.text);
  });

  it("lets a person have a unit's folder travel or go whole, its journal unchanged with it (ADR-0073, ADR-0141)", async () => {
    const move = await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json("operator"), body: JSON.stringify({ from: "episodes/ep-01", to: "episodes/ep-02" }) });
    expect(move.status).toBe(200);
    expect(readFileSync(at(...SERIES, "episodes", "ep-02", "journal", "events.jsonl"), "utf-8")).toBe(before.text);
    // But not a folder that holds a unit's journal without the unit.
    await fs.mkdir(at(...SERIES, "episodes", "ep-02", "kept"));
    const into = await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from: "episodes/ep-02/journal", to: "episodes/ep-02/kept/journal" }) });
    await refused(into);
    const del = await fetch(`${base}${LEVELS.series.prefix}/files?path=episodes/ep-02&recursive=true`, { method: "DELETE", headers: auth("operator") });
    expect(del.status).toBe(200);
  });

  it("refuses a series' signed reference to the series' and the channel's routes", async () => {
    for (const [prefix, path] of [[LEVELS.series.prefix, "templates/look/references/first.json"], [LEVELS.channel.prefix, "series/s1/templates/look/references/first.json"]] as const) {
      await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path, content: "{}" }) }), path);
      await refused(await fetch(`${base}${prefix}/files?path=${encodeURIComponent(path)}`, { method: "DELETE", headers: auth() }), path);
    }
    expect(readFileSync(at(...SERIES, "templates", "look", "references", "first.json"), "utf-8")).toBe("{\"signed\":true}\n");
  });

  it("leaves what else is in the journal's folder to a person, and not to the agent", async () => {
    await refused(await fetch(`${base}${LEVELS.episode.prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: "journal/notes.md", content: "its" }) }), "journal/notes.md");
    const res = await fetch(`${base}${LEVELS.episode.prefix}/files`, { method: "PUT", headers: json("operator"), body: JSON.stringify({ path: "journal/notes.md", content: "mine" }) });
    expect(res.status).toBe(200);
    expect(readFileSync(at(...EPISODE, "journal", "notes.md"), "utf-8")).toBe("mine");
    // The write is said in the journal (ADR-0070); its stage reads as before.
    expect(journalState().stages).toEqual(before.stages);
  });
});
