// The fake rented door keeps the contract of the studio's: no approval, no machine;
// the cap reserved within the budget; the machine cut at what the cap buys,
// deleted whatever happens, and settled at what it lived.

import { test } from "node:test";
import assert from "node:assert/strict";
import { RENTED_APPROVAL_NEEDED, type RentedRequest } from "../src/index.ts";
import { fakeUnitCall, FAKE_RENTED_STOP_SECONDS, type FakeUnitCallOptions } from "../src/testing.ts";

const UNIT = { dir: "/u", label: "c/s/e" };
const MACHINES = { "cloud-gpu": { provider: "cloudy", roles: ["heavy-gpu"], maxPerHour: 1, pricePerHour: 0.72, type: "GPU-A" } };
// 60 s start + 10 units of 6 s: 120 s, $0.0333 at $1/h; the least cap adds the stop (180 s): $0.0833.
const REQUEST: RentedRequest = { machine: "cloud-gpu", job: "speech", units: 10, unitName: "lines", assumed: { startSeconds: 60, secondsPerUnit: 6 } };
const call = (options: FakeUnitCallOptions = {}) => fakeUnitCall(UNIT, { rented: { machines: MACHINES }, ...options });
const types = (c: ReturnType<typeof call>) => [...c.ledger.map((e) => e.type), ...c.machines.map((e) => e.type)];

test("the fake rented door knows the machines it was given, and estimates from the integration's guess", async () => {
  const c = call();
  assert.deepEqual(await c.services.rented.machine("cloud-gpu"), { name: "cloud-gpu", provider: "cloudy", roles: ["heavy-gpu"], maxPerHour: 1 });
  await assert.rejects(c.services.rented.machine("nowhere"), /no rented machine "nowhere"/);
  const e = await c.services.rented.estimate(REQUEST);
  assert.deepEqual({ seconds: e.seconds, pricePerHour: e.pricePerHour, basis: e.basis }, { seconds: 120, pricePerHour: 1, basis: "assumed" });
  assert.match(c.services.rented.describe(e, "lines"), /cloud-gpu: about 120 s for 10 lines/);
});

test("without an approved cap, or under the estimate and the stop, nothing is reserved or started, and the error says the cap to ask for", async () => {
  for (const approvedUsd of [undefined, 0.05]) {
    const c = call();
    let ran = false;
    const error = await c.services.rented.run({ ...REQUEST, ...(approvedUsd !== undefined ? { approvedUsd } : {}) }, async () => { ran = true; }).then(() => null, (e: unknown) => e);
    assert.equal((error as { code?: string }).code, RENTED_APPROVAL_NEEDED);
    const answer = (error as { answer: { approval: string; cap: { usd: number } } }).answer;
    assert.equal(answer.approval, approvedUsd === undefined ? "needed" : "under-the-estimate");
    assert.ok(answer.cap.usd >= 0.09);
    assert.equal(ran, false);
    assert.deepEqual(c.ledger, []);
    assert.deepEqual(c.machines, []);
  }
});

test("an approved run reserves its cap, starts the machine, deletes it and settles what it lived", async () => {
  const c = call({ rented: { machines: MACHINES, seconds: 100, exec: (command) => ({ code: 0, stdout: `ran ${command}`, stderr: "" }) } });
  const out = await c.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async (s) => {
    s.ready();
    assert.equal(s.ledger, "c/s/e");
    return (await s.exec("echo hi")).stdout;
  });
  assert.equal(out.result, "ran echo hi");
  assert.deepEqual(types(c), ["reserved", "settled", "started", "deleted"]);
  assert.deepEqual(c.ledger[0]!.type === "reserved" && c.ledger[0]!.request.estimate, { amount: 0.2, currency: "USD" });
  assert.equal(out.cost, (100 * 0.72) / 3600);
  assert.deepEqual(out.ceiling, { usd: 0.2, seconds: 720 - FAKE_RENTED_STOP_SECONDS });
  assert.deepEqual(c.ledger[1]!.type === "settled" && c.ledger[1]!.cost, { amount: out.cost, currency: "USD" });
  assert.deepEqual(c.machines, [{ type: "started", machine: "cloud-gpu", lease: "fake-lease-1" }, { type: "deleted", machine: "cloud-gpu", lease: "fake-lease-1", seconds: 100 }]);
});

test("the cap is never past the budget: a budget with less left lowers it, one that cannot take the least cap refuses before anything starts", async () => {
  const lower = call({ budget: { amount: 0.1, currency: "USD" } });
  const out = await lower.services.rented.run({ ...REQUEST, approvedUsd: 0.5 }, async () => 1);
  assert.equal(out.ceiling.usd, 0.1);
  const none = call({ budget: { amount: 0.05, currency: "USD" } });
  await assert.rejects(none.services.rented.run({ ...REQUEST, approvedUsd: 0.5 }, async () => 1), /over the budget/);
  assert.deepEqual(none.ledger, []);
  assert.deepEqual(none.machines, []);
});

test("a failure, a cancel or the cap running out still deletes the machine and settles what it lived", async () => {
  const failing = call({ rented: { machines: MACHINES, seconds: 50 } });
  await assert.rejects(failing.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async () => { throw new Error("the model did not load"); }),
    /the model did not load \(cloud-gpu was deleted after 50 s; it cost \$0\.0100/);
  assert.deepEqual(types(failing), ["reserved", "settled", "started", "deleted"]);

  const controller = new AbortController();
  const cancelled = call({ signal: controller.signal });
  await assert.rejects(cancelled.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async (s) => {
    controller.abort();
    assert.equal(s.signal.aborted, true);
    return s.exec("never");
  }), /interrupted/);
  assert.deepEqual(types(cancelled), ["reserved", "settled", "started", "deleted"]);

  const long = call({ rented: { machines: MACHINES, seconds: 100_000 } });
  await assert.rejects(long.services.rented.run({ ...REQUEST, approvedUsd: 0.1 }, async () => 1), /ran past what its ceiling of \$0\.1 buys \(180 s\)/);
  const settled = long.ledger.at(-1)!;
  assert.ok(settled.type === "settled" && settled.cost.amount <= 0.1);
});

test("the studio's payer: an episode's runs in its ledger, a unit with no budget of its own (a source) in the library's", async () => {
  const episode = call({ budget: { amount: 1, currency: "USD" } });
  const inUnit = await episode.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async (s) => s.ledger);
  assert.deepEqual([inUnit.result, inUnit.ledger], ["c/s/e", "c/s/e"]);
  assert.deepEqual(episode.ledger.map((e) => e.type), ["reserved", "settled"]);
  assert.deepEqual(episode.libraryLedger, []);

  // the unit's budget would refuse the run: the library pays, so it is not asked
  const source = call({ budget: { amount: 0.01, currency: "USD" }, rented: { machines: MACHINES, library: true } });
  const inLibrary = await source.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async (s) => s.ledger);
  assert.deepEqual([inLibrary.result, inLibrary.ledger], ["library", "library"]);
  assert.deepEqual(source.ledger, []);
  assert.deepEqual(source.libraryLedger.map((e) => e.type), ["reserved", "settled"]);
  await assert.rejects(source.services.rented.run({ ...REQUEST, approvedUsd: 0.2 }, async () => { throw new Error("broke"); }), /recorded in the library ledger/);
});
