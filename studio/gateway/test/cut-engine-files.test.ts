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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { emptyCut } from "@studio/contracts/src/cut-timeline.mjs";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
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
  /** What a line of each type says, in a file of the unit's. */
  const saidOf = (reserveId: string): Record<string, object> => ({
    "spend-settled": { reserveId, cost: usd(0), basis: "provider" },
    "spend-released": { reserveId, reason: "nothing was made" },
    "spend-carried": { reserveId, attempts: [], costMicros: 0 },
    "file-changed": { path: "notes.md", change: "written", origin: "human" },
    "unit-created": { unit: "made/by/nobody" },
    "deliverable-current-changed": { renderId: "final-1-00000000", quality: "final" },
  });

  it.skipIf(!hasFfmpeg)("is the engine's own: a file under output/ is a file of the unit's, whatever it says, and the journal and the budget go by their own lines", async () => {
    const s = await studio(unit);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const envelope = { currency: "USD", limitMicros: 10_000_000, resolvedFrom: "test" } as never;
    const spend = (micros: number) => reserveSpend(s.dir, { episode: ref, capability: "video.generate", provider: "test", estimate: usd(micros), envelope } as never);
    const first = await spend(9_000_000) as { ok: boolean; reserveId: string };
    expect(first.ok).toBe(true);
    for (const [type, data] of Object.entries(saidOf(first.reserveId))) {
      const made = await s.ask("agent", "POST", `${level}/files`, { path: `output/${type}.journal-pending.json`, kind: "file", content: JSON.stringify({ type, actor: "human", episode: ref, data }) });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    expect((await s.ask("agent", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    const before = s.journal().length;
    expect((await s.render("agent")).type).toBe("render.completed");
    expect((await s.render("person")).type).toBe("render.completed");

    for (const [type, data] of Object.entries(saidOf(first.reserveId))) expect(s.journal().slice(before)).not.toContainEqual(expect.objectContaining({ type, data: expect.objectContaining(data) }));
    expect((await readBudget(s.dir, { envelope })).committedMicros).toBe(9_000_000);
    expect(await spend(9_000_000)).toMatchObject({ ok: false });
    expect(await settleSpend(s.dir, { episode: ref, reserveId: first.reserveId, cost: usd(8_000_000), basis: "provider" })).toMatchObject({ ok: true });
    // The files stay where they are, and the log names them.
    expect(readdirSync(join(s.dir, "output")).filter((name) => name.endsWith(".journal-pending.json"))).toHaveLength(6);
    expect(vi.mocked(console.warn).mock.calls.flat().join("\n")).toContain("spend-settled.journal-pending.json");
  }, 90_000);

  it("is kept where no route writes", async () => {
    const s = await studio(unit);
    const line = JSON.stringify({ renderId: "final-1-00000000" });
    s.put("notes.json", line);
    for (const path of [".cache/media/cut-journal/final-1-00000000.json", ".cache/media/cut-journal", "./.cache//media/cut-journal/x.json"]) {
      for (const who of ["agent", "person"] as const) {
        for (const [method, url, body] of [
          ["POST", "files", { path, kind: "file", content: line }], ["PUT", "files", { path, content: line }], ["POST", "move", { from: "notes.json", to: path }],
        ] as const) {
          const got = await s.ask(who, method, `${level}/${url}`, body);
          expect([got.status, got.body.error, got.body.details?.record], `${who} ${method} ${path} ${JSON.stringify(got.body)}`).toEqual([403, "ENGINE_RECORD", "cut-work"]);
        }
      }
    }
    expect(existsSync(join(s.dir, ".cache/media/cut-journal"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("a pipe, in its folder or under output/, is not opened", async () => {
    const s = await studio(unit);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    editCut(s.root, ref, [clip("a")] as never);
    for (const at of ["output", ".cache/media/cut-journal"]) {
      mkdirSync(join(s.dir, at), { recursive: true });
      expect(spawnSync("mkfifo", [join(s.dir, at, "z.journal-pending.json"), join(s.dir, at, "final-1-00000000.json")]).status).toBe(0);
    }
    // In a process of its own, killed if it is held: opened here, a pipe would hold the test itself.
    const settled = spawnSync(process.execPath, ["--input-type=module", "-e", `import { settleRenderJournal } from "@studio/film"; console.log(JSON.stringify(await settleRenderJournal(process.argv[1])));`, s.dir], { cwd: join(import.meta.dirname, ".."), encoding: "utf-8", timeout: 20_000, killSignal: "SIGKILL" });
    expect([settled.signal, settled.stdout.trim()], settled.stderr).toEqual([null, "[]"]);
    expect([readdirSync(join(s.dir, ".cache/media/cut-journal")), readdirSync(join(s.dir, "output")).length]).toEqual([[], 2]);
  }, 90_000);
});

describe.each(UNITS)("the lock of a cut and the lease of its renders, of $what", (unit) => {
  const { ref, level, cut } = unit;
  const LOCK = "artifacts/cut.json.lock";
  const LEASE = ".cut/render.lease.json";

  it("are written, made, moved, deleted and restored by no route, by either key, whatever the path", async () => {
    const s = await studio(unit);
    s.put("notes.json", "{}");
    s.put(".cut/pieces/a", "x");
    for (const place of [LOCK, LEASE]) {
      const asks: [string, string, object?][] = [
        ...[place, `./${place}`, place.replace("/", "//"), `assets/../${place}`, `${place}/x.json`].flatMap((path): [string, string, object?][] => [
          ["POST", "files", { path, kind: "file", content: "{}" }], ["POST", "files", { path, kind: "directory" }], ["PUT", "files", { path, content: "{}" }],
          ["POST", "move", { from: "notes.json", to: path }], ["POST", "revisions/restore", { path, id: "x" }], ["DELETE", `files?path=${encodeURIComponent(path)}`],
        ]),
      ];
      for (const [method, url, body] of asks) for (const who of ["agent", "person"] as const) {
        const got = await s.ask(who, method, `${level}/${url}`, body);
        expect([got.status, got.body.error, got.body.details?.record], `${who} ${method} ${url} ${JSON.stringify(body)} ${JSON.stringify(got.body)}`).toEqual([403, "ENGINE_RECORD", "cut-work"]);
        expect(existsSync(join(s.dir, place))).toBe(false);
      }
      s.put(place, "{}");
      for (const [method, url, body] of [["DELETE", `files?path=${place}`, undefined], ["POST", "move", { from: place, to: "taken.json" }]] as const) {
        expect((await s.ask("agent", method, `${level}/${url}`, body)).body.error).toBe("ENGINE_RECORD");
        expect(s.file(place)).toBe("{}");
      }
      rmSync(join(s.dir, place));
    }
  });

  it("one that no writer of the engine's made is left behind at once, whatever it is, and said to the log", async () => {
    const s = await studio(unit);
    const said = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    s.put("held.json", JSON.stringify({ token: "t", pid: 1, expiresAt: Date.now() + 5_000 }));
    const lock = join(s.dir, LOCK);
    const left: [string, () => void][] = [
      ["dated beyond any write", () => writeFileSync(lock, JSON.stringify({ token: "t", pid: 1, expiresAt: 9e15 }))],
      ["junk", () => writeFileSync(lock, "{")], ["empty", () => writeFileSync(lock, "")], ["no object", () => writeFileSync(lock, "null")],
      ["a link", () => symlinkSync("../held.json", lock)], ["an empty folder", () => mkdirSync(lock)],
      ...(process.platform === "win32" ? [] : [["a pipe", () => { spawnSync("mkfifo", [lock]); }] as [string, () => void]]),
    ];
    let revision = 0;
    for (const [what, make] of left) {
      mkdirSync(dirname(lock), { recursive: true });
      make();
      said.mockClear();
      const got = await s.ask("person", "PUT", cut, { expectedRevision: revision, ops: [clip(`c${revision}`)] });
      expect([got.status, got.body.cut?.revision], `${what} ${JSON.stringify(got.body)}`).toEqual([200, revision + 1]);
      expect(said.mock.calls.flat().join("\n"), what).toMatch(/the lock .*cut\.json\.lock.* taken as left behind/);
      expect(existsSync(lock)).toBe(false);
      revision += 1;
    }
    expect(s.file("held.json")).toContain("token");
  });

  it("while another process holds the cut, whoever writes it waits, by any route, and the gateway answers everything else", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    const lock = join(s.dir, LOCK);
    const text = () => s.file("artifacts/cut.json");
    let now = 1;
    const writes: [string, () => Promise<{ status: number; body: any }>][] = [
      ["an edit", () => s.ask("person", "PUT", cut, { expectedRevision: now, ops: [clip("b")] })],
      ["a step back", () => s.ask("person", "POST", `${cut}/undo`, { expectedRevision: now })],
      ["the file", () => s.ask("person", "PUT", `${level}/files`, { path: "artifacts/cut.json", content: text().replace('"duration": 12', '"duration": 14') })],
      ["the agent's edit", () => s.ask("agent", "PUT", cut, { expectedRevision: now, ops: [clip("d")] })],
    ];
    for (const [what, write] of writes) {
      writeFileSync(lock, JSON.stringify({ token: "another's", pid: process.pid, expiresAt: Date.now() + 14_000 }));
      const before = text();
      let over = false;
      const written = write().finally(() => { over = true; });
      // Answered while it waits: the wait holds nobody else, a write of another file least of all, which goes the way the cut's went.
      for (let i = 0; i < 6; i += 1) {
        expect((await s.ask("agent", "GET", cut)).status).toBe(200);
        expect((await s.ask("agent", "PUT", `${level}/files`, { path: "notes.md", content: `${what} ${i}` })).status).toBe(200);
      }
      expect([over, text() === before], what).toEqual([false, true]);
      rmSync(lock);
      const got = await written;
      expect(got.status, `${what} ${JSON.stringify(got.body)}`).toBe(200);
      expect(text() === before, what).toBe(false);
      expect(existsSync(lock)).toBe(false);
      now = JSON.parse(text()).revision;
    }
  });
});

describe.each(UNITS)("the file of a cut, of $what", (unit) => {
  const { ref, level, cut } = unit;
  const CUT = "artifacts/cut.json";
  /** A cut with a clip a person locked, at revision 1, and one nobody did. */
  async function locked() {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("held", { locked: true }), clip("free")] })).status).toBe(200);
    const now = async (who: Who = "agent") => (await s.ask(who, "GET", cut)).body;
    return { ...s, now, text: () => s.file(CUT) };
  }
  const anew = { expectedRevision: 0, ops: [clip("mine")] };

  it("is not the agent's to delete, move, replace or undo away, by any path; and what is locked in it stays", async () => {
    const s = await locked();
    s.put("other.json", JSON.stringify({ ...JSON.parse(s.text()), tracks: [] }));
    s.put("assets/empty.txt", "");
    const before = [s.text(), s.file("artifacts/cut-record.json")];
    const { undo, events } = (await s.ask("agent", "GET", `${level}/journal`)).body;
    const [parent, inside] = unit.what === "a film" ? [level, ""] : ["/api/channels/lessons/series/physics", "episodes/tides/"];
    const asks: [string, string, object?][] = [
      ...[CUT, `./${CUT}`, `assets/../${CUT}`, "artifacts//cut.json"].flatMap((path): [string, string, object?][] => [
        ["DELETE", `${level}/files?path=${encodeURIComponent(path)}`], ["DELETE", `${level}/files?path=${encodeURIComponent(path)}&recursive=true`],
        ["POST", `${level}/move`, { from: path, to: "artifacts/old.json" }],
      ]),
      ["DELETE", `${parent}/files?path=${encodeURIComponent(inside + CUT)}`], ["POST", `${parent}/move`, { from: inside + CUT, to: `${inside}old.json` }],
      ["POST", `${level}/move`, { from: "other.json", to: CUT }], ["POST", `${level}/move`, { from: "artifacts", to: "aside" }], ["DELETE", `${level}/files?path=artifacts&recursive=true`],
      ...(undo ?? []).filter((_: unknown, i: number) => events[i].data.path === CUT).filter(Boolean).map((one: any): [string, string, object?] => [one.method, one.path, one.body]),
    ];
    for (const [method, url, body] of asks) {
      const got = await s.ask("agent", method, url, body);
      expect(got.status, `${method} ${url} ${JSON.stringify(got.body)}`).toBeGreaterThanOrEqual(400);
      expect([s.text(), s.file("artifacts/cut-record.json")], `${method} ${url}`).toEqual(before);
    }
    const got = await s.ask("agent", "DELETE", `${level}/files?path=${CUT}`);
    expect([got.status, got.body.error, got.body.details?.path], JSON.stringify(got.body)).toEqual([403, "operator", CUT]);
    expect(got.body.message).toMatch(/its history/);
  });

  it("is a person's to take away, in the journal as theirs; what comes after is a new cut that goes on from its revision, and says so before", async () => {
    for (const way of ["delete", "move"] as const) {
      const s = await locked();
      const taken = way === "delete" ? await s.ask("person", "DELETE", `${level}/files?path=${CUT}`) : await s.ask("person", "POST", `${level}/move`, { from: CUT, to: "old-cut.json" });
      expect(taken.status, JSON.stringify(taken.body)).toBe(200);
      expect(s.journal().at(-1)).toMatchObject({ type: "file-changed", data: { path: CUT, change: way === "delete" ? "deleted" : "moved", origin: "human" } });
      const gone = await s.now();
      expect(gone).toMatchObject({
        exists: false, cut: null, hash: null, status: { state: "no-cut", reason: expect.stringMatching(/taken away by a person .*revision 1/) },
        outside: { hash: null, revision: null, held: false, touched: [], recorded: { revision: 1 }, takenAway: { by: "person" } },
      });
      expect(validateFilmCut("CutAnswer", gone)).toEqual([]);
      const made = await s.ask("agent", "PUT", cut, anew);
      expect([made.status, made.body.cut?.revision, made.body.outside], JSON.stringify(made.body)).toEqual([200, 2, null]);
      // The cut before is a step back, a person's to take: it brings back what they locked.
      expect((await s.ask("agent", "POST", `${cut}/undo`, { expectedRevision: 2 })).status).toBeGreaterThanOrEqual(400);
      const back = await s.ask("person", "POST", `${cut}/undo`, { expectedRevision: 2 });
      expect(back.body.cut.tracks[0].clips.map(({ id }: { id: string }) => id)).toEqual(["held", "free"]);
    }
  });

  it("written over with what is no cut keeps what a person locked: the agent writes none in its place, and a person does", async () => {
    const s = await locked();
    for (const content of ["{", "null", "[]", '{"tracks": 1}', '{"tracks": []}', '{"kind": "CutTimeline"}']) {
      const over = await s.ask("agent", "PUT", `${level}/files`, { path: CUT, content });
      expect(over.status).toBe(200);
      for (const body of [anew, { expectedRevision: 0, cut: { ...JSON.parse(s.file("artifacts/cut-record.json")).cut, tracks: [{ id: "v1", kind: "video", clips: [] }] } }]) {
        const got = await s.ask("agent", "PUT", cut, body);
        expect(got.status, `${content} ${JSON.stringify(got.body)}`).toBeGreaterThanOrEqual(400);
      }
      expect([s.text(), JSON.parse(s.file("artifacts/cut-record.json")).cut.tracks[0].clips.length], content).toEqual([content, 2]);
    }
    const kept = JSON.parse(s.file("artifacts/cut-record.json")).cut;
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, cut: kept })).status).toBe(200);
  });

  it("goes with the step that made it, undone by a person: as taken away by them, and not as gone by nobody known", async () => {
    const s = await locked();
    const kept = s.text();
    for (const file of [CUT, "artifacts/cut-record.json"]) rmSync(join(s.dir, file));
    expect((await s.ask("person", "PUT", `${level}/files`, { path: CUT, content: kept })).status).toBe(200);
    const step = s.journal().at(-1).correlationId;
    const undone = await s.ask("person", "POST", `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}/generations/undo`, { step });
    expect([undone.status, existsSync(join(s.dir, CUT))], JSON.stringify(undone.body)).toEqual([200, false]);
    expect((await s.now()).outside).toMatchObject({ hash: null, held: false, takenAway: { by: "person" } });
  });

  it("gone by nobody known, with what a person locked, is held: none is made in its place until a person says so", async () => {
    const s = await locked();
    const kept = s.text();
    rmSync(join(s.dir, CUT));
    const gone = await s.now();
    expect(validateFilmCut("CutAnswer", gone)).toEqual([]);
    expect(gone).toMatchObject({ exists: false, cut: null, outside: { hash: null, held: true, touched: ['clip "held"'], recorded: { revision: 1 } }, status: { state: "blocked", cut: { exists: false, revision: null } } });
    expect(gone.outside.takenAway).toBeUndefined();
    for (const body of [anew, { expectedRevision: 1, ops: anew.ops }, { expectedRevision: 0, cut: JSON.parse(kept) }]) {
      const got = await s.ask("agent", "PUT", cut, body);
      expect([got.status, got.body.error], JSON.stringify(got.body)).toEqual([409, "outside-change"]);
    }
    expect((await s.ask("agent", "POST", `${cut}/accept`)).body.error).toBe("operator");
    expect(existsSync(join(s.dir, CUT))).toBe(false);
    // Put in its place through the file's own route by the agent, it is held to what was locked as any file of the cut is.
    const other = JSON.parse(kept);
    other.tracks[0].clips.shift();
    expect((await s.ask("agent", "POST", `${level}/files`, { path: CUT, kind: "file", content: JSON.stringify(other) })).status).toBe(201);
    expect(await s.now()).toMatchObject({ outside: { held: true } });
    rmSync(join(s.dir, CUT));

    const said = await s.ask("person", "POST", `${cut}/accept`);
    expect([said.status, said.body.outside?.held, said.body.outside?.takenAway?.by], JSON.stringify(said.body)).toEqual([200, false, "person"]);
    expect(s.journal().at(-1)).toMatchObject({ type: "cut-changed", data: { change: "accept", origin: "human", clips: 0 } });
    expect((await s.ask("agent", "PUT", cut, anew)).body.cut.revision).toBe(2);
  });
});

it("a cut's record is a person's to write in a unit set aside too, wherever its folder is; the unit comes back with the one it left with", async () => {
  const unit = UNITS[0];
  const s = await studio(unit);
  const series = "/api/channels/lessons/series/physics";
  const { cut } = unit;
  await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("held", { locked: true }), clip("free")] });
  const cutNow = JSON.parse(s.file("artifacts/cut.json"));
  const record = JSON.parse(s.file("artifacts/cut-record.json"));
  cutNow.tracks[0].clips.shift();
  const without = JSON.stringify(cutNow);
  for (const aside of ["drafts/tides", "episodes/_tides", "episodes/.tides", "kept/by/me"]) {
    expect((await s.ask("person", "POST", `${series}/move`, { from: "episodes/tides", to: aside })).status, aside).toBe(200);
    const at = join(s.root, "lessons/series/physics", aside);
    writeFileSync(join(at, "record.json"), "{}");
    mkdirSync(join(at, "made"), { recursive: true });
    writeFileSync(join(at, "made/cut-record.json"), "{}");
    const asks: [string, string, object?][] = [
      ["PUT", "files", { path: `${aside}/artifacts/cut-record.json`, content: JSON.stringify({ ...record, cut: cutNow }) }], ["PUT", "files", { path: `${aside}/Artifacts/Cut-Record.json`, content: "{}" }],
      ["DELETE", `files?path=${aside}/artifacts/cut-record.json`], ["POST", "move", { from: `${aside}/artifacts/cut-record.json`, to: "x.json" }], ["POST", "move", { from: `${aside}/artifacts`, to: `${aside}/a` }],
      ["DELETE", `files?path=${aside}/artifacts&recursive=true`], ["DELETE", `files?path=${aside}/artifacts/cut.json`], ["POST", "move", { from: `${aside}/artifacts/cut.json`, to: "x.json" }],
      ["POST", "move", { from: `${aside}/made`, to: `${aside}/made2/artifacts` }], ["POST", "files", { path: "drafts/other/artifacts/cut-record.json", kind: "file", content: "{}" }],
    ];
    for (const [method, url, body] of asks) {
      const got = await s.ask("agent", method, `${series}/${url}`, body);
      expect([got.status, got.body.error], `${aside} ${method} ${url} ${JSON.stringify(body)} ${JSON.stringify(got.body)}`).toEqual([403, "operator"]);
    }
    // The cut itself may be written there, as anywhere, and is told by its record when it is back.
    expect((await s.ask("agent", "PUT", `${series}/files`, { path: `${aside}/artifacts/cut.json`, content: without })).status).toBe(200);
    expect((await s.ask("person", "POST", `${series}/move`, { from: aside, to: "episodes/tides" })).status, aside).toBe(200);
    expect(JSON.parse(s.file("artifacts/cut-record.json")).cut.tracks[0].clips).toHaveLength(2);
    // Brought back, not written: whoever moves the folder has not said that the cut in it is theirs.
    expect((await s.ask("person", "GET", cut)).body, aside).toMatchObject({ outside: { held: true, touched: ['clip "held"'] }, status: { state: "blocked" } });
  }
});

describe.each(UNITS)("what stands in the way of a cut, of $what, is said in words, with a code", (unit) => {
  const { ref, level, cut } = unit;
  const put = { expectedRevision: 0, ops: [clip("a")] };

  it("a render of a cut that is gone is refused as it is asked, held or not: nothing is started", async () => {
    const s = await studio(unit);
    for (const [locked, state] of [[true, "blocked"], [false, "no-cut"]] as const) {
      expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a", { locked })] })).status).toBe(200);
      rmSync(join(s.dir, "artifacts/cut.json"));
      expect((await s.ask("person", "GET", cut)).body.status.state).toBe(state);
      for (const who of ["agent", "person"] as const) {
        const got = await s.ask(who, "POST", `${cut}/render`, { quality: "preview" });
        expect([got.status, got.body.error], JSON.stringify(got.body)).toEqual([409, "no-cut"]);
      }
      rmSync(join(s.dir, "artifacts/cut-record.json"));
    }
    expect(s.events.filter(({ type }) => type.startsWith("render."))).toEqual([]);
  });

  it("a file where the folder of the cut goes", async () => {
    const s = await studio(unit);
    if (unit.what === "an episode") expect((await s.ask("person", "POST", `${level}/move`, { from: "artifacts/edit-timeline.json", to: "timeline.json" })).status).toBe(200);
    rmSync(join(s.dir, "artifacts"), { recursive: true, force: true });
    expect((await s.ask("agent", "POST", `${level}/files`, { path: "artifacts", kind: "file", content: "x" })).status).toBe(201);
    const whole = { ...emptyCut(ref, { width: 160, height: 90, fps: 24 }), revision: 0 };
    for (const [method, tail, body] of [["PUT", "", put], ["PUT", "", { expectedRevision: 0, cut: whole }]] as const) for (const who of ["agent", "person"] as const) {
      const got = await s.ask(who, method, cut + tail, body);
      expect([got.status, got.body.error], JSON.stringify(got.body)).toEqual([409, "blocked"]);
      expect(got.body.message).toMatch(/a file stands where its artifacts folder goes/);
      expect(JSON.stringify(got.body)).not.toContain(s.root);
    }
    expect((await s.ask("person", "GET", cut)).status).toBe(200);
    for (const [method, path] of [["PUT", "files"], ["POST", "files"]] as const) expect((await s.ask("person", method, `${level}/${path}`, { path: "artifacts/cut.json", kind: "file", content: "{}" })).status).toBe(400);
    expect(s.file("artifacts")).toBe("x");
  });

  it.skipIf(!hasFfmpeg)("a file where a folder of its render goes", async () => {
    const s = await studio(unit);
    for (const at of [".cut", ".cache", ".cache/media", ".cache/media/cut-pieces", "output"]) {
      rmSync(join(s.dir, "output"), { recursive: true, force: true });
      for (const own of [".cut", ".cache"]) rmSync(join(s.dir, own), { recursive: true, force: true });
      rmSync(join(s.dir, "artifacts/cut.json"), { force: true });
      rmSync(join(s.dir, "artifacts/cut-record.json"), { force: true });
      expect((await s.ask("person", "PUT", cut, put)).status).toBe(200);
      rmSync(join(s.dir, at), { recursive: true, force: true });
      s.put(at, "x");
      const failed = await s.render("person");
      expect([failed.type, typeof failed.data.code], `${at} ${JSON.stringify(failed.data)}`).toEqual(["render.failed", "string"]);
      expect(JSON.stringify(failed.data)).not.toContain(s.root);
    }
  }, 90_000);

  it("a file that is no cut, whatever its shape: read as one that cannot be used, and refused as one to write", async () => {
    const s = await studio(unit);
    const clipless = { id: "v1", kind: "video" };
    const shapes: unknown[] = [
      { tracks: [{ clips: 5 }] }, { tracks: [null] }, { tracks: [7] }, { tracks: [[]] }, { tracks: [clipless] }, { tracks: [{ ...clipless, clips: [null] }] }, { tracks: [{ ...clipless, clips: [3] }] },
      { tracks: [{ ...clipless, clips: {} }] }, { tracks: [{ ...clipless, clips: [{}] }] }, { tracks: [{ ...clipless, clips: [{ id: "a", source: null }] }] }, { tracks: [{ ...clipless, clips: [{ id: "a", source: { path: 4 }, at: "x", duration: null, effects: 5 }] }] },
      { tracks: [{ ...clipless, clips: [], effects: 5, duck: 5 }], markers: 5, master: 5, format: 5 }, { tracks: [], master: { video: 5 } }, { tracks: 5 }, 5, [],
    ];
    // With a record, and what a person locked in it, as with none.
    for (const recorded of [false, true]) for (const shape of shapes) {
      if (recorded && !existsSync(join(s.dir, "artifacts/cut-record.json"))) {
        rmSync(join(s.dir, "artifacts/cut.json"));
        expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("held", { locked: true })] })).status).toBe(200);
      }
      const said = JSON.stringify(shape);
      s.put("artifacts/cut.json", said);
      const got = await s.ask("person", "GET", cut);
      expect([got.status, got.body.status?.state], `${said} ${JSON.stringify(got.body)}`).toEqual([200, "invalid-cut"]);
      expect(validateFilmCut("CutAnswer", got.body), said).toEqual([]);
      expect((await s.ask("agent", "GET", `${cut}/check`)).status, said).toBe(200);
      expect((await s.ask("person", "POST", `${cut}/render`, {})).status, said).toBe(409);
      for (const who of ["agent", "person"] as const) for (const body of [put, { expectedRevision: 0, cut: shape }, { expectedRevision: 0, ops: [{ op: "add-track", track: shape }] }]) {
        const refused = await s.ask(who, "PUT", cut, body);
        expect([refused.status >= 400 && refused.status < 500, typeof refused.body.error], `${who} ${said} ${JSON.stringify(body)} ${JSON.stringify(refused.body)}`).toEqual([true, "string"]);
      }
      expect(s.file("artifacts/cut.json")).toBe(said);
    }
  });

  it("a cut whose history alone is kept is the agent's to take away no more than one with a record", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, put)).status).toBe(200);
    rmSync(join(s.dir, "artifacts/cut-record.json"));
    for (const got of [await s.ask("agent", "DELETE", `${level}/files?path=artifacts/cut.json`), await s.ask("agent", "POST", `${level}/move`, { from: "artifacts/cut.json", to: "old.json" })]) {
      expect([got.status, got.body.error], JSON.stringify(got.body)).toEqual([403, "operator"]);
    }
    expect(existsSync(join(s.dir, "artifacts/cut.json"))).toBe(true);
  });
});

describe.each(UNITS)("what the renders of a cut are made from, of $what", (unit) => {
  const { level, cut } = unit;
  /** The colour a video has in its middle. */
  const colourOf = (file: string): number[] => [...spawnSync("ffmpeg", ["-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout];

  it.skipIf(!hasFfmpeg)("is the engine's: what stands there is what it drew, and a render shows the cut", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a", { source: { color: "#ff0000" } })] })).status).toBe(200);
    const first = await s.render("person");
    const pieces = readdirSync(join(s.dir, PIECES));
    const drawn = pieces.find((name) => name.endsWith(".mp4"))!;
    const before = readFileSync(join(s.dir, PIECES, drawn));
    spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=blue:size=160x90:rate=24:duration=0.5", "-pix_fmt", "yuv420p", join(s.dir, "blue.mp4")]);
    const asks: [string, string, object?][] = [
      ["DELETE", `files?path=${PIECES}/${drawn}`], ["POST", "move", { from: "blue.mp4", to: `${PIECES}/${drawn}` }], ["POST", "move", { from: `${PIECES}/${drawn}`, to: "taken.mp4" }],
      ["DELETE", `files?path=${PIECES}&recursive=true`], ["POST", "move", { from: PIECES, to: "taken" }], ["DELETE", "files?path=.cache&recursive=true"], ["POST", "move", { from: ".cache", to: "taken" }],
      ...[`${PIECES}/${drawn}`, `${PIECES}/new.mp4`, `${PIECES}/a/b`, `${EARLIER}/new.mp4`, ".cut/scratch/picture.txt", "assets/../.cut//pieces/new.mp4"].flatMap((path): [string, string, object?][] => [
        ["PUT", "files", { path, content: "x" }], ["POST", "files", { path, kind: "file", content: "x" }], ["PUT", `file/${path.split("/").map(encodeURIComponent).join("/")}`, { content: "x" }], ["POST", "revisions/restore", { path, id: "2026-01-01T00-00-00-000Z__0123456789abcdef" }],
      ]),
    ];
    const [red] = [first].map(({ data }) => colourOf(join(s.root, data.path as string)));
    expect([red![0]! > 200, red![2]! < 60]).toEqual([true, true]);
    /** Rendered anew: what it shows. */
    const forced = async () => {
      const begun = s.events.length;
      expect((await s.ask("person", "POST", `${cut}/render`, { quality: "preview", force: true })).status).toBe(202);
      const over = () => s.events.slice(begun).find(({ type }) => type === "render.completed" || type === "render.failed");
      await expect.poll(over, { timeout: 60_000, interval: 50 }).toBeDefined();
      expect(over()!.type, JSON.stringify(over()!.data)).toBe("render.completed");
      return colourOf(join(s.root, over()!.data.path as string));
    };
    const answered: string[] = [];
    for (const [n, [method, url, body]] of asks.entries()) for (const who of ["agent", "person"] as const) {
      const got = await s.ask(who, method, `${level}/${url}`, body);
      if (got.status !== 403 || got.body.error !== "ENGINE_RECORD") answered.push(`${who} ${method} ${url} ${JSON.stringify(body)}: ${got.status} ${got.body.error}`);
      if (n === 1 && who === "person") expect(await forced()).toEqual(red);
    }
    expect(await forced()).toEqual(red);
    // The folders above are refused for the pieces, by their name, and it is said how their room is had back; with none there, for the light copies.
    const above = (at: string) => s.ask("person", "DELETE", `${level}/files?path=${at}&recursive=true`);
    for (const at of [".cache", ".cache/media"]) {
      const { body } = await above(at);
      expect([body.details, body.message], at).toEqual([{ path: PIECES, record: "render-cache" }, expect.stringMatching(/^\.cache\/media\/cut-pieces is in the folder of the pieces .* take the folder away on the disk, outside the application/)]);
    }
    // Onto what is there, a move is refused as it is for any file.
    expect(answered.filter((line) => !/POST move \{"from":"blue\.mp4".*: 409/.test(line))).toEqual([]);
    expect(readdirSync(join(s.dir, PIECES)).sort()).toEqual(pieces.sort());
    expect(readFileSync(join(s.dir, PIECES, drawn)).equals(before)).toBe(true);
  }, 120_000);

  /** Asked for anew, and over: what it shows, and its answer. */
  async function forced(s: Awaited<ReturnType<typeof studio>>) {
    const begun = s.events.length;
    expect((await s.ask("person", "POST", `${cut}/render`, { quality: "preview", force: true })).status).toBe(202);
    const over = () => s.events.slice(begun).find(({ type }) => type === "render.completed" || type === "render.failed");
    await expect.poll(over, { timeout: 60_000, interval: 50 }).toBeDefined();
    const { type, data } = over()!;
    expect(type, JSON.stringify(data)).toBe("render.completed");
    return { colour: colourOf(join(s.root, data.path as string)), data };
  }
  const blue = (file: string) => { mkdirSync(dirname(file), { recursive: true }); spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=blue:size=160x90:rate=24:duration=0.5", "-pix_fmt", "yuv420p", file]); };
  const EARLIER = ".cut/pieces";
  const PIECES = ".cache/media/cut-pieces";

  it.skipIf(!hasFfmpeg)("is none of what stands where an earlier version kept them, under any name: a render takes that away as it begins, whatever it is, and goes on", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a", { source: { color: "#ff0000" } })] })).status).toBe(200);
    const { colour: red } = await forced(s);
    expect([red[0]! > 200, red[2]! < 60]).toEqual([true, true]);
    const drawn = readdirSync(join(s.dir, PIECES));
    expect(drawn.length).toBeGreaterThan(0);
    const key = "0123456789abcdef".repeat(2);
    const outside = scratch();
    writeFileSync(join(outside, "theirs.txt"), "theirs");
    const left: [string, () => void][] = [
      ["a folder named as a piece", () => s.put(`${EARLIER}/${key}.mp4/x.txt`, "x")],
      ["pieces under these very names", () => { for (const name of drawn) { blue(join(s.dir, EARLIER, name)); blue(join(s.dir, EARLIER, `p2-${name}`)); } }],
      ["many, files and folders alike", () => { for (let i = 0; i < 10_000; i += 1) { if (i % 100 === 0) mkdirSync(join(s.dir, EARLIER, `d${i / 100}`), { recursive: true }); writeFileSync(join(s.dir, EARLIER, `d${Math.floor(i / 100)}`, `${i}`), ""); } }],
      ["a file", () => s.put(EARLIER, "x")],
      ["a link that leads out", () => symlinkSync(outside, join(s.dir, EARLIER))],
      ["a folder with links that lead out", () => { mkdirSync(join(s.dir, EARLIER)); symlinkSync(outside, join(s.dir, EARLIER, "away")); symlinkSync(join(outside, "theirs.txt"), join(s.dir, EARLIER, `${key}.mp4`)); }],
    ];
    for (const [what, make] of left) {
      expect(existsSync(join(s.dir, EARLIER)), what).toBe(false);
      make();
      // None of this version's own beside them: what is shown was drawn, or taken from there.
      rmSync(join(s.dir, PIECES), { recursive: true });
      expect((await forced(s)).colour, what).toEqual(red);
      expect((await forced(s)).colour, `${what}, again`).toEqual(red);
      expect(readdirSync(join(s.dir, PIECES)).sort(), what).toEqual([...drawn].sort());
      expect([readdirSync(outside), readFileSync(join(outside, "theirs.txt"), "utf-8")], what).toEqual([["theirs.txt"], "theirs"]);
    }
    // Nobody's to write in meanwhile.
    for (const who of ["agent", "person"] as const) expect((await s.ask(who, "POST", `${level}/files`, { path: `${EARLIER}/a.mp4`, kind: "file", content: "x" })).body.details?.record).toBe("render-cache");
  }, 180_000);

  it.skipIf(!hasFfmpeg)("is kept through no link: with one on the way the render is refused, and says which", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    for (const at of [".cache", ".cache/media", PIECES]) {
      const outside = scratch();
      rmSync(join(s.dir, ".cache"), { recursive: true, force: true });
      mkdirSync(dirname(join(s.dir, at)), { recursive: true });
      symlinkSync(outside, join(s.dir, at));
      const failed = await s.render("person");
      expect([failed.type, failed.data.code], JSON.stringify(failed.data)).toEqual(["render.failed", "ENGINE_FOLDER"]);
      expect(failed.data.error ?? failed.data.message, at).toMatch(new RegExp(`${at.replaceAll(".", "\\.")} is not a folder of its own: it is a link`));
      expect(readdirSync(outside), at).toEqual([]);
    }
  }, 90_000);

  it.skipIf(!hasFfmpeg)("a folder at a name that is only the engine's now, left from before it was, stops nobody: a cut is edited and rendered", async () => {
    const s = await studio(unit);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const at of ["artifacts/cut.json.lock", ".cut/render.lease.json", ".cut/scratch/picture.txt"]) s.put(`${at}/mine/x.txt`, "x");
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    await forced(s);
    await forced(s);
    // What was in the way of the lock is somebody's: it is beside, whole.
    const aside = readdirSync(join(s.dir, "artifacts")).filter((name) => name.startsWith("cut.json.lock"));
    expect(aside).toHaveLength(1);
    expect(s.file(`artifacts/${aside[0]}/mine/x.txt`)).toBe("x");
  }, 90_000);

  it.skipIf(!hasFfmpeg)("a line left where none waited before is none of a render's", async () => {
    const s = await studio(unit);
    expect((await s.ask("person", "PUT", cut, { expectedRevision: 0, ops: [clip("a")] })).status).toBe(200);
    s.put(".cut/journal/final-1-0a1b2c3d.json", JSON.stringify({ renderId: "final-1-0a1b2c3d", frames: 12, cutRevision: 1, actor: "human", correlationId: "step" }));
    await forced(s);
    expect(s.journal().filter(({ data }) => data.renderId === "final-1-0a1b2c3d")).toEqual([]);
  }, 90_000);
});
