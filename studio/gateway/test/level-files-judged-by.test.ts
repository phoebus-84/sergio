// A change that is judged by a file of a level, or that reads one on its way, where
// that is not a regular file: the change is refused or made, and answered, to the
// agent and to a person, and the gateway goes on answering. Its text is not written
// through what stands there.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, NO_FILE, hasPipes, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

/** More of the changes that ask whether a unit is under way are in who-decides-not-a-file.test.ts. */
const beside = (files: string): Request => ({ method: "PUT", url: `${files}/files`, body: { path: "other.md", content: "b" } });
interface Judged { file: string; by: Record<string, Request[]> }
const units = (of: (unit: string) => Request[]): Record<string, Request[]> => Object.fromEntries(Object.entries(LEVELS).filter(([, { unit }]) => unit !== undefined).map(([level, { unit }]) => [level, of(unit!)]));
const every = (of: (files: string) => Request[]): Record<string, Request[]> => Object.fromEntries(Object.entries(LEVELS).map(([level, { files }]) => [level, of(files)]));
/** A unit moved by its parent's files: beside its others, and set aside. */
const moved = (...kept: string[]): Record<string, Request[]> => Object.fromEntries(["an episode", "a scene", "a shot"].map((level) => {
  const { url, path } = LEVELS[level]!.parent!;
  return [level, kept.map((name) => ({ method: "POST", url: `${url}/move`, body: { from: path, to: path.replace(/[^/]+$/, name) } }))];
}));
const control = (unit: string): Request => ({ method: "PUT", url: `/api/films/tide/units/${unit}/control`, body: {} });
const JUDGED: Record<string, Judged> = {
  "a unit's journal, and the unit moved or set aside": { file: "journal/events.jsonl", by: moved("kept", "_kept") },
  "a unit's pipeline.yaml, and the unit moved or set aside": { file: "pipeline.yaml", by: moved("kept", "_kept") },
  "a unit's pipeline.yaml, and who decides asked to change in nothing": { file: "pipeline.yaml", by: { "a film": [control("_/_")], "a scene": [control("shore/_")], "a shot": [control("shore/one")] } },
  "a unit's journal, and who decides asked to change in nothing": { file: "journal/events.jsonl", by: { "a film": [control("_/_")], "a scene": [control("shore/_")], "a shot": [control("shore/one")] } },
  "a unit's journal, and the unit run": { file: "journal/events.jsonl", by: units((unit) => [{ method: "POST", url: `${unit}/execute`, body: {} }]) },
  "a unit's journal, and a stage taken or a take kept": { file: "journal/events.jsonl", by: units((unit) => [
    { method: "POST", url: `${unit}/stages/research/claim`, body: {} },
    { method: "POST", url: `${unit}/stages/research/approve`, body: {} },
  ]) },
  "the record of a reference, and a cut laid beside it": { file: "references/a.reference.json", by: {
    "a film": [{ method: "POST", url: "/api/films/tide/units/shore/one/cut/assemble", body: {} }], "a scene": [{ method: "POST", url: "/api/films/tide/units/shore/one/cut/assemble", body: {} }], "a shot": [{ method: "POST", url: "/api/films/tide/units/shore/one/cut/assemble", body: {} }],
  } },
  "a unit's pipeline.yaml, and a stage taken": { file: "pipeline.yaml", by: units((unit) => [{ method: "POST", url: `${unit}/stages/research/claim`, body: {} }]) },
  "a review, and it resolved": { file: "reviews/f.json", by: units((unit) => [
    { method: "PATCH", url: `${unit}/reviews/f/resolve`, body: {} },
  ]) },
  "the record of a reference, and a file moved": { file: "references/a.reference.json", by: every((files) => [beside(files), { method: "POST", url: `${files}/move`, body: { from: "references/a.reference.json", to: "references/b.reference.json" } }]) },
  "a manifest of assets, and it moved or taken away": { file: "assets/manifest.json", by: every((files) => [
    { method: "POST", url: `${files}/move`, body: { from: "assets/manifest.json", to: "assets/kept.json" } }, { method: "DELETE", url: `${files}/files?path=assets/manifest.json` },
  ]) },
  "a text, and it moved, written over or taken away": { file: "words.md", by: every((files) => [
    { method: "POST", url: `${files}/move`, body: { from: "words.md", to: "kept.md" } }, { method: "PUT", url: `${files}/files`, body: { path: "words.md", content: "b" } }, { method: "DELETE", url: `${files}/files?path=words.md` },
  ]) },
  "the manifest of a film's scene, and a shot made in it": { file: "scene.yaml", by: { "a scene": [{ method: "POST", url: "/api/films/tide/scenes/shore/shots", body: { slug: "three", title: "Three", source: "generated" } }] } },
  "the manifest of a film, and a scene made in it": { file: "film.yaml", by: { "a film": [{ method: "POST", url: "/api/films/tide/scenes", body: { slug: "pier", title: "Pier" } }] } },
  "the style of a series, and another asked for": { file: "style/style.json", by: { "a series": [{ method: "POST", url: "/api/style/lessons/physics", body: { style: "flat-minimal" } }], "a film": [{ method: "POST", url: "/api/style/tide/_", body: { style: "flat-minimal" } }] } },
};

describe.skipIf(!hasPipes).each(Object.entries(JUDGED))("%s", (_what, { file, by }) => {
  describe.each(Object.entries(by))("of %s", (level, requests) => {
    it.each(Object.entries(NO_FILE))("that is %s: answered, and so is what comes after", async (kind, make) => {
      for (const request of requests) {
        for (const who of ["agent", "person"] as const) {
          gateway.library();
          if (request.url.endsWith("/cut/assemble")) gateway.put("tide/film.yaml", "title: Tide\nformat: { width: 1920, height: 1080, fps: 24 }\n");
          gateway.put("tide/scenes/shore/shots/one/assets/i.png", "a picture");
          gateway.put("tide/scenes/shore/shots/one/assets/manifest.json", { version: 1, assets: [{ id: "i", path: "assets/i.png", type: "image", kind: "image" }] });
          gateway.stand(`${LEVELS[level]!.at}/${file}`, make);
          const answer = await gateway.answered(`${file} of ${level}, ${kind}: ${request.method} ${request.url} by the ${who}`, gateway.ask(who, request));
          expect([200, 201, 400, 403, 404, 409, 422, 500], JSON.stringify(answer.body)).toContain(answer.status);
          if (request.url.endsWith("/control") && file === "pipeline.yaml") expect(answer, JSON.stringify(answer.body)).toMatchObject({ status: 409, body: { error: kind.includes("link") ? "outside" : "unreadable" } });
        }
      }
    });
  });
});
