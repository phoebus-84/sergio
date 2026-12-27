// ---------------------------------------------------------------------------
// The footage log, of a film and of a series' episode (ADR-0050, ADR-0099)
// ---------------------------------------------------------------------------
// One log by one set of functions: the same cases are asked of both.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FOOTAGE_ROUTES, validateFootage } from "@studio/contracts/src/footage-answers.mjs";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { createFilm, createScene } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const OF = {
  "a film": { base: "/api/films/tide", route: "/api/films/:film", folder: "tide" },
  "an episode": { base: "/api/channels/kitchen/series/basics/episodes/bread", route: "/api/channels/:channel/series/:series/episodes/:episode", folder: "kitchen/series/basics/episodes/bread" },
};

async function studio() {
  const root = mkdtempSync(join(tmpdir(), "gw-footage-"));
  const keys = mkdtempSync(join(tmpdir(), "gw-footage-keys-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }), () => rmSync(keys, { recursive: true, force: true }));
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  mkdirSync(join(root, "kitchen/series/basics/episodes/bread/artifacts"), { recursive: true });
  const card = mkdtempSync(join(tmpdir(), "gw-footage-card-"));
  cleanups.push(() => rmSync(card, { recursive: true, force: true }));
  if (hasFfmpeg) spawnSync("ffmpeg", ["-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", "-pix_fmt", "yuv420p", join(card, "Dawn take.mp4")]);
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.agentChoiceFile = join(keys, "agent-choice.json");
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token);
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const changed: string[] = [];
  gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => { if (event.type === "file-changed") changed.push(String(event.data.path)); } });
  const ask = async (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
    const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${operator}` }, ...(payload ? { payload } : {}) });
    if (answer.statusCode >= 400) expect(validateGatewayError(answer.json()), answer.body).toEqual([]);
    return { status: answer.statusCode, body: answer.json() };
  };
  return { root, clip: join(card, "Dawn take.mp4"), card, ask, changed };
}

describe.skipIf(!hasFfmpeg)("the footage log", () => {
  for (const [whose, { base, route, folder }] of Object.entries(OF)) {
    const held = (method: string, tail: string, body: unknown) =>
      expect(validateFootage(FOOTAGE_ROUTES[`${method} ${route}/footage${tail}` as keyof typeof FOOTAGE_ROUTES], body), JSON.stringify(body)).toEqual([]);

    it(`of ${whose}: a clip is brought in, listed with its addresses, noted, and said on the event stream`, { timeout: 60_000 }, async () => {
      const s = await studio();
      expect((await s.ask("GET", `${base}/footage`)).body).toEqual([]);
      const said = { scene: "The harbour, before the boats", shot: "wide / 2" };
      const brought = await s.ask("POST", `${base}/footage`, { files: [s.clip], origin: "camera", tags: ["wide"], ...said });
      expect(brought.status, JSON.stringify(brought.body)).toBe(201);
      held("POST", "", brought.body);
      const { clip } = brought.body.results[0];
      expect(clip).toMatchObject({ originalName: "Dawn take.mp4", kind: "video", width: 160, linked: false, ...said });
      for (const file of [clip.path, clip.sheet, clip.proxy, "footage/catalog.json"]) expect(existsSync(join(s.root, folder, file)), file).toBe(true);

      const { body: log } = await s.ask("GET", `${base}/footage`);
      held("GET", "", log);
      expect(log).toEqual([{ ...clip, url: `/library/${folder}/${clip.path}`, proxyUrl: `/library/${folder}/${clip.proxy}`, sheetUrl: `/library/${folder}/${clip.sheet}` }]);

      const again = await s.ask("POST", `${base}/footage`, { files: [s.clip] });
      expect(again.body.results[0]).toMatchObject({ added: false, clip: { id: clip.id } });

      const noted = await s.ask("PATCH", `${base}/footage/${clip.id}`, { notes: "the good one", tags: ["select"] });
      held("PATCH", "/:clip", noted.body);
      expect(noted.body).toEqual({ ...clip, notes: "the good one", tags: ["select"] });
      expect(JSON.parse(readFileSync(join(s.root, folder, "footage/catalog.json"), "utf-8")).clips).toEqual([noted.body]);
      for (let i = 0; i < 100 && !s.changed.includes(`${folder}/footage/catalog.json`); i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(s.changed).toContain(`${folder}/footage/catalog.json`);
    });

    it(`of ${whose}: a file that is not there, a relative path, a clip there is not and no file at all are refused`, async () => {
      const s = await studio();
      for (const [method, tail, body, status, error] of [
        ["POST", "", { files: [join(s.card, "missing.mp4")] }, 404, "missing-file"],
        ["POST", "", { files: ["Dawn take.mp4"] }, 400, "bad-input"],
        ["POST", "", { files: [] }, 400, "bad-input"],
        ["PATCH", "/nowhere-0123abcd", { notes: "x" }, 404, "no-footage"],
        ["PATCH", "/nowhere-0123abcd", {}, 404, "no-footage"],
      ] as const) expect(await s.ask(method, `${base}/footage${tail}`, body), JSON.stringify(body)).toMatchObject({ status, body: { error } });
      expect((await s.ask("GET", `${base}/footage`)).body).toEqual([]);
    });
  }

  for (const [whose, { base, route }] of Object.entries(OF)) {
    it(`of ${whose}: a file that is no media is refused by its name, and those beside it come in`, { timeout: 60_000 }, async () => {
      const s = await studio();
      const text = join(s.card, "shopping list.mp4");
      writeFileSync(text, "milk, bread");
      const refused = (index: number) => ({ index, file: "shopping list.mp4", error: "unreadable-media", message: expect.stringMatching(/^shopping list\.mp4 is not media FFmpeg can read/) });
      const none = await s.ask("POST", `${base}/footage`, { files: [text] });
      expect(none).toMatchObject({ status: 422, body: { error: "unreadable-media", message: expect.stringMatching(/^shopping list\.mp4 is not media/), details: { refused: [refused(0)] } } });
      expect(none.body.retryable).toBeUndefined();
      expect((await s.ask("GET", `${base}/footage`)).body).toEqual([]);

      const some = await s.ask("POST", `${base}/footage`, { files: [text, s.clip], proxy: false, sheet: false });
      expect(some).toMatchObject({ status: 201, body: { results: [{ added: true, clip: { originalName: "Dawn take.mp4" } }], refused: [refused(0)] } });
      expect(validateFootage(FOOTAGE_ROUTES[`POST ${route}/footage` as keyof typeof FOOTAGE_ROUTES], some.body)).toEqual([]);
      for (const { body } of [none, some]) expect(JSON.stringify(body)).not.toContain(s.card);
      // A file that is not there ends the request, whatever was met before it; and with no FFprobe no file is said to be no media.
      expect(await s.ask("POST", `${base}/footage`, { files: [text, join(s.card, "missing.mp4")] })).toMatchObject({ status: 404, body: { error: "missing-file" } });
      vi.stubEnv("PATH", s.card);
      const blind = await s.ask("POST", `${base}/footage`, { files: [text] }).finally(() => vi.unstubAllEnvs());
      expect(blind).toMatchObject({ status: 503, body: { error: "FFMPEG_UNAVAILABLE", message: expect.stringContaining("FFprobe is not on the gateway's machine") } });
      expect((await s.ask("GET", `${base}/footage`)).body.map((clip: { originalName: string }) => clip.originalName)).toEqual(["Dawn take.mp4"]);
    });

    it(`of ${whose}: a note says what a person says of a clip, and nothing the ingest found`, { timeout: 60_000 }, async () => {
      const s = await studio();
      const { clip } = (await s.ask("POST", `${base}/footage`, { files: [s.clip], proxy: false, sheet: false })).body.results[0];
      const computed = {
        id: "other", path: "../../elsewhere.mp4", hash: `sha256:${"0".repeat(64)}`, proxy: "/elsewhere.mp4", sheet: "footage/x.jpg", linked: true, bytes: 1, kind: "audio",
        durationSeconds: 1, width: 1, height: 1, fps: 1, videoCodec: "x", audio: null, originalName: "x", ingestedAt: "2026-01-01T00:00:00.000Z", segments: [], loudness: {},
      };
      for (const [field, value] of Object.entries(computed)) {
        expect(await s.ask("PATCH", `${base}/footage/${clip.id}`, { notes: "beside it", [field]: value }), field).toMatchObject({ status: 400, body: { error: "bad-input", message: expect.stringContaining(field) } });
      }
      for (const body of [{ scene: { a: 1 } }, { tags: "sea" }, { notes: 3 }, { origin: "dream" }]) {
        expect(await s.ask("PATCH", `${base}/footage/${clip.id}`, body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "bad-input" } });
      }
      expect((await s.ask("GET", `${base}/footage`)).body).toMatchObject([clip]);
      const said = { tags: ["sea"], notes: "the good one", licence: "the studio's", origin: "stock", scene: "INT. KITCHEN / DAY", shot: "3/4" };
      expect((await s.ask("PATCH", `${base}/footage/${clip.id}`, said)).body).toEqual({ ...clip, ...said });
    });
  }

  for (const [whose, { base, folder }] of Object.entries(OF)) {
    it(`of ${whose}: a picture its project keeps as a reference only is no footage, by either name (ADR-0095)`, async () => {
      const s = await studio();
      const still = Buffer.from("a frame");
      const project = join(s.root, folder.split("/")[0]!);
      mkdirSync(join(project, "references"), { recursive: true });
      writeFileSync(join(project, "references/ferry.png"), still);
      writeFileSync(join(project, referenceRecordPath("ferry")), JSON.stringify({
        apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
        file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(still).digest("hex")}`, bytes: still.length, mime: "image/png", width: 2, height: 2 },
        from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
      }));
      writeFileSync(join(s.card, "copy.png"), still);
      for (const file of [join(project, "references/ferry.png"), join(s.card, "copy.png")]) {
        expect(await s.ask("POST", `${base}/footage`, { files: [file] }), file).toMatchObject({ status: 409, body: { error: "reference-only" } });
      }
      expect((await s.ask("GET", `${base}/footage`)).body).toEqual([]);
    });
  }

  it("of an episode: a body to bring files in that is not one is refused", async () => {
    const s = await studio();
    expect(await s.ask("POST", `${OF["an episode"].base}/footage`, { files: [s.clip], signal: {} })).toMatchObject({ status: 400 });
  });

  it("of an episode: what a clip was shot for is a person's text, and the unit is a name (ADR-0097)", async () => {
    const s = await studio();
    const { base } = OF["an episode"];
    const said = { scene: "INT. KITCHEN / DAY", shot: "3/4" };
    const brought = await s.ask("POST", `${base}/footage`, { files: [s.clip], proxy: false, sheet: false, ...said });
    expect(brought).toMatchObject({ status: 201, body: { results: [{ clip: said }] } });
    const clip = `${base}/footage/${brought.body.results[0].clip.id}`;
    expect(await s.ask("PATCH", clip, { scene: said.shot, shot: said.scene })).toMatchObject({ status: 200, body: { scene: "3/4", shot: "INT. KITCHEN / DAY" } });
    // The same routes, the unit's name this time: a slash after it, as `inject` resolves a bare `..`.
    const refused = { status: 400, body: { error: "BAD_REQUEST", details: { reason: "UNIT_NAME" } } };
    for (const [method, url, body] of [["POST", `${base}/footage`, { files: [s.clip], ...said }], ["PATCH", clip, said]] as const) {
      expect(await s.ask(method, url.replace("/bread/", "/..%2Fbread/"), body)).toMatchObject(refused);
      expect(await s.ask(method, `${url}?episode=..`, body)).toMatchObject(refused);
    }
    expect((await s.ask("GET", `${base}/footage`)).body).toMatchObject([{ scene: "3/4", shot: "INT. KITCHEN / DAY" }]);
  });

  it("of a unit that is not there is refused; a film's is one log by either prefix, and a scene has none of its own", async () => {
    const s = await studio();
    expect(await s.ask("GET", "/api/channels/kitchen/series/basics/episodes/nowhere/footage")).toMatchObject({ status: 404, body: { error: "no-unit" } });
    await s.ask("POST", "/api/films/tide/footage", { files: [s.clip], proxy: false, sheet: false });
    const film = (await s.ask("GET", "/api/films/tide/footage")).body;
    expect(film).toHaveLength(1);
    expect((await s.ask("GET", "/api/channels/tide/series/_/episodes/_/footage")).body).toEqual(film);
    expect(await s.ask("GET", "/api/channels/tide/series/010-shore/episodes/_/footage")).toMatchObject({ status: 400, body: { error: "bad-unit" } });
  });
});
