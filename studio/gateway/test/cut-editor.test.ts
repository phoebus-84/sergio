// ---------------------------------------------------------------------------
// Who edits a cut is the credential the edit came with (#229)
// ---------------------------------------------------------------------------
// PUT …/cut with operations used to edit as a person whatever key it was
// sent with, so the gateway token, the agent's, could change a clip a person
// locked. The operator key is a person's; the gateway token is the agent's,
// and the agent's edit is held to the lock as the agent's own tools are.
// Through a started gateway, so that the credential is the auth
// middleware's, not a test's header.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot, editCut, readCut, shotUnit } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const CUT = "/api/films/tide/units/010-shore/010-sky/cut";

describe("an edit of a cut, by its credential", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let operatorKey: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-cut-editor-"));
    keys = mkdtempSync(join(tmpdir(), "gw-cut-editor-keys-"));
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    // A clip a person locked, and one nobody did.
    editCut(root, shotUnit("tide", "010-shore", "010-sky"), [
      { op: "add-clip", track: "v1", clip: { id: "mine", source: { color: "#203050" }, duration: 24, locked: true } },
      { op: "add-clip", track: "v1", clip: { id: "open", source: { color: "#305020" }, duration: 24 } },
    ], { editor: "person" });
    // A shot whose cut a ripple of the agent's would move a locked clip in.
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
    editCut(root, shotUnit("tide", "010-shore", "020-sea"), [
      { op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#203050" }, duration: 24, locked: true, at: 0 } },
      { op: "add-clip", track: "v1", clip: { id: "b", source: { color: "#305020" }, duration: 24, at: 24 } },
      { op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#502030" }, duration: 24, locked: true, at: 72 } },
      { op: "add-track", track: { id: "v2", kind: "video" } },
      { op: "add-clip", track: "v2", clip: { id: "e", source: { color: "#505050" }, duration: 12, at: 0 } },
    ], { editor: "person" });
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    operatorKey = resolveOperatorKey(config.operatorKey.file);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  const put = async (key: string, body: unknown, url = CUT) => {
    const response = await fetch(`${base}${url}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as { message?: string; cut?: { revision: number } } };
  };
  const clip = (id: string) => readCut(root, shotUnit("tide", "010-shore", "010-sky")).cut!.tracks[0]!.clips.find((c) => c.id === id)!;

  it("refuses the gateway token's edit of a clip a person locked, as the agent's tools are refused", async () => {
    const refused = await put(token, { expectedRevision: 1, ops: [{ op: "set-clip", clip: "mine", set: { duration: 12 } }] });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/clip "mine" is locked by a person/);
    expect(clip("mine").duration).toBe(24);
    expect((await put(token, { expectedRevision: 1, ops: [{ op: "set-clip", clip: "open", set: { locked: true } }] })).body.message)
      .toMatch(/only a person locks or unlocks/);
    // What nobody locked, the agent edits.
    const open = await put(token, { expectedRevision: 1, ops: [{ op: "set-clip", clip: "open", set: { duration: 36 } }] });
    expect(open.status).toBe(200);
    expect(clip("open").duration).toBe(36);
  });

  it("edits it with the operator key, a person's", async () => {
    const edited = await put(operatorKey, { expectedRevision: 2, ops: [{ op: "set-clip", clip: "mine", set: { duration: 12 } }] });
    expect(edited.status).toBe(200);
    expect(edited.body.cut?.revision).toBe(3);
    expect(clip("mine")).toMatchObject({ duration: 12, locked: true });
  });

  it("moves no clip a person locked by a ripple of the gateway token's, and makes no locked clip in a track it adds", async () => {
    const SEA = "/api/films/tide/units/010-shore/020-sea/cut";
    const sea = () => readCut(root, shotUnit("tide", "010-shore", "020-sea")).cut!;
    const where = () => Object.fromEntries(sea().tracks.flatMap((track) => track.clips.map((c) => [c.id, `${track.id}@${c.at}`])));
    const before = where();
    const revision = sea().revision!;
    const clip = (id: string, extra: Record<string, unknown> = {}) => ({ id, source: { color: "#101010" }, duration: 24, ...extra });
    const refusals: Array<[unknown, RegExp]> = [
      // A clip put in at frame 0, rippling what follows: the locked a would move.
      [{ op: "add-clip", track: "v1", clip: clip("n", { at: 0 }), ripple: true }, /clip "a" is locked by a person/],
      // b taken out, closing its gap: the locked c would move back.
      [{ op: "remove-clip", clip: "b", ripple: true }, /clip "c" is locked by a person/],
      // b moved, rippling the track it leaves: c would move back.
      [{ op: "move-clip", clip: "b", at: 200, ripple: true }, /clip "c" is locked by a person/],
      // e moved onto v1 at 48, rippling the track it goes to: c would move on.
      [{ op: "move-clip", clip: "e", track: "v1", at: 48, ripple: true }, /clip "c" is locked by a person/],
      // A track added with a locked clip in it.
      [{ op: "add-track", track: { id: "v3", kind: "video", clips: [clip("m", { at: 0, locked: true })] } }, /only a person locks or unlocks/],
    ];
    for (const [op, message] of refusals) {
      const refused = await put(token, { expectedRevision: revision, ops: [op] }, SEA);
      expect([refused.status, refused.body.message], JSON.stringify(op)).toEqual([400, expect.stringMatching(message)]);
    }
    expect(where()).toEqual(before);
    expect(sea().revision).toBe(revision);
    // A ripple that moves no locked clip is the agent's to make.
    const after = await put(token, { expectedRevision: revision, ops: [{ op: "add-clip", track: "v1", clip: clip("late", { at: 100 }), ripple: true }] }, SEA);
    expect(after.status).toBe(200);
    // The operator key ripples a person's locked clip.
    const person = await put(operatorKey, { expectedRevision: revision + 1, ops: [{ op: "add-clip", track: "v1", clip: clip("n", { at: 0 }), ripple: true }] }, SEA);
    expect(person.status).toBe(200);
    expect(where()).toMatchObject({ a: "v1@24", c: "v1@96" });
  });
});
