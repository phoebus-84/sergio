// GET {level}/research/sources and …/references (ADR-0095): what a level sees,
// in the contracts' shape, for a channel's levels as for a film's.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { referenceRecordPath, sourceRecordPath, validateResearch } from "@studio/contracts/src/research.mjs";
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
