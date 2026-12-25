// ---------------------------------------------------------------------------
// Every writer of a cut through the gateway leaves the cut's record (ADR-0073)
// ---------------------------------------------------------------------------
// A cut whose bytes are not the ones its record (artifacts/cut-record.json)
// says were stored was changed outside the studio's tools, and in guarded
// mode one that went against a person's lock is held. Every write the
// gateway makes has to leave the record, or a legitimate edit reads as one
// made outside and is held. The writers: the cut's own routes (an edit by
// operations, a whole cut, an assembly), and the file routes, which write
// any text of a unit, artifacts/cut.json among them (a text written through
// `PUT {level}/files` or `PUT …/file/*`, made, uploaded, moved in, restored,
// the journal's undo being a restore). For each: write through it, then the
// cut is not held. And keeping a held cut is a person's act, journaled.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { createFilm, createScene, createShot, cutPath, editCut, readCutRecord, shotUnit } from "@studio/film";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerEditorRoutes } from "../src/routes/editor.js";
import { registerJournalRoutes } from "../src/routes/journal.js";
import { cutUnitAt } from "../src/journal/cut-writes.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const OPERATOR = { "x-test-principal": "operator" };
const SHOT = "/api/films/tide/units/010-shore/010-sky";
const SHOT_LEVEL = "/api/channels/tide/series/010-shore/episodes/010-sky";
const SHOT_REF = shotUnit("tide", "010-shore", "010-sky");
const LEVELS = [
  ["channel", "/api/channels/:channel"],
  ["series", "/api/channels/:channel/series/:series"],
  ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
] as const;

function principals(app: FastifyInstance) {
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
}

/** A film whose shot has a cut with a clip a person locked ("held") and one nobody did ("free"). */
async function gateway(settings?: string) {
  const root = await mkdtemp(join(tmpdir(), "gw-cut-writers-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  if (settings) writeFileSync(join(root, "tide", "settings.yaml"), settings);
  editCut(root, SHOT_REF, [
    { op: "add-clip", track: "v1", clip: { id: "held", source: { color: "#101820" }, duration: 24, locked: true } },
    { op: "add-clip", track: "v1", clip: { id: "free", source: { color: "#203050" }, duration: 24 } },
  ], { editor: "person" });
  const app = Fastify();
  principals(app);
  // Who asks, and the look of the routes that write by one, as the server has them.
  registerPersonWrites(app, root);
  registerFilmRoutes(app, { root });
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  registerEditorRoutes(app, { root });
  registerJournalRoutes(app, { root });
  await app.ready();

  const file = cutPath(root, SHOT_REF);
  /** The cut's text with the locked clip's duration changed: an edit against the lock. */
  const againstTheLock = (duration = 12) => {
    const cut = JSON.parse(readFileSync(file, "utf-8"));
    cut.tracks[0].clips.find((c: { id: string }) => c.id === "held").duration = duration;
    return JSON.stringify(cut, null, 2);
  };
  /** The cut's text with the free clip's duration changed: an edit that touches no lock. */
  const besideTheLock = (duration = 36) => {
    const cut = JSON.parse(readFileSync(file, "utf-8"));
    cut.tracks[0].clips.find((c: { id: string }) => c.id === "free").duration = duration;
    return JSON.stringify(cut, null, 2);
  };
  const view = async () => {
    const res = await app.inject({ method: "GET", url: `${SHOT}/cut` });
    expect(validateFilmCut("CutAnswer", res.json())).toEqual([]);
    return res.json();
  };
  const notHeld = async (what: string) => {
    const answer = await view();
    expect(answer.outside, what).toBeNull();
    expect(answer.status.outside, what).toBeUndefined();
    expect(answer.status.state, what).not.toBe("blocked");
    expect(readCutRecord(root, SHOT_REF)?.hash, what).toBe(answer.hash);
  };
  return { app, root, file, againstTheLock, besideTheLock, view, notHeld };
}

describe("every writer of a cut leaves its record: written through it, the cut is not held", () => {
  it("the cut's routes: operations and a whole cut by a person, operations and a whole cut by the agent, an assembly", async () => {
    const { app, notHeld, file } = await gateway();
    const cutOf = () => JSON.parse(readFileSync(file, "utf-8"));

    let res = await app.inject({ method: "PUT", url: `${SHOT}/cut`, headers: OPERATOR, payload: { expectedRevision: 1, ops: [{ op: "set-clip", clip: "held", set: { duration: 18 } }] } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("operations by a person");

    const whole = cutOf();
    whole.tracks[0].clips[0].duration = 20;
    res = await app.inject({ method: "PUT", url: `${SHOT}/cut`, headers: OPERATOR, payload: { expectedRevision: 2, cut: whole } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("a whole cut by a person");

    res = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { expectedRevision: 3, ops: [{ op: "set-clip", clip: "free", set: { duration: 30 } }] } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("operations by the agent");

    const byAgent = cutOf();
    byAgent.tracks[0].clips[1].duration = 32;
    res = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { expectedRevision: 4, cut: byAgent } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("a whole cut by the agent");

    res = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/assemble", payload: {} });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().outside).toBeNull();
    // A scene whose shots have no render is `blocked` for that; not for a change outside the tools.
    expect(res.json().status.outside).toBeUndefined();
    expect(res.json().status.reason).not.toMatch(/outside the studio's tools/);
  });

  it("a text written through the file routes of each level, and through file/*, by a person", async () => {
    const { app, againstTheLock, notHeld } = await gateway();
    const writes: [string, string, string][] = [
      ["PUT", "/api/channels/tide/series/010-shore/episodes/010-sky/files", "artifacts/cut.json"],
      ["PUT", "/api/channels/tide/series/010-shore/files", "shots/010-sky/artifacts/cut.json"],
      ["PUT", "/api/channels/tide/files", "scenes/010-shore/shots/010-sky/artifacts/cut.json"],
    ];
    let duration = 10;
    for (const [method, url, path] of writes) {
      const res = await app.inject({ method: method as "PUT", url, headers: OPERATOR, payload: { path, content: againstTheLock(duration++) } });
      expect(res.statusCode, res.body).toBe(200);
      await notHeld(`${url} ${path}`);
    }
    const res = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/file/artifacts/cut.json`, headers: OPERATOR, payload: { content: againstTheLock(duration++) } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("PUT …/file/*");
  });

  it("a cut made, moved in, and restored by the journal's undo, by a person", async () => {
    const { app, againstTheLock, notHeld } = await gateway();
    const text = againstTheLock(9);
    // Made: the cut file removed (its record stays), then made again with the lock changed.
    expect((await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=artifacts/cut.json`, headers: OPERATOR })).statusCode).toBe(200);
    let res = await app.inject({ method: "POST", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: "artifacts/cut.json", content: text } });
    expect(res.statusCode, res.body).toBe(201);
    await notHeld("made");

    // Moved in from beside it.
    const moved = againstTheLock(7);
    expect((await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=artifacts/cut.json`, headers: OPERATOR })).statusCode).toBe(200);
    res = await app.inject({ method: "POST", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: "artifacts/next.json", content: moved } });
    expect(res.statusCode, res.body).toBe(201);
    res = await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, headers: OPERATOR, payload: { from: "artifacts/next.json", to: "artifacts/cut.json" } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("moved in");

    // Written, then undone from the journal: the undo is a restore.
    res = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: "artifacts/cut.json", content: againstTheLock(5) } });
    expect(res.statusCode, res.body).toBe(200);
    const film = (await app.inject({ method: "GET", url: "/api/films/tide/journal" })).json();
    const entry = film.entries.find((e: { event: { type: string; data: { path?: string; change?: string } } }) =>
      e.event.type === "file-changed" && e.event.data.path === "artifacts/cut.json" && e.event.data.change === "written");
    expect(entry?.undo, JSON.stringify(film.entries.map((e: { event: unknown }) => e.event))).toBeTruthy();
    res = await app.inject({ method: entry.undo.method, url: entry.undo.path, headers: OPERATOR, payload: entry.undo.body });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("restored by the journal's undo");
  });

  it("a cut uploaded by a person", async () => {
    const { root, againstTheLock, notHeld } = await gateway();
    const multipart = (await import("@fastify/multipart")).default;
    const uploads = Fastify();
    principals(uploads);
    await uploads.register(multipart);
    registerWorkspaceFileRoutes(uploads, { root, level: "episode", prefix: LEVELS[2][1] });
    const boundary = "----cut";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="dir"\r\n\r\nartifacts\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cut.json"\r\nContent-Type: application/json\r\n\r\n${againstTheLock(6)}\r\n--${boundary}--\r\n`;
    const res = await uploads.inject({ method: "POST", url: `${SHOT_LEVEL}/upload`, headers: { ...OPERATOR, "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(res.statusCode, res.body).toBe(201);
    await notHeld("uploaded");
  });

  it("the agent's text through the file routes: recorded when it touches no lock, held when it goes against one", async () => {
    const { app, againstTheLock, besideTheLock, notHeld, view } = await gateway();
    let res = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, payload: { path: "artifacts/cut.json", content: besideTheLock() } });
    expect(res.statusCode, res.body).toBe(200);
    await notHeld("the agent's write beside the lock");

    res = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, payload: { path: "artifacts/cut.json", content: againstTheLock() } });
    expect(res.statusCode, res.body).toBe(200);
    const held = await view();
    expect(held.outside).toMatchObject({ held: true, touched: ['clip "held"'], mode: "guarded" });
    expect(held.status.state).toBe("blocked");
  });

  it("the agent's text over a cut changed by hand: recorded, and no step of the agent's to take back", async () => {
    const s = await gateway();
    const cut = JSON.parse(readFileSync(s.file, "utf-8"));
    cut.tracks[0].clips.push({ id: "hand", source: { color: "#ffffff" }, at: 48, duration: 24 });
    writeFileSync(s.file, JSON.stringify(cut));
    cut.tracks[0].clips[1].note = "darker";
    const put = await s.app.inject({ method: "PUT", url: `${SHOT_LEVEL}/file/artifacts/cut.json`, payload: { content: JSON.stringify(cut) } });
    expect(put.statusCode, put.body).toBe(200);
    // The record says whose write it was; the history, that the step is not known to be the agent's alone.
    expect(readCutRecord(s.root, SHOT_REF)).toMatchObject({ by: "agent" });
    const read = async (headers: Record<string, string> = OPERATOR) => (await s.app.inject({ method: "GET", url: `${SHOT}/cut`, headers })).json();
    expect((await read({})).history.undo).toEqual([]);
    const view = await read();
    expect(view.history.undo[0]).toMatchObject({ by: "outside", change: { clips: { added: 1, changed: 1 } } });
    const undo = (headers: Record<string, string>) => s.app.inject({ method: "POST", url: `${SHOT}/cut/undo`, headers, payload: { expectedRevision: view.cut.revision } });
    const refused = await undo({});
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([403, "operator"]);
    expect((await read()).cut.tracks[0].clips.map((clip: { id: string }) => clip.id)).toEqual(["held", "free", "hand"]);
    expect((await undo(OPERATOR)).statusCode).toBe(200);
  });

  it("a person's text that does not read as a cut: not held, a cut that cannot be used", async () => {
    const { app, view } = await gateway();
    const res = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: "artifacts/cut.json", content: "{ not json" } });
    expect(res.statusCode, res.body).toBe(200);
    const answer = await view();
    expect(answer.outside).toMatchObject({ held: false, mode: "guarded" });
    expect(answer.status.state).toBe("invalid-cut");
  });

  it("the agent's whole cut through the cut's route: refused what its operations are refused, in either mode (#266)", async () => {
    for (const settings of [undefined, "agent:\n  mode: free\n"]) {
      const { app, againstTheLock, view } = await gateway(settings);
      const before = await view();
      const res = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { expectedRevision: 1, cut: JSON.parse(againstTheLock(5)) } });
      expect(res.statusCode, res.body).toBe(400);
      expect(validateFilmUnits("FilmRefusal", res.json())).toEqual([]);
      expect(res.json()).toMatchObject({ error: "bad-edit" });
      expect(res.json().message).toMatch(/clip "held" is locked by a person/);
      // As the operation is.
      const op = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { expectedRevision: 1, ops: [{ op: "set-clip", clip: "held", set: { duration: 5 } }] } });
      expect([op.statusCode, op.json().error]).toEqual([400, "bad-edit"]);
      const after = await view();
      expect(after.hash).toBe(before.hash);
      expect(after.outside).toBeNull();
    }
  });

  it("finds a unit's cut by its path, and nothing else", async () => {
    const { root } = await gateway();
    expect(cutUnitAt(root, cutPath(root, SHOT_REF))).toEqual(SHOT_REF);
    expect(cutUnitAt(root, join(root, "tide", "artifacts", "cut.json"))).toEqual({ channel: "tide", series: "_", episode: "_" });
    expect(cutUnitAt(root, join(root, "tide", "scenes", "010-shore", "shots", "010-sky", "artifacts", "notes.json"))).toBeNull();
    expect(cutUnitAt(root, join(root, "..", "elsewhere", "artifacts", "cut.json"))).toBeNull();
  });
});

describe("keeping a held cut is a person's act, and journaled (ADR-0073, ADR-0068, ADR-0070)", () => {
  it("refuses the agent's credential, keeps it for a person, and says so in the unit's journal", async () => {
    const { app, file, againstTheLock, view } = await gateway();
    writeFileSync(file, againstTheLock()); // as an agent with a shell would
    expect((await view()).outside).toMatchObject({ held: true });

    const byAgent = await app.inject({ method: "POST", url: `${SHOT}/cut/accept` });
    expect(byAgent.statusCode).toBe(403);
    expect(validateFilmUnits("FilmRefusal", byAgent.json())).toEqual([]);
    expect(byAgent.json().error).toBe("operator");
    expect((await view()).outside).toMatchObject({ held: true });
    // Nor does the agent's whole cut release it.
    const whole = JSON.parse(readFileSync(file, "utf-8"));
    const refused = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { expectedRevision: 1, cut: whole } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("outside-change");

    const journal = `${SHOT_LEVEL}/journal`;
    const before = (await app.inject({ method: "GET", url: journal })).json().events.length;
    const kept = await app.inject({ method: "POST", url: `${SHOT}/cut/accept`, headers: OPERATOR });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(validateFilmCut("CutAnswer", kept.json())).toEqual([]);
    expect(kept.json()).toMatchObject({ outside: null, cut: { revision: 1 } });
    const events = (await app.inject({ method: "GET", url: journal })).json().events;
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)).toMatchObject({
      type: "cut-changed", actor: "human",
      data: { change: "accept", revision: 1, previousRevision: 1, clips: 2, tracks: 2, touched: ['clip "held"'], origin: "human" },
    });

    // Nothing to keep: answered, and nothing journaled.
    const again = await app.inject({ method: "POST", url: `${SHOT}/cut/accept`, headers: OPERATOR });
    expect(again.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: journal })).json().events).toHaveLength(before + 1);
  });
});
