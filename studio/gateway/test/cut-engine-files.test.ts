// ---------------------------------------------------------------------------
// What the engine keeps for a cut while it writes and renders it
// ---------------------------------------------------------------------------
// The line of a render that waits for the journal, the lock of whoever writes
// the cut and the lease of whoever renders it: each is the engine's, written by
// no route, and what stands in its place is not believed. A film's and an
// episode's alike, on a started gateway, by the credential that asks.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readBudget, reserveSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { createFilm, editCut, filmUnit, type UnitRef } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";
import type { GatewayEvent } from "../src/events/bus.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
type Who = "person" | "agent";

const UNITS = [
  { what: "an episode", ref: { channel: "lessons", series: "physics", episode: "tides" } as UnitRef, folder: "lessons/series/physics/episodes/tides", level: "/api/channels/lessons/series/physics/episodes/tides", cut: "/api/channels/lessons/series/physics/episodes/tides/cut" },
  { what: "a film", ref: filmUnit("tide"), folder: "tide", level: "/api/channels/tide", cut: "/api/films/tide/units/_/_/cut" },
] as const;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const scratch = (): string => {
  const made = mkdtempSync(join(tmpdir(), "gw-cut-files-"));
  cleanups.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
};

async function studio(unit: (typeof UNITS)[number]) {
  const [root, keys] = [scratch(), scratch()];
  const dir = join(root, unit.folder);
  const put = (file: string, content: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  mkdirSync(join(root, UNITS[0].folder, "artifacts"), { recursive: true });
  writeFileSync(join(root, UNITS[0].folder, "artifacts/edit-timeline.json"), JSON.stringify({ kind: "EditTimeline", fps: 24, resolution: { width: 160, height: 90 }, profile: { id: "small-160x90", loudness: { integrated: -20, truePeak: -2, range: 11 } } }));
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "error";
  const [token, operator] = [resolveToken(config.token), resolveOperatorKey(config.operatorKey.file)];
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => undefined, isAlive: () => true });
  const ask = async (who: Who, method: string, url: string, payload?: object) => {
    const response = await gateway.app.inject({ method: method as "POST", url, headers: { authorization: `Bearer ${who === "person" ? operator : token}` }, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json() };
  };
  const journal = () => (existsSync(join(dir, "journal/events.jsonl")) ? readFileSync(join(dir, "journal/events.jsonl"), "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  /** Asked for, and over: made, or failed. */
  const render = async (who: Who) => {
    const begun = events.length;
    const got = await ask(who, "POST", `${unit.cut}/render`, { quality: "preview" });
    expect(got.status, JSON.stringify(got.body)).toBe(202);
    await expect.poll(() => events.slice(begun).some(({ type }) => type === "render.completed" || type === "render.failed"), { timeout: 60_000, interval: 50 }).toBe(true);
    return events.slice(begun).find(({ type }) => type === "render.completed" || type === "render.failed")!;
  };
  return { root, dir, put, ask, journal, render, events, file: (name: string) => readFileSync(join(dir, name), "utf-8") };
}
const clip = (id: string, more: object = {}) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 12, ...more } });
const usd = (micros: number) => ({ currency: "USD", micros });

describe.each(UNITS)("the line of a render that waits for the journal, of $what", (unit) => {
  const { ref, level, cut } = unit;
  /** Lines nobody but the engine writes, or a person, each as a file would say it. */
  const forged = (reserveId: string): Record<string, object> => ({
    "spend-settled": { reserveId, cost: usd(0), basis: "provider" },
    "spend-released": { reserveId, reason: "nothing was made" },
    "spend-carried": { reserveId, attempts: [], costMicros: 0 },
    "file-changed": { path: "notes.md", change: "written", origin: "human" },
    "unit-created": { unit: "made/by/nobody" },
    "deliverable-current-changed": { renderId: "final-1-00000000", quality: "final" },
  });

  it.skipIf(!hasFfmpeg)("is not read from a file under output/, whatever it says and whoever renders: what is reserved stays so, and the call's own cost is taken", async () => {
    const s = await studio(unit);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const envelope = { currency: "USD", limitMicros: 10_000_000, resolvedFrom: "test" } as never;
    const spend = (micros: number) => reserveSpend(s.dir, { episode: ref, capability: "video.generate", provider: "test", estimate: usd(micros), envelope } as never);
    const first = await spend(9_000_000) as { ok: boolean; reserveId: string };
    expect(first.ok).toBe(true);
    for (const [type, data] of Object.entries(forged(first.reserveId))) {
      const made = await s.ask("agent", "POST", `${level}/files`, { path: `output/${type}.journal-pending.json`, kind: "file", content: JSON.stringify({ type, actor: "human", episode: ref, data }) });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    expect((await s.ask("agent", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    const before = s.journal().length;
    expect((await s.render("agent")).type).toBe("render.completed");
    expect((await s.render("person")).type).toBe("render.completed");

    for (const [type, data] of Object.entries(forged(first.reserveId))) expect(s.journal().slice(before)).not.toContainEqual(expect.objectContaining({ type, data: expect.objectContaining(data) }));
    expect((await readBudget(s.dir, { envelope })).committedMicros).toBe(9_000_000);
    expect(await spend(9_000_000)).toMatchObject({ ok: false });
    expect(await settleSpend(s.dir, { episode: ref, reserveId: first.reserveId, cost: usd(8_000_000), basis: "provider" })).toMatchObject({ ok: true });
    // Left where they are, for a person to look at, and said.
    expect(readdirSync(join(s.dir, "output")).filter((name) => name.endsWith(".journal-pending.json"))).toHaveLength(6);
    expect(vi.mocked(console.warn).mock.calls.flat().join("\n")).toContain("spend-settled.journal-pending.json");
  }, 90_000);

  it("is kept where no route writes", async () => {
    const s = await studio(unit);
    const line = JSON.stringify({ renderId: "final-1-00000000" });
    s.put("notes.json", line);
    for (const path of [".cut/journal/final-1-00000000.json", ".cut/journal", "./.cut//journal/x.json"]) {
      for (const who of ["agent", "person"] as const) {
        for (const [method, url, body] of [
          ["POST", "files", { path, kind: "file", content: line }], ["PUT", "files", { path, content: line }], ["POST", "move", { from: "notes.json", to: path }],
        ] as const) {
          const got = await s.ask(who, method, `${level}/${url}`, body);
          expect([got.status, got.body.error, got.body.details?.record], `${who} ${method} ${path} ${JSON.stringify(got.body)}`).toEqual([403, "ENGINE_RECORD", "cut-work"]);
        }
      }
    }
    expect(existsSync(join(s.dir, ".cut/journal"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("a pipe, in its folder or under output/, is not opened", async () => {
    const s = await studio(unit);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    editCut(s.root, ref, [clip("a")] as never);
    for (const at of ["output", ".cut/journal"]) {
      mkdirSync(join(s.dir, at), { recursive: true });
      expect(spawnSync("mkfifo", [join(s.dir, at, "z.journal-pending.json"), join(s.dir, at, "final-1-00000000.json")]).status).toBe(0);
    }
    // In a process of its own, killed if it is held: opened here, a pipe would hold the test itself.
    const settled = spawnSync(process.execPath, ["--input-type=module", "-e", `import { settleRenderJournal } from "@studio/film"; console.log(JSON.stringify(await settleRenderJournal(process.argv[1])));`, s.dir], { cwd: join(import.meta.dirname, ".."), encoding: "utf-8", timeout: 20_000, killSignal: "SIGKILL" });
    expect([settled.signal, settled.stdout.trim()], settled.stderr).toEqual([null, "[]"]);
    expect([readdirSync(join(s.dir, ".cut/journal")), readdirSync(join(s.dir, "output")).length]).toEqual([[], 2]);
  }, 90_000);
});
