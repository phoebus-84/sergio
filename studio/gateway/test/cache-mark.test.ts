// The mark that says that what is kept of an episode's renders is the engine's
// (ADR-0117) is a file of the unit's `.locks/`: no route of the files of any
// level brings it, writes over it, moves it or takes it away, for the agent's
// credential nor for a person's. A unit moved takes it along.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE_MARK_PATH, isCacheMarked, markCache } from "@studio/contracts/src/cache-mark.mjs";
import { recordRevision } from "@studio/contracts/src/file-revisions.mjs";
import { buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const UNITS = {
  episode: ["acme/series/s1/episodes/ep-01", "/api/channels/acme/series/s1/episodes/ep-01"],
  film: ["tide", "/api/channels/tide/series/_/episodes/_"],
  scene: ["tide/scenes/010-shore", "/api/channels/tide/series/010-shore/episodes/_"],
  shot: ["tide/scenes/010-shore/shots/010-wide", "/api/channels/tide/series/010-shore/episodes/010-wide"],
} as const;

describe("the mark of what is kept of an episode's renders, at the file routes", () => {
  let gateway: GatewayInstance;
  let base: string, root: string, keys: string;
  const tokens = { agent: "", person: "" };
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-cache-mark-"));
    keys = mkdtempSync(join(tmpdir(), "gw-cache-mark-keys-"));
    const config = loadConfig();
    Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.logging.level = "error";
    tokens.agent = resolveToken(config.token);
    gateway = await createGateway(config, tokens.agent);
    tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
    base = await gateway.start();
  });
  afterAll(async () => {
    await gateway?.stop();
    for (const dir of [root, keys]) rmSync(dir, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });
  beforeEach(() => {
    for (const name of ["acme", "tide"]) rmSync(join(root, name), { recursive: true, force: true });
    for (const [dir] of Object.values(UNITS)) mkdirSync(join(root, dir, "journal"), { recursive: true });
    writeFileSync(join(root, "tide", "film.yaml"), "title: Tide\n");
    writeFileSync(join(root, UNITS.scene[0], "scene.md"), "Shore\n");
    writeFileSync(join(root, UNITS.shot[0], "shot.md"), "Wide\n");
  });

  const asks = (who: keyof typeof tokens, api: string) => {
    const authorization = `Bearer ${tokens[who]}`;
    const send = (method: string, path: string, body?: object) => fetch(`${base}${api}${path}`, { method, headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const upload = (dir: string, name: string) => {
      const form = new FormData();
      form.append("dir", dir);
      form.append("file", new Blob(["{}"]), name);
      return fetch(`${base}${api}/upload`, { method: "POST", headers: { authorization }, body: form });
    };
    return { send, upload };
  };

  for (const [level, [place, api]] of Object.entries(UNITS)) {
    for (const who of ["agent", "person"] as const) {
      it(`${who === "agent" ? "the agent" : "a person"} neither brings one into a ${level}, nor changes the one there`, async () => {
        const dir = join(root, place);
        const { send, upload } = asks(who, api);
        const like = JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "RenderCacheMark", guard: 1 });
        mkdirSync(join(dir, "bag"));
        writeFileSync(join(dir, "bag", "render-cache.json"), like);
        writeFileSync(join(dir, "mine.json"), like);
        for (const marked of [false, true]) {
          if (marked) await markCache(root, dir);
          else mkdirSync(join(dir, ".locks"));
          symlinkSync(join(dir, ".locks"), join(dir, `led-${marked}`));
          const text = marked ? readFileSync(join(dir, CACHE_MARK_PATH), "utf-8") : null;
          const doors: [string, () => Promise<Response>][] = [
            ["written", () => send("PUT", "/files", { path: CACHE_MARK_PATH, content: like })],
            ["written through a link", () => send("PUT", "/files", { path: `led-${marked}/render-cache.json`, content: like })],
            ["made", () => send("POST", "/files", { path: CACHE_MARK_PATH, kind: "file" })],
            ["made as a folder", () => send("POST", "/files", { path: CACHE_MARK_PATH, kind: "directory" })],
            ["uploaded", () => upload(".locks", "render-cache.json")],
            ["moved there", () => send("POST", "/move", { from: "mine.json", to: CACHE_MARK_PATH })],
            ["moved there with its folder", () => send("POST", "/move", { from: "bag", to: ".locks" })],
            ["moved away", () => send("POST", "/move", { from: CACHE_MARK_PATH, to: "out.json" })],
            ["moved away with its folder", () => send("POST", "/move", { from: ".locks", to: "out" })],
            ["deleted", () => send("DELETE", `/files?path=${CACHE_MARK_PATH}`)],
            ["deleted with its folder", () => send("DELETE", "/files?path=.locks")],
            ["restored", () => send("POST", "/revisions/restore", { path: CACHE_MARK_PATH, id: "2026-01-01T00-00-00-000Z__0123456789abcdef" })],
          ];
          for (const [how, ask] of doors) {
            const { status } = await ask();
            expect(status, `${how}: ${status}`).toBeGreaterThanOrEqual(400);
            expect(status, `${how}: ${status}`).toBeLessThan(500);
            expect(await isCacheMarked(dir), how).toBe(marked);
            if (text !== null) expect(readFileSync(join(dir, CACHE_MARK_PATH), "utf-8"), how).toBe(text);
          }
        }
      });
    }
  }

  it("a unit renamed by its channel's route takes its mark along; one made there has none", async () => {
    await markCache(root, join(root, UNITS.episode[0]));
    const { send } = asks("person", "/api/channels/acme");
    expect((await send("POST", "/move", { from: "series/s1/episodes/ep-01", to: "series/s1/episodes/ep-02" })).status).toBe(200);
    expect(await isCacheMarked(join(root, "acme/series/s1/episodes/ep-02"))).toBe(true);
    expect((await send("PUT", "/files", { path: `series/s1/episodes/ep-03/${CACHE_MARK_PATH}`, content: "{}" })).status).toBe(403);
    renameSync(join(root, "acme/series/s1/episodes/ep-02"), join(root, "acme/aside"));
    renameSync(join(root, "acme/aside"), join(root, UNITS.episode[0]));
    expect(await isCacheMarked(join(root, UNITS.episode[0]))).toBe(true);
  });

  // What stands in a level's own journal, or in the record of a step it was stopped in, is believed for the level's files alone.
  for (const [level, [place, api, episodes]] of Object.entries({
    series: ["acme/series/s1", "/api/channels/acme/series/s1", "episodes"],
    channel: ["acme", "/api/channels/acme", "series/s1/episodes"],
  } as const)) {
    it(`no step undone or finished at a ${level}'s address puts a mark, a render kept or a section's record in an episode, one set aside included`, async () => {
      const dir = join(root, place);
      const { send } = asks("person", api);
      mkdirSync(join(dir, "journal"), { recursive: true });
      mkdirSync(join(dir, episodes, "_old"), { recursive: true });
      let n = 0;
      const step = async (path: string) => {
        const id = `run_01KCAW2Q000000000000000${String(n += 1).padStart(3, "0")}`;
        writeFileSync(join(dir, "held"), `{"n":${n}}`);
        const kept = (await recordRevision([{ levelDir: dir, key: path }], join(dir, "held")))!;
        const steps = join(dir, "journal", "steps");
        mkdirSync(steps, { recursive: true });
        const name = createHash("sha256").update(id).digest("hex").slice(0, 32);
        return {
          undone: async () => {
            const ref = { channel: "acme", series: level === "series" ? "s1" : "_", episode: "_" };
            const event = buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, correlationId: id, data: { change: "deleted", path, kind: "file", previous: kept.id, origin: "human" } });
            writeFileSync(join(dir, "journal", "events.jsonl"), `${JSON.stringify(event)}\n`);
            return send("POST", "/generations/undo", { step: id });
          },
          finished: async () => {
            writeFileSync(join(steps, `${name}.json`), JSON.stringify({
              step: id, what: "undo", unit: null, origin: "human", writer: "gateway", lines: [], at: "2026-01-01T00:00:00.000Z", owner: "1@nowhere",
              files: [{ path, from: null, to: kept.revision, previous: null, restored: kept.id, mode: null, content: null }],
            }));
            const answer = await send("POST", "/generations/finish", { step: id });
            rmSync(steps, { recursive: true });
            return answer;
          },
        };
      };
      // A file of the level's own is put back both ways: so what is refused below is, for where it is.
      for (const how of ["undone", "finished"] as const) {
        expect((await (await step(`${how}.md`))[how]()).status, how).toBe(200);
        expect(existsSync(join(dir, `${how}.md`)), how).toBe(true);
      }
      for (const episode of ["ep-01", "_old"]) {
        for (const at of [CACHE_MARK_PATH, ".cache/remotion/segments/x.mp4", ".cache/remotion-sections/stills/x.png", ".cut/sections/opening~0123456789abcdef.json"]) {
          for (const how of ["undone", "finished"] as const) {
            const path = `${episodes}/${episode}/${at}`;
            const { status } = await (await step(path))[how]();
            expect(status, `${path} ${how}`).toBeGreaterThanOrEqual(400);
            expect(status, `${path} ${how}`).toBeLessThan(500);
            expect(existsSync(join(dir, path)), `${path} ${how}`).toBe(false);
          }
        }
      }
    });
  }
});
