// Stages done at the same moment, each naming as many files as a line of a journal
// holds: their lines leave what is kept at its end for what was put aside, and each
// is there whole.

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { GatewayApart, LEVELS } from "./support/gateway-apart.js";

const SHOT = LEVELS["a shot"]!, AT = "journal/events.jsonl", MiB = 2 ** 20;
const REF = { channel: "tide", series: "shore", episode: "one" };
/** As many as are done together. */
const STAGES = Array.from({ length: 12 }, (_, i) => `part-${i + 1}`);
/** How many files one names, for a line of some 480 KiB, and for one nearly as long as is taken. */
const MANY = 370, MOST = 550;
const FOLDER = `artifacts/${"d".repeat(240)}/${"e".repeat(240)}/${"f".repeat(100)}`;
/** What is counted for what is open, beside what is kept for a person. */
const OPEN = 64, KEPT = (2 + OPEN / 32) * MiB;

const gateway = new GatewayApart();
const journal = (): string => gateway.at(SHOT.at, AT);
const grow = (to: number): void => {
  for (let left = to - statSync(journal()).size; left > 0; left = to - statSync(journal()).size) {
    appendFileSync(journal(), `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(Math.max(0, Math.min(1_000_000, left) - 400)) } }))}\n`);
  }
};
const library = (): void => {
  gateway.library();
  const stage = (id: string) => `    - id: ${id}\n      name: "${id}"\n      type: editorial\n      description: "One of many that wait for nothing."\n      inputs: []\n      outputs: []\n      gates: { autopilot: true, review: none, retry_on_failure: 1 }\n      depends_on: []\n`;
  gateway.put("tide/pipelines/many.yaml", `pipeline:\n  id: many\n  version: "1.0.0"\n  description: "Many at once."\n  stages:\n${STAGES.map(stage).join("")}`);
  gateway.put("tide/pipeline.yaml", "shots: many\n");
  for (let i = 0; i < MOST; i += 1) gateway.put(`${SHOT.at}/${FOLDER}/${i}.txt`, "x");
};
beforeAll(async () => {
  library();
  grow(60 * MiB);
  // Each of them reads the journal, and they do it together.
  gateway.holdReadings(`${SHOT.at}/${AT}`, 2 * STAGES.length);
  library();
  await gateway.start();
}, 60_000);
beforeEach(library);
/** Requests the gateway has not answered: what it still does for one would be done to the next test's library. */
let working = 0;
afterEach(async () => {
  if (working === 0) return;
  working = 0;
  gateway.end();
  await gateway.start();
}, 60_000);
afterAll(() => gateway.close());

const claimed = async (stage: string): Promise<string> => {
  const { body } = await gateway.answered("a claim", gateway.ask("agent", { method: "POST", url: `${SHOT.unit}/stages/${stage}/claim`, body: {} }));
  expect(body.outcome?.leaseId, JSON.stringify(body)).toBeTypeOf("string");
  return body.outcome.leaseId;
};
const allClaimed = async (stages: string[]): Promise<string[]> => {
  const leases: string[] = [];
  for (const stage of stages) leases.push(await claimed(stage));
  return leases;
};
/** As long as either test may take: they are much work together, and each is waited for to its end. */
const TEST_MS = 120_000;
/**
 * Each stage done, all at once. One that is told the ledger is held for a moment
 * is sent again, as it is told it can be: nothing was recorded of it, and a stage
 * already done has no claim left to be done by.
 */
const complete = (stages: string[], leases: string[], files: number): Promise<(string | undefined)[]> => {
  const until = Date.now() + TEST_MS;
  return Promise.all(stages.map(async (stage, i) => {
    for (;;) {
      working += 1;
      const answer = await gateway.ask("agent", { method: "POST", url: `${SHOT.unit}/stages/${stage}/complete`, body: { leaseId: leases[i], outputs: Array.from({ length: files }, (_, n) => `${FOLDER}/${n}.txt`) } }, Math.max(1, until - Date.now()));
      if (answer === "no answer") return answer;
      working -= 1;
      const { outcome } = answer.body;
      if (outcome?.reasonCode !== "stage-held") return outcome?.status === "failed" ? /its journal is full/.exec(outcome.reason)?.[0] ?? JSON.stringify(outcome) : outcome?.status ?? JSON.stringify(answer.body);
    }
  }));
};
/** The stages that the journal says are done, by its lines, each of them whole. */
const recorded = () => parseJournal(readFileSync(journal(), "utf-8"), { strict: true }).filter(({ type }) => type === "stage-completed").map(({ data }) => (data as { stageId: string }).stageId).sort();

it("near the end of a journal they leave what is counted for what is open, and who is not recorded is told so", { timeout: TEST_MS }, async () => {
  const spend = (n: number) => `${JSON.stringify(buildJournalEvent({ type: "spend-reserved", actor: "pi", episode: REF, data: { reserveId: `rsv_01HZZZZZZZZZZZZZZZZZZZ${String(n).padStart(4, "0")}`, capability: "image", provider: "one", estimate: { currency: "USD", micros: 10 } } }))}\n`;
  appendFileSync(journal(), Array.from({ length: OPEN }, (_, n) => spend(n)).join(""));
  const leases = await allClaimed(STAGES);
  grow(57.5 * MiB);
  const said = await complete(STAGES, leases, MANY);
  const { size } = statSync(journal());
  expect(64 * MiB - size, `${said}`).toBeGreaterThanOrEqual(KEPT);
  // Those told so are there, once each; every other was refused for want of room.
  expect(recorded(), `${said}`).toEqual(STAGES.filter((_, i) => said[i] === "completed").sort());
  expect(new Set(said), `${said}`).toEqual(new Set(["completed", "its journal is full"]));
});

it("in a short journal each line is there whole, as long as they are", { timeout: TEST_MS }, async () => {
  const stages = STAGES.slice(0, 8), leases = await allClaimed(stages);
  const before = statSync(journal()).size;
  expect(await complete(stages, leases, MOST)).toEqual(stages.map(() => "completed"));
  expect((statSync(journal()).size - before) / stages.length).toBeGreaterThan(600 * 1024);
  expect(recorded()).toEqual([...stages].sort());
});
