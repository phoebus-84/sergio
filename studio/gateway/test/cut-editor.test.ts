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

  const put = async (key: string, body: unknown) => {
    const response = await fetch(`${base}${CUT}`, {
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
});
