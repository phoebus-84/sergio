// What one request may add to a unit's journal: a text that is asked for a line
// is refused when it is longer than a journal keeps, by the name of its field, and
// whatever a request holds, its lines stay short.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { GatewayApart, LEVELS, type Answer, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
  await gateway.loadTools();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

/** As long as a request takes one. */
const LONG = "x".repeat(900_000);
/** The most one request's lines may come to, of what it was sent: a few texts at their most, and the names of its files. */
const MOST = 256 * 1024;
const SHOT = LEVELS["a shot"]!, EPISODE = LEVELS["an episode"]!;
const journals = (): number => readdirSync(gateway.at(), { recursive: true }).map(String).filter((name) => name.endsWith("events.jsonl")).reduce((sum, name) => sum + statSync(gateway.at(name)).size, 0);
const post = (url: string, body: object, method = "POST") => ({ method, url, body });
const lease = async (who: Who): Promise<string> => {
  const claimed = await gateway.ask(who, post(`${SHOT.unit}/stages/plan/claim`, {}));
  const id = claimed === "no answer" ? undefined : (claimed.body.outcome?.leaseId as string | undefined);
  expect(id, JSON.stringify(claimed)).toBeTypeOf("string");
  return id!;
};
const closing = (body: object) => async (who: Who): Promise<Answer> => gateway.ask(who, post(`${SHOT.unit}/stages/plan/complete`, { leaseId: await lease(who), ...body }));
const sent = (url: string, body: object, method?: string) => (who: Who): Promise<Answer> => gateway.ask(who, post(url, body, method));

/** Each door that puts a text of the request in a line, with the field's name. */
const TEXTS: Record<string, [field: string, ask: (who: Who) => Promise<Answer>]> = {
  "a claim given back": ["reason", closing({ released: true, reason: LONG })],
  "a claim that failed": ["error", closing({ failed: true, error: LONG })],
  "a review asked for": ["note", sent(`${SHOT.unit}/stages/plan/approve`, { request: true, note: LONG })],
  "an approval": ["note", sent(`${SHOT.unit}/stages/plan/approve`, { note: LONG })],
  "a rejection": ["note", sent(`${SHOT.unit}/stages/plan/reject`, { note: LONG })],
};
describe.each(Object.entries(TEXTS))("%s", (_what, [field, ask]) => {
  it.each(["agent", "person"] as const)("with a text longer than a journal keeps, by the %s: it is refused by the field's name, and no line has it", async (who) => {
    const answer = await gateway.answered(field, ask(who));
    expect(JSON.stringify(answer.body)).toMatch(new RegExp(`\\\\"${field}\\\\" is 900000 bytes, over the 8192 that a journal keeps of one`));
    expect(journals()).toBeLessThan(4_000);
  });
});

/** Doors whose request may hold as much, and whose line has little or none of it. */
const REST: Record<string, (who: Who) => Promise<Answer>> = {
  "an episode's title": sent("/api/channels/lessons/series/physics/episodes", { slug: "three", title: LONG }),
  "a film's title": sent("/api/films", { slug: "sea", title: LONG }),
  "a scene's title": sent("/api/films/tide/scenes", { slug: "pier", title: LONG }),
  "a shot's title": sent("/api/films/tide/scenes/shore/shots", { slug: "three", title: LONG, source: "generated" }),
  "a manifest's title": sent("/api/films/tide/units/shore/one/manifest", { title: LONG }, "PUT"),
  "a file's text": sent(`${SHOT.files}/files`, { path: "long.md", content: LONG }, "PUT"),
  "a file's name": sent(`${SHOT.files}/files`, { path: `${LONG}.md`, content: "x" }, "PUT"),
  "a move": sent(`${SHOT.files}/move`, { from: "notes.md", to: LONG }),
  "a remark": sent(`${SHOT.unit}/reviews`, { title: LONG, body: LONG.slice(0, 100), anchor: { kind: "general" } }),
  "a reservation let go": sent(`${SHOT.unit}/budget/reservations/res_01HZZZZZZZZZZZZZZZZZZZZZZZ/release`, { note: LONG }),
  "a claim's holder": sent(`${EPISODE.unit}/stages/research/claim`, { holder: LONG }),
  "a layout sheet's review": sent(`${EPISODE.unit}/layout-sheet/review`, { decision: "approved", note: LONG }),
  "a run of a tool": sent(`${EPISODE.unit}/tool-runs`, { tool: "pva_check_provenance", params: { text: LONG } }),
};
it.each(Object.entries(REST))("%s, as long as a request takes one, adds no long line to a journal", async (what, ask) => {
  for (const who of ["agent", "person"] as const) {
    gateway.library();
    await gateway.answered(what, ask(who));
    expect(journals(), `${what}, by the ${who}`).toBeLessThan(MOST);
  }
});

it("a stage done with more files than a line holds is not recorded, says so, and its claim stays open", async () => {
  const folder = `artifacts/${"d".repeat(200)}/${"e".repeat(200)}/${"f".repeat(200)}/${"g".repeat(200)}`;
  const outputs = Array.from({ length: 500 }, (_, i) => `${folder}/${i}.txt`);
  for (const file of outputs) gateway.put(`${SHOT.at}/${file}`, "x");
  const leaseId = await lease("agent");
  const before = journals();
  const complete = (files: string[]) => gateway.answered("a completion", gateway.ask("agent", post(`${SHOT.unit}/stages/plan/complete`, { leaseId, outputs: files })));
  gateway.put(`${SHOT.at}/artifacts/shot-plan.md`, "# Plan\n");
  const many = await complete([...outputs, "artifacts/shot-plan.md"]);
  expect(many.body.outcome, JSON.stringify(many.body).slice(0, 600)).toMatchObject({ status: "blocked", reason: expect.stringMatching(/names 501 files, more than a line of a journal holds.*the claim is still open/) });
  expect(journals()).toBe(before);
  expect((await complete(["artifacts/shot-plan.md"])).body.outcome).toMatchObject({ status: "completed" });
});
