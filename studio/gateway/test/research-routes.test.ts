// GET {level}/research/sources and …/references (ADR-0095): what a level sees,
// in the contracts' shape, for a channel's levels as for a film's.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { referenceRecordPath, sourceRecordPath, validateResearch } from "@studio/contracts/src/research.mjs";
import { EventBus } from "../src/events/bus.js";
import { registerEditorRoutes, registerChannelFileRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerResearchRoutes } from "../src/routes/research.js";

let root: string;
let app: FastifyInstance;
const put = (path: string, content: unknown) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
const source = (id: string) => ({ apiVersion: "studio.video/v1alpha1", kind: "ResearchSource", id, type: "note", title: id, addedAt: "2026-01-10T10:00:00Z", addedBy: "human" });
const reference = (id: string) => ({
  apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id, use: "reference-only", useSetBy: "human",
  file: { path: `references/${id}.png`, hash: `sha256:${"a".repeat(64)}`, bytes: 1, mime: "image/png", width: 1, height: 1 },
  from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "gw-research-"));
  put("tide/film.yaml", "title: Tide\n");
  for (const [top, middle, own] of [["lessons", "series/physics", "episodes/tides"], ["tide", "scenes/010-shore", "shots/010-sky"]]) {
    put(`${top}/${sourceRecordPath("top")}`, source("top"));
    put(`${top}/sources/storm/README.md`, "pinned material");
    put(`${top}/${middle}/${sourceRecordPath("middle")}`, source("middle"));
    put(`${top}/${middle}/${own}/${sourceRecordPath("own")}`, source("own"));
    put(`${top}/${middle}/${referenceRecordPath("ferry")}`, reference("ferry"));
    put(`${top}/${middle}/${own}/references/loose.png`, "x");
  }
  app = Fastify();
  registerResearchRoutes(app, { root });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});
const get = async (url: string) => {
  const answer = await app.inject(url);
  return { status: answer.statusCode, body: answer.json(), text: answer.body };
};

describe("what a level's research holds", () => {
  it.each([["an episode", "/api/channels/lessons", "/series/physics", "/episodes/tides"], ["a film's shot", "/api/channels/tide", "/series/010-shore", "/episodes/010-sky"]])("at each of the three levels, the nearest first: %s", async (_name, top, middle, own) => {
    const ids = async (url: string) => {
      const { status, body, text } = await get(`${url}/research/sources`);
      expect([status, validateResearch("ResearchSources", body)], text).toEqual([200, []]);
      expect(text).not.toContain(root);
      return body.sources.map((found: any) => found.source.id);
    };
    expect(await ids(top + middle + own)).toEqual(["own", "middle", "top"]);
    expect(await ids(top + middle)).toEqual(["middle", "top"]);
    expect(await ids(top)).toEqual(["top"]);

    const { status, body } = await get(`${top}${middle}${own}/research/references`);
    expect([status, validateResearch("ResearchReferences", body)]).toEqual([200, []]);
    expect(body).toMatchObject({ references: [{ path: "references/ferry.reference.json", pictureThere: false, reference: { id: "ferry" } }], unrecorded: [{ path: "references/loose.png" }], problems: [] });
  });

  it("a film's own levels are named with _ too, and reading makes nothing", async () => {
    expect((await get("/api/channels/tide/series/_/episodes/_/research/sources")).body.sources).toHaveLength(1);
    expect((await get("/api/channels/tide/series/010-shore/episodes/_/research/sources")).body.sources).toHaveLength(2);
    expect(readdirSync(join(root, "lessons")).sort()).toEqual(["research", "series", "sources"]);
  });

  it("refuses a level that is not there", async () => {
    for (const [url, status, error] of [
      ["/api/channels/nobody", 404, "CHANNEL_NOT_FOUND"], ["/api/channels/lessons/series/none", 404, "SERIES_NOT_FOUND"], ["/api/channels/tide/series/_/episodes/010-sky", 400, "BAD_REQUEST"],
      ["/api/channels/lessons/series/physics/episodes/none", 404, expect.stringMatching(/_NOT_FOUND$/)],
    ] as const) {
      const answer = await get(`${url}/research/sources`);
      expect([answer.status, answer.body.error], url).toEqual([status, error]);
    }
  });
});

describe("a reference's record is a person's to change, not the agent's", () => {
  const LEVELS = [
    ["channel", "/api/channels/:channel", "/api/channels/lessons", "lessons"], ["series", "/api/channels/:channel/series/:series", "/api/channels/lessons/series/physics", "lessons/series/physics"],
    ["episode", "/api/channels/:channel/series/:series/episodes/:episode", "/api/channels/tide/series/010-shore/episodes/010-sky", "tide/scenes/010-shore/shots/010-sky"],
  ] as const;
  const RECORD = referenceRecordPath("ferry");
  const FREE = JSON.stringify({ ...reference("ferry"), use: "free", from: { kind: "own-file" } });

  it.each(LEVELS)("write, make, upload, move, delete and restore, at a %s", async (level, prefix, url, folder) => {
    const files = Fastify();
    await files.register((await import("@fastify/multipart")).default);
    files.decorateRequest("principal", "agent");
    files.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
    registerWorkspaceFileRoutes(files, { root, level, prefix, bus: new EventBus() });
    if (level === "channel") registerChannelFileRoutes(files, root);
    else if (level === "series") registerSeriesFileRoutes(files, root);
    else registerEditorRoutes(files, { root, bus: new EventBus() });
    const ask = async (method: "PUT" | "POST" | "DELETE", at: string, payload: unknown, who: "agent" | "operator") => {
      const answer = await files.inject({ method, url: `${url}${at}`, headers: { "x-test-principal": who, ...(payload ? { "content-type": "application/json" } : {}) }, ...(payload ? { payload: JSON.stringify(payload) } : {}) });
      return [answer.statusCode, answer.json().error];
    };
    try {
      put(`${folder}/${RECORD}`, reference("ferry"));
      put(`${folder}/notes/free.json`, FREE);
      const was = () => readFileSync(join(root, folder, RECORD), "utf-8");
      const before = was();
      // An earlier version, made by the person, for the restore.
      expect((await ask("PUT", "/files", { path: RECORD, content: FREE }, "operator"))[0]).toBe(200);
      expect((await ask("PUT", "/files", { path: RECORD, content: before }, "operator"))[0]).toBe(200);
      const { revisions } = (await files.inject(`${url}/revisions?path=${RECORD}`)).json();
      const free = revisions.find((one: { size: number }) => one.size === Buffer.byteLength(FREE))!.id;

      const refused = [403, "operator"];
      const form = "--b\r\nContent-Disposition: form-data; name=\"dir\"\r\n\r\nreferences\r\n--b\r\nContent-Disposition: form-data; name=\"f\"; filename=\"ferry.reference.json\"\r\n\r\n{}\r\n--b--\r\n";
      expect(await ask("PUT", "/files", { path: RECORD, content: FREE }, "agent")).toEqual(refused);
      expect(await ask("PUT", `/file/${RECORD}`, { content: FREE }, "agent")).toEqual(refused);
      expect(await ask("POST", "/files", { path: referenceRecordPath("mine"), content: FREE }, "agent")).toEqual(refused);
      const upload = await files.inject({ method: "POST", url: `${url}/upload`, headers: { "content-type": "multipart/form-data; boundary=b" }, payload: form });
      expect([upload.statusCode, upload.json().error]).toEqual(refused);
      for (const [from, to] of [[RECORD, "notes/gone.json"], ["notes/free.json", referenceRecordPath("mine")], ["references", "elsewhere"], [RECORD, "references/ferry.txt"]]) {
        expect(await ask("POST", "/move", { from, to }, "agent"), `${from} to ${to}`).toEqual(refused);
      }
      expect(await ask("DELETE", `/files?path=${RECORD}`, undefined, "agent")).toEqual(refused);
      expect(await ask("DELETE", "/files?path=references&recursive=true", undefined, "agent")).toEqual(refused);
      expect(await ask("POST", "/revisions/restore", { path: RECORD, id: free }, "agent")).toEqual(refused);
      expect(was()).toBe(before);
      expect(readdirSync(join(root, folder, "references")).filter((name) => name.endsWith(".reference.json"))).toEqual(["ferry.reference.json"]);

      // Any other file there is the agent's to write; the record is the person's.
      expect((await ask("PUT", "/files", { path: "references/notes.md", content: "the light" }, "agent"))[0]).toBe(200);
      expect((await ask("DELETE", `/files?path=${RECORD}`, undefined, "operator"))[0]).toBe(200);
    } finally {
      await files.close();
    }
  });

  it("a level above, deleted or moved whole, takes the records in it: not by the agent", async () => {
    const files = Fastify();
    files.decorateRequest("principal", "agent");
    registerWorkspaceFileRoutes(files, { root, level: "channel", prefix: "/api/channels/:channel", bus: new EventBus() });
    try {
      const answer = await files.inject({ method: "DELETE", url: "/api/channels/lessons/files?path=series/physics&recursive=true" });
      expect([answer.statusCode, answer.json().error]).toEqual([403, "operator"]);
    } finally {
      await files.close();
    }
  });
});
