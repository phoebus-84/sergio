// A journal at its end says so, and stays where it is at every door, with what was
// decided in it; so does one that is longer than is read.

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { GatewayApart, LEVELS, type Answer, type Who } from "./support/gateway-apart.js";

const SHOT = LEVELS["a shot"]!;
const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  grow(FULL);
  gateway.holdReadings(`${SHOT.at}/${AT}`, 8);
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const post = (url: string, body: object, method = "POST") => ({ method, url, body });
const sent = (url: string, body: object, method?: string) => (who: Who): Promise<Answer> => gateway.ask(who, post(url, body, method));
const lease = async (who: Who): Promise<string> => {
  const claimed = await gateway.ask(who, post(`${SHOT.unit}/stages/plan/claim`, {}));
  const id = claimed === "no answer" ? undefined : (claimed.body.outcome?.leaseId as string | undefined);
  expect(id, JSON.stringify(claimed)).toBeTypeOf("string");
  return id!;
};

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
  expect(JSON.stringify(body)).toMatch(bytes === FULL ? /its journal is full: it is read up to 64 MiB.*A person sets a unit's aside, and work goes on in a new one; a channel's or a series' own cannot be yet/ : /could not be read: it is \d+ bytes, over the 67108864 that are read/);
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
