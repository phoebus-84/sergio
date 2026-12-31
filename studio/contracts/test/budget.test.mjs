import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  deriveBudget, envelopeFromSettings, resolveBudgetEnvelope, readLegacySpend, readBudget,
  reserveSpend, reservationIn, settleSpend, releaseSpend, withSpend, SpendRefused, toMicros, formatMoney, newReserveId,
  RENTED_MACHINE_CAPABILITY, LIBRARY_LEDGER_REF, libraryLedgerDir, resolveLibraryBudget,
} from "../src/budget.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "../src/journal.mjs";

const REF = { channel: "chan", series: "ser", episode: "ep1" };
const USD = (micros) => ({ currency: "USD", micros });
const LIMIT = (limitMicros, warnAtMicros = null) => ({ currency: "USD", limitMicros, warnAtMicros });

let seq = 0;
const ev = (type, data) => ({ type, at: `2026-10-02T10:00:${String(seq++ % 60).padStart(2, "0")}.000Z`, actor: "pi", data });
const reserved = (id, micros, extra = {}) =>
  ev("spend-reserved", { reserveId: id, capability: "image.generate", provider: "fal", estimate: USD(micros), ...extra });
const settled = (id, micros, basis = "estimate") => ev("spend-settled", { reserveId: id, cost: USD(micros), basis });
const released = (id) => ev("spend-released", { reserveId: id, reason: "refused" });

const R1 = newReserveId(1);
const R2 = newReserveId(2);
const R3 = newReserveId(3);

describe("money", () => {
  it("converts provider prices to integer micros without float drift", () => {
    assert.equal(toMicros(0.003), 3000);
    assert.equal(toMicros(0.48), 480_000);
    assert.throws(() => toMicros(-1), /non-negative/);
    assert.throws(() => toMicros(Number.NaN), /non-negative/);
  });
  it("prints figures a person can read", () => {
    assert.equal(formatMoney(5_000_000, "USD"), "$5.00");
    assert.equal(formatMoney(25_000, "USD"), "$0.025");
    assert.equal(formatMoney(1_500_000, "EUR"), "1.50 EUR");
  });
});

describe("envelopeFromSettings", () => {
  it("reads a top-level budget", () => {
    assert.deepEqual(envelopeFromSettings({ budget: { currency: "EUR", limitMicros: 2_000_000, warnAtMicros: 1_500_000 } }),
      { currency: "EUR", limitMicros: 2_000_000, warnAtMicros: 1_500_000 });
  });
  it("invents nothing for an absent or unreadable one", () => {
    assert.equal(envelopeFromSettings({}), null);
    assert.equal(envelopeFromSettings(null), null);
    assert.equal(envelopeFromSettings({ budget: { limitMicros: "lots" } }), null);
    assert.equal(envelopeFromSettings({ budget: { limitMicros: 1.5 } }), null);
  });
});

describe("deriveBudget", () => {
  it("counts settled costs as spent and open reservations as reserved", () => {
    const state = deriveBudget([reserved(R1, 100), settled(R1, 90, "provider"), reserved(R2, 50)], { envelope: LIMIT(1000) });
    assert.equal(state.spentMicros, 90);
    assert.equal(state.reservedMicros, 50);
    assert.equal(state.committedMicros, 140);
    assert.equal(state.remainingMicros, 860);
    assert.deepEqual(state.open.map((r) => r.reserveId), [R2]);
    assert.deepEqual(state.counts, { settled: 1, estimated: 0, released: 0, open: 1, unpriced: 0 });
  });

  it("frees a released reservation entirely", () => {
    const state = deriveBudget([reserved(R1, 100), released(R1)], { envelope: LIMIT(1000) });
    assert.equal(state.committedMicros, 0);
    assert.equal(state.counts.released, 1);
  });

  it("counts a reservation once, whichever closing record comes first", () => {
    const state = deriveBudget([reserved(R1, 100), settled(R1, 100), settled(R1, 100), released(R1)]);
    assert.equal(state.spentMicros, 100);
    assert.equal(state.counts.settled, 1);
    assert.equal(state.counts.released, 0);
  });

  it("ignores a settlement for a reservation it never saw", () => {
    assert.equal(deriveBudget([settled(R3, 500)]).spentMicros, 0);
  });

  it("reports exhaustion and the warning threshold against committed spend", () => {
    const state = deriveBudget([reserved(R1, 800), reserved(R2, 200)], { envelope: LIMIT(1000, 900) });
    assert.equal(state.warn, true);
    assert.equal(state.exhausted, true);
    assert.equal(state.remainingMicros, 0);
  });

  it("has no limit, and no remaining, when no budget is configured", () => {
    const state = deriveBudget([reserved(R1, 100), settled(R1, 100)]);
    assert.equal(state.limitMicros, null);
    assert.equal(state.remainingMicros, null);
    assert.equal(state.exhausted, false);
    assert.equal(state.currency, "USD");
  });

  it("never sums another currency into the budget's", () => {
    const state = deriveBudget([
      reserved(R1, 100),
      ev("spend-reserved", { reserveId: R2, capability: "image.generate", provider: "x", estimate: { currency: "EUR", micros: 70 } }),
    ], { envelope: LIMIT(1000) });
    assert.equal(state.reservedMicros, 100);
    assert.deepEqual(state.otherCurrencies, { EUR: 70 });
  });

  it("adds what older productions recorded, and says so", () => {
    const state = deriveBudget([], { envelope: LIMIT(1000), legacy: { byCurrency: { USD: 300 }, costed: 2, uncosted: 1 } });
    assert.equal(state.spentMicros, 300);
    assert.deepEqual(state.legacy, { micros: 300, costed: 2, uncosted: 1 });
  });

  it("counts calls made without a known price", () => {
    const state = deriveBudget([reserved(R1, 0, { priced: false }), settled(R1, 0)]);
    assert.equal(state.counts.unpriced, 1);
  });
});

describe("on disk", () => {
  let root;
  let dir;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "budget-"));
    dir = path.join(root, "chan", "series", "ser", "episodes", "ep1");
    await mkdir(path.join(dir, "journal"), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const journal = async () =>
    parseJournal(await readFile(path.join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch(() => ""));
  const reserve = (micros, extra = {}) => reserveSpend(dir, {
    episode: REF, capability: "image.generate", provider: "fal", profile: "fal-ai/flux/dev@v1",
    estimate: USD(micros), envelope: LIMIT(1000), ...extra,
  });

  it("resolves the nearest settings.yaml that declares a budget", async () => {
    const parse = (text) => JSON.parse(text);
    await mkdir(path.join(root, "chan", "series", "ser"), { recursive: true });
    await writeFile(path.join(root, "chan", "settings.yaml"), JSON.stringify({ budget: { currency: "USD", limitMicros: 9 } }));
    await writeFile(path.join(root, "chan", "series", "ser", "settings.yaml"), JSON.stringify({ budget: { currency: "USD", limitMicros: 5 } }));
    await writeFile(path.join(dir, "settings.yaml"), "{}");
    const { envelope, from } = await resolveBudgetEnvelope(root, REF, parse);
    assert.equal(from, "series");
    assert.equal(envelope.limitMicros, 5);
  });

  it("reserves under the limit and writes the reservation to the journal", async () => {
    const result = await reserve(400, { purpose: "image s1" });
    assert.equal(result.ok, true);
    const [event] = await journal();
    assert.equal(event.type, "spend-reserved");
    assert.equal(event.data.reserveId, result.reserveId);
    assert.equal(event.data.purpose, "image s1");
  });

  it("says of a reservation whether it stands and what for, and nothing of one that is not on it", async () => {
    const [open, settled, released] = [await reserve(1, { purpose: "a set" }), await reserve(1, { purpose: "b" }), await reserve(1)];
    await settleSpend(dir, { episode: REF, reserveId: settled.reserveId, cost: USD(1), basis: "estimate" });
    await releaseSpend(dir, { episode: REF, reserveId: released.reserveId, reason: "refused" });
    assert.deepEqual(await Promise.all([open, settled, released].map(({ reserveId }) => reservationIn(dir, reserveId))), [{ state: "open", purpose: "a set", estimate: USD(1) }, { state: "settled", purpose: "b", estimate: USD(1) }, { state: "released", purpose: null, estimate: USD(1) }]);
    assert.equal(await reservationIn(dir, "spend-none"), null);
    assert.equal(await reservationIn(path.join(root, "nowhere"), open.reserveId), null);
    await writeFile(path.join(dir, JOURNAL_RELATIVE_PATH), "{ not a line\n");
    await assert.rejects(reservationIn(dir, open.reserveId, { root }), { code: "BUDGET_UNREADABLE" });
  });

  it("refuses a call that would pass the limit, naming the figures", async () => {
    assert.equal((await reserve(700)).ok, true);
    const refused = await reserve(400);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "BUDGET_EXCEEDED");
    assert.match(refused.reason, /\$0\.001 budget/);
    assert.match(refused.reason, /\$0\.0007 reserved/);
    assert.equal((await journal()).length, 1);
  });

  it("lets two concurrent reservations take the last of the budget only once", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => reserve(300)));
    assert.equal(results.filter((r) => r.ok).length, 3);
    assert.equal((await readBudget(dir, { envelope: LIMIT(1000) })).reservedMicros, 900);
    assert.deepEqual(await readdir(path.join(dir, ".locks")), []);
  });

  it("refuses an unpriced call against a limit, and records one without", async () => {
    const capped = await reserve(0, { priced: false });
    assert.equal(capped.code, "BUDGET_UNPRICED");
    const why = await reserve(0, { priced: false, unpricedBecause: "it is paid by the token" });
    assert.match(why.reason, /^No price is known for .+ \(it is paid by the token\), so it cannot be checked/);
    const uncapped = await reserve(0, { priced: false, envelope: null });
    assert.equal(uncapped.ok, true);
    assert.equal((await journal())[0].data.priced, false);
  });

  it("refuses an estimate in another currency than the budget's", async () => {
    const result = await reserve(10, { estimate: { currency: "EUR", micros: 10 } });
    assert.equal(result.code, "BUDGET_CURRENCY");
  });

  it("records every call with no budget configured — recorded, not capped", async () => {
    const result = await reserve(5_000_000, { envelope: null });
    assert.equal(result.ok, true);
  });

  it("settles once and refuses a second close", async () => {
    const { reserveId } = await reserve(100);
    assert.equal((await settleSpend(dir, { episode: REF, reserveId, cost: USD(90), basis: "provider" })).ok, true);
    const again = await releaseSpend(dir, { episode: REF, reserveId, reason: "operator" });
    assert.equal(again.code, "BUDGET_NOT_OPEN");
    assert.match(again.reason, /already settled or released/);
  });

  it("refuses to close a reservation that does not exist", async () => {
    const result = await releaseSpend(dir, { episode: REF, reserveId: R3, reason: "operator" });
    assert.match(result.reason, /no reservation/);
  });

  it("fails closed on a journal it cannot read", async () => {
    await writeFile(path.join(dir, JOURNAL_RELATIVE_PATH), "{not json\n");
    const result = await reserve(10);
    assert.equal(result.code, "BUDGET_UNREADABLE");
    assert.equal(await readFile(path.join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), "{not json\n");
  });

  it("says a lock that cannot be read is not one that is busy: a second try passes neither, and only the busy one says to try again", async () => {
    const locks = path.join(dir, ".locks");
    await mkdir(locks, { recursive: true });
    await writeFile(path.join(locks, `${Buffer.from("budget").toString("base64url")}.lock`), "half");
    let clock = Date.now();
    const result = await reserve(10, { now: () => (clock += 1000) });
    assert.equal(result.code, "BUDGET_UNREADABLE");
    assert.match(result.reason, /\.locks\/\S+\.lock, the unit's, is a lock that cannot be read/);
  });

  it("refuses rather than wait for ever on a held lock", async () => {
    await mkdir(path.join(dir, ".locks"), { recursive: true });
    const file = path.join(dir, ".locks", `${Buffer.from("budget").toString("base64url")}.lock`);
    await writeFile(file, JSON.stringify({ token: "t", resource: "budget", expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    let clock = Date.now();
    const result = await reserve(10, { now: () => (clock += 1000) });
    assert.equal(result.code, "BUDGET_UNAVAILABLE");
    assert.match(result.reason, /locked by another writer .+try again in a moment\. Nothing was spent$/);
    assert.equal(result.details, undefined);
    assert.equal(await readFile(path.join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch(() => ""), "");
  });

  it("reclaims an expired lock", async () => {
    await mkdir(path.join(dir, ".locks"), { recursive: true });
    const file = path.join(dir, ".locks", `${Buffer.from("budget").toString("base64url")}.lock`);
    await writeFile(file, JSON.stringify({ token: "t", resource: "budget", expiresAt: new Date(Date.now() - 1).toISOString() }));
    assert.equal((await reserve(10)).ok, true);
  });

  it("reads legacy costs from the asset manifest", async () => {
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(path.join(dir, "assets", "manifest.json"), JSON.stringify({
      assets: [{ attempts: [{ cost: USD(400) }, { cost: USD(100) }, {}] }],
    }));
    assert.deepEqual(await readLegacySpend(dir), { byCurrency: { USD: 500 }, costed: 2, uncosted: 1 });
    assert.equal((await reserve(600)).code, "BUDGET_EXCEEDED");
  });

  describe("withSpend", () => {
    const reservation = (micros = 100) => ({
      episode: REF, capability: "image.generate", provider: "fal", estimate: USD(micros), envelope: LIMIT(1000),
    });
    const kinds = async () => (await journal()).map((e) => `${e.type}${e.data.basis ? `:${e.data.basis}` : ""}`);

    it("settles at the provider's figure when it reports one", async () => {
      const value = await withSpend(dir, reservation(), async (call) => {
        call.sending();
        return { value: "png", cost: USD(80), providerRequestId: "req-1" };
      });
      assert.equal(value, "png");
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-settled:provider"]);
      assert.equal((await journal())[1].data.providerRequestId, "req-1");
    });

    it("settles at the estimate when the provider reports nothing", async () => {
      await withSpend(dir, reservation(), async (call) => { call.sending(); return { value: 1 }; });
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-settled:estimate"]);
    });

    it("says the model the call was for on the line that closes it, whatever came of it, and not on the one that opens it", async () => {
      const binding = { role: "still-from-prompt", rule: "default", provider: "fal", model: "fal:one@v1", declared: true };
      const bound = { ...reservation(), binding };
      await withSpend(dir, bound, async () => ({ value: 1 }));
      await assert.rejects(withSpend(dir, bound, async (call) => { call.sending(); throw new Error("cut off"); }));
      await assert.rejects(withSpend(dir, bound, async (call) => { call.refused(); throw new Error("no"); }));
      await withSpend(dir, reservation(), async () => ({ value: 1 }));
      const lines = await journal();
      assert.deepEqual(lines.filter((e) => e.type !== "spend-reserved").map((e) => [e.type, e.data.binding]), [["spend-settled", binding], ["spend-settled", binding], ["spend-released", binding], ["spend-settled", undefined]]);
      assert.ok(lines.filter((e) => e.type === "spend-reserved").every((e) => !("binding" in e.data)));
    });

    it("releases a call that failed before it was sent", async () => {
      await assert.rejects(withSpend(dir, reservation(), async () => { throw new Error("bad input"); }), /bad input/);
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-released"]);
      assert.match((await journal())[1].data.reason, /before the call was sent: bad input/);
    });

    it("releases a call the provider refused", async () => {
      await assert.rejects(withSpend(dir, reservation(), async (call) => {
        call.sending();
        call.refused();
        throw new Error("422");
      }));
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-released"]);
    });

    it("settles at the estimate when it failed after the request left", async () => {
      await assert.rejects(withSpend(dir, reservation(), async (call) => {
        call.sending();
        throw new Error("socket hang up");
      }));
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-settled:estimate"]);
    });

    it("leaves the reservation open when the work may still be billing, to be settled later", async () => {
      let reserveId = "";
      await assert.rejects(withSpend(dir, reservation(), async (call) => {
        call.sending();
        reserveId = call.reserveId;
        call.keepOpen();
        throw new Error("the machine could not be shown deleted");
      }));
      assert.deepEqual(await kinds(), ["spend-reserved"]);
      const settled = await settleSpend(dir, { episode: REF, reserveId, cost: USD(300), basis: "provider" });
      assert.equal(settled.ok, true);
      assert.deepEqual(await kinds(), ["spend-reserved", "spend-settled:provider"]);
    });

    it("never calls the provider when the reservation is refused", async () => {
      let called = false;
      await assert.rejects(
        withSpend(dir, reservation(5000), async () => { called = true; return { value: 1 }; }),
        (e) => e instanceof SpendRefused && e.code === "BUDGET_EXCEEDED",
      );
      assert.equal(called, false);
      assert.deepEqual(await kinds(), []);
    });
  });
});

describe("rented machines in the ledger (ADR-0060)", () => {
  let root;
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "rented-ledger-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("records a run's detail at reserve and settle, and lists every rented run apart", async () => {
    const dir = libraryLedgerDir(root);
    const run = await withSpend(dir, {
      episode: LIBRARY_LEDGER_REF, capability: RENTED_MACHINE_CAPABILITY, provider: "runpod", purpose: "blender ×2 on cloud-gpu",
      estimate: USD(50_000), detail: { kind: "rented-machine", machine: "cloud-gpu", job: "blender", units: 2 },
    }, async (call) => { call.sending(); return { value: "done", cost: USD(31_000), detail: { type: "GPU-A", region: "EU-RO-1", seconds: 155, pricePerHour: 0.72 } }; });
    assert.equal(run, "done");
    const state = await readBudget(dir);
    assert.equal(state.spentMicros, 31_000);
    assert.equal(state.rentedMachines.length, 1);
    assert.deepEqual(state.rentedMachines[0].detail, { kind: "rented-machine", machine: "cloud-gpu", job: "blender", units: 2, type: "GPU-A", region: "EU-RO-1", seconds: 155, pricePerHour: 0.72 });
    assert.equal(state.rentedMachines[0].status, "settled");
    assert.deepEqual(state.rentedMachines[0].cost, USD(31_000));
    // other spends are not rented machines
    assert.deepEqual(deriveBudget([reserved(R1, 10), settled(R1, 10)]).rentedMachines, []);
  });

  it("the library's ledger takes its budget from .render/settings.yaml", async () => {
    assert.deepEqual(await resolveLibraryBudget(root, JSON.parse), { envelope: null, from: null, ledgerDir: path.join(root, ".render", "spend") });
    await mkdir(path.join(root, ".render"), { recursive: true });
    await writeFile(path.join(root, ".render", "settings.yaml"), JSON.stringify({ budget: { currency: "USD", limitMicros: 1_000_000 } }));
    assert.deepEqual((await resolveLibraryBudget(root, JSON.parse)).envelope, LIMIT(1_000_000));
  });

  it("a library settings file that does not parse is an error, never 'no budget': a typo does not lift the limit", async () => {
    await mkdir(path.join(root, ".render"), { recursive: true });
    await writeFile(path.join(root, ".render", "settings.yaml"), '{"budget": {"currency": "USD", "limitMicros": 1000000');
    await assert.rejects(resolveLibraryBudget(root, JSON.parse), /does not parse/);
  });
});

// Whatever the library's own folder is called, also as a folder of the layout.
for (const called of ["library", "scenes", "series", "shots", ".render"]) describe(`a budget that cannot be read says which file, by its place in the library: one called ${called}`, () => {
  let root;
  let above;
  beforeEach(async () => { above = await mkdtemp(path.join(tmpdir(), "budget-fault-")); root = path.join(above, "ana", called); });
  afterEach(() => rm(above, { recursive: true, force: true }));
  const put = async (file, text) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  };
  const told = (error) => {
    assert.equal(error.message.includes(above), false, error.message);
    return [error.code, error.details];
  };
  const parse = (text) => JSON.parse(text);
  const film = { channel: "film", series: "sky", episode: "one" };

  for (const [level, file, ref] of [
    ["episode", "chan/series/ser/episodes/ep1/settings.yaml", REF],
    ["series", "chan/series/ser/settings.yaml", REF],
    ["channel", "chan/settings.yaml", REF],
    ["shot", "film/scenes/sky/shots/one/settings.yaml", film],
    ["scene", "film/scenes/sky/settings.yaml", film],
    ["film", "film/settings.yaml", film],
    ["library", ".render/settings.yaml", null],
  ]) {
    it(`the ${level}'s settings`, async () => {
      if (ref === film) await put("film/film.yaml", "{}");
      const asked = () => (ref ? resolveBudgetEnvelope(root, ref, parse) : resolveLibraryBudget(root, parse));
      for (const text of ["{", '{"budget":{"limitMicros":"5"}}']) {
        await put(file, text);
        await assert.rejects(asked(), (e) => { assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); assert.match(e.message, /until a person mends that file$/); return true; });
      }
      await rm(path.join(root, file));
      await mkdir(path.join(root, file));
      await assert.rejects(asked(), (e) => { assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); return true; });
      // A link to itself: the system's own message of it has the file's whole path.
      await rm(path.join(root, file), { recursive: true });
      await symlink(path.join(root, file), path.join(root, file));
      await assert.rejects(asked(), (e) => { assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); assert.match(e.message, /cannot be read \(ELOOP\)/); return true; });
    });
  }

  for (const [level, folder] of [
    ["episode", "chan/series/ser/episodes/ep1"], ["shot", "film/scenes/sky/shots/one"], ["scene", "film/scenes/sky"], ["film", "film"], ["library", ".render/spend"],
  ]) {
    it(`the ledger of the ${level}, to whoever reserves, closes or reads it`, async () => {
      const file = `${folder}/journal/events.jsonl`;
      await put(file, "{\n");
      const at = path.join(root, folder);
      if (folder.startsWith("film")) await put("film/film.yaml", "{}");
      const spend = { root, episode: REF, capability: "image.generate", provider: "fal", estimate: USD(1) };
      const release = { root, episode: REF, reserveId: R1, reason: "x" };
      for (const refused of [await reserveSpend(at, spend), await releaseSpend(at, release)]) {
        assert.deepEqual([refused.ok, refused.code, refused.details], [false, "BUDGET_UNREADABLE", { level, file }]);
        assert.equal(refused.reason.includes(above), false);
      }
      await assert.rejects(readBudget(at, { root }), (e) => { assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); return true; });
      let wasAsked = false;
      await assert.rejects(withSpend(at, spend, async () => { wasAsked = true; }), (e) => { assert.ok(e instanceof SpendRefused); assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); return true; });
      assert.equal(wasAsked, false);
      // Not told which library: refused all the same, and no place is made up.
      const alone = await reserveSpend(at, { ...spend, root: undefined });
      assert.deepEqual([alone.code, alone.details, alone.reason.includes(above)], ["BUDGET_UNREADABLE", undefined, false]);
      await rm(path.join(root, file));
      await symlink(path.join(root, file), path.join(root, file));
      await assert.rejects(readBudget(at, { root }), (e) => { assert.deepEqual(told(e), ["BUDGET_UNREADABLE", { level, file }]); assert.match(e.message, /ELOOP/); return true; });
    });
  }
});
