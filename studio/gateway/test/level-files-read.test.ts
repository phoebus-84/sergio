// A file the engine reads of a level, its journal, its pipeline, its manifest or a
// record of its work, that is not a regular file: it is said to be unreadable or is
// passed over, and the gateway goes on answering, whoever asks and whatever level it
// is of. By what a level has: an episode as a film's shot, a series and a channel as both.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, NO_FILE, hasPipes, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const get = (url: string): Request => ({ method: "GET", url });
/** Each reading of a file of a level: what the file is, its name there, and, by level, what reads it. */
const READ: Record<string, { file: string; by: Record<string, Request[]> }> = {
  "a journal": { file: "journal/events.jsonl", by: {
    "a channel": [get(`${LEVELS["a channel"]!.files}/journal`)],
    "a series": [get(`${LEVELS["a series"]!.files}/journal`)],
    ...units((unit) => [get(`${unit}/status`), get(`${unit}/budget`)]),
  } },
  "what a listing leaves out": { file: ".uiignore", by: Object.fromEntries(Object.entries(LEVELS).map(([level, { files }]) => [level, [get(`${files}/files`), get(`${files}/files?recursive=true`)]])) },
  "a pipeline.yaml": { file: "pipeline.yaml", by: {
    "a channel": [get(`${LEVELS["an episode"]!.unit}/status`)],
    "a series": [get(`${LEVELS["an episode"]!.unit}/status`), get(`${LEVELS["a series"]!.files}/episodes`)],
    ...units((unit) => [get(unit), get(`${unit}/status`)]),
  } },
  "the settings, asked who reviews a layout sheet": { file: "settings.yaml", by: {
    "a channel": [get(`${LEVELS["a channel"]!.files}/sheet-approval`), get(`${LEVELS["a series"]!.files}/sheet-approval`), { method: "PUT", url: `${LEVELS["a channel"]!.files}/sheet-approval`, body: { approval: "auto" } }],
    "a series": [get(`${LEVELS["a series"]!.files}/sheet-approval`), { method: "PUT", url: `${LEVELS["a series"]!.files}/sheet-approval`, body: { approval: "auto" } }],
  } },
  "the manifest of a film's level": { file: "film.yaml", by: { "a film": [get("/api/films"), get("/api/films/tide/tree"), get("/api/channels")] } },
  "the manifest of a scene": { file: "scene.yaml", by: { "a scene": [get("/api/films/tide/tree"), get("/api/channels/tide/series")] } },
  "the manifest of a shot": { file: "shot.yaml", by: { "a shot": [get("/api/films/tide/tree"), get("/api/channels/tide/series/shore/episodes")] } },
  "a report on a render": { file: "artifacts/qa-report.json", by: units((unit) => [get(unit)]) },
  "the pointer to a render": { file: "output/current.json", by: { "an episode": [get(LEVELS["an episode"]!.unit!)] } },
};
function units(of: (unit: string) => Request[]): Record<string, Request[]> {
  return Object.fromEntries(Object.entries(LEVELS).filter(([, { unit }]) => unit !== undefined).map(([level, { unit }]) => [level, of(unit!)]));
}

describe.skipIf(!hasPipes).each(Object.entries(READ))("%s", (_what, { file, by }) => {
  describe.each(Object.entries(by))("of %s", (level, requests) => {
    it.each(Object.entries(NO_FILE))("that is %s: who reads it is answered, and so is everybody else", async (kind, make) => {
      for (const request of requests) {
        gateway.library();
        gateway.stand(`${LEVELS[level]!.at}/${file}`, make);
        const answer = await gateway.answered(`${file} of ${level}, ${kind}: ${request.method} ${request.url}`, gateway.ask("person", request));
        expect(answer.status, JSON.stringify(answer.body)).toBeGreaterThanOrEqual(200);
      }
    });
  });
});

