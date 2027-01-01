// What one request may add to a unit's journal: a text that is asked for a line
// is refused when it is longer than a journal keeps, by the name of its field, and
// whatever a request holds, its lines stay short. A journal at its end says so, and
// stays where it is, with what was decided in it.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { GatewayApart, LEVELS, type Answer, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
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

/** Lines that say nothing of the unit's stages, until its journal is over `bytes` long. */
const grow = (bytes: number): void => {
  const at = gateway.at(SHOT.at, "journal/events.jsonl");
  const line = `${JSON.stringify({ type: "file-changed", data: { pad: "x".repeat(1_000_000) } })}\n`;
  appendFileSync(at, line.repeat(Math.ceil((bytes - statSync(at).size) / line.length)));
};
const FULL = 60 * 2 ** 20 + 1, OVER = 64 * 2 ** 20 + 1;
const AT = "journal/events.jsonl", PARENT = SHOT.parent!;
/** Each way a route would move a journal, take it away, or write over it: by its unit, and by the level that holds it. */
const DOORS: Record<string, (who: Who) => Promise<Answer>> = {
  "moved": sent(`${SHOT.files}/move`, { from: AT, to: "old.jsonl" }),
  "given another name": sent(`${SHOT.files}/move`, { from: AT, to: "journal/events-1.jsonl" }),
  "moved by its film": sent(`${PARENT.url}/move`, { from: `${PARENT.path}/${AT}`, to: "old.jsonl" }),
  "moved with its folder": sent(`${SHOT.files}/move`, { from: "journal", to: "old" }),
  "deleted": (who) => gateway.ask(who, { method: "DELETE", url: `${SHOT.files}/files?path=${AT}` }),
  "deleted by its film": (who) => gateway.ask(who, { method: "DELETE", url: `${PARENT.url}/files?path=${PARENT.path}/${AT}` }),
  "deleted with its folder": (who) => gateway.ask(who, { method: "DELETE", url: `${SHOT.files}/files?path=journal&recursive=true` }),
  "written": sent(`${SHOT.files}/files`, { path: AT, content: "" }, "PUT"),
  "written by its address": sent(`${SHOT.files}/file/${AT}`, { content: "" }, "PUT"),
  "made": sent(`${SHOT.files}/files`, { path: AT, content: "" }),
  "uploaded": (who) => gateway.upload(who, `${SHOT.files}/upload`, "journal", "events.jsonl", ""),
  "written over by a move": sent(`${SHOT.files}/move`, { from: "notes.md", to: AT }),
  "put back from a version": sent(`${SHOT.files}/revisions/restore`, { path: AT, id: "2027-01-01T00-00-00-000Z__0000000000000000" }),
};
const staysAtEachDoor = async (): Promise<void> => {
  const at = gateway.at(SHOT.at, AT), { ino, size } = statSync(at);
  for (const [what, ask] of Object.entries(DOORS)) {
    for (const who of ["agent", "person"] as const) {
      const answer = await gateway.answered(what, ask(who));
      expect([what, who, answer.status >= 400 && answer.status < 500], JSON.stringify(answer.body)).toEqual([what, who, true]);
      const now = statSync(at);
      expect([now.ino, now.size], `${what}, by the ${who}`).toEqual([ino, size]);
    }
  }
};

it.each([["full", FULL], ["longer than is read", OVER]])("a journal that is %s stays where it is at every door, and says so to who would claim", async (_long, bytes) => {
  grow(bytes);
  await staysAtEachDoor();
  const { body } = await gateway.answered("a claim", gateway.ask("person", post(`${SHOT.unit}/stages/plan/claim`, {})));
  expect(JSON.stringify(body)).toMatch(bytes === FULL ? /its journal is full: it is read up to 64 MiB.*The engine cannot set it aside yet/ : /could not be read: it is \d+ bytes, over the 67108864 that are read/);
});

/** A film's shots asked of a person at every stage, and what their plan stands at. */
const ASKS = readFileSync(new URL("../../pipelines/pipelines/film-shot.yaml", import.meta.url), "utf-8").replace("id: film-shot", "id: film-shot-own").replaceAll("review: none", "review: human").replace("autopilot: false", "autopilot: true");
it.each(["approved", "rejected", "waiting", "claimed"])("what was decided in a unit stays in its journal once that is full, and is work under way: a plan that is %s", async (stands) => {
  gateway.put("tide/pipelines/own.yaml", ASKS);
  gateway.put("tide/pipeline.yaml", "shots: film-shot-own\n");
  const stages = async () => (await gateway.answered("the status", gateway.ask("agent", { method: "GET", url: `${SHOT.unit}/status` }))).body.data.stages as { stageId: string; state: string; reviewOf?: string }[];
  const leaseId = await lease("agent");
  if (stands !== "claimed") {
    gateway.put(`${SHOT.at}/artifacts/shot-plan.md`, "# Plan\n");
    await gateway.answered("a completion", gateway.ask("agent", post(`${SHOT.unit}/stages/plan/complete`, { leaseId, outputs: ["artifacts/shot-plan.md"] })));
  }
  if (stands === "approved" || stands === "rejected") {
    const { reviewOf } = (await stages()).find(({ stageId }) => stageId === "plan")!;
    const { body } = await gateway.answered("a decision", gateway.ask("person", post(`${SHOT.unit}/stages/plan/${stands === "approved" ? "approve" : "reject"}`, { note: "said", reviewOf })));
    expect(body.outcome.status).toBe(stands);
  }
  const said = readFileSync(gateway.at(SHOT.at, AT), "utf-8");
  grow(FULL);
  await staysAtEachDoor();
  expect(readFileSync(gateway.at(SHOT.at, AT), "utf-8").startsWith(said)).toBe(true);
  const less = await gateway.answered("a change of who decides", gateway.ask("agent", post(`${LEVELS["a film"]!.files}/files`, { path: "pipeline.yaml", content: "shots: film-shot-auto\n" }, "PUT")));
  expect([less.status, less.body.error]).toEqual([403, "operator"]);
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
