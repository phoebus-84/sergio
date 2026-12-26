// What was spent before there was a ledger (budget.mjs, ADR-0115): read from
// a unit's assets/manifest.json with every value checked, taken into the
// journal once, and from then on the journal's to say.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBudget, reserveSpend, resolveBudgetEnvelope } from "../src/budget.mjs";
import { JOURNAL_RELATIVE_PATH } from "../src/journal.mjs";

const REF = { channel: "chan", series: "ser", episode: "ep1" };
const usd = (micros) => ({ currency: "USD", micros });
const LIMIT = { currency: "USD", limitMicros: 1_000_000, warnAtMicros: null };

function unit(t, attempts) {
  const dir = mkdtempSync(join(tmpdir(), "older-spend-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "assets"));
  const says = (text) => writeFileSync(join(dir, "assets", "manifest.json"), text);
  const costs = (given) => says(JSON.stringify({ assets: [{ attempts: given }] }));
  if (attempts) costs(attempts);
  return {
    dir, says, costs, gone: () => rmSync(join(dir, "assets", "manifest.json"), { force: true }),
    reserve: (micros, envelope = LIMIT) => reserveSpend(dir, { episode: REF, capability: "image.generate", provider: "fal", estimate: usd(micros), envelope }),
    budget: (envelope = LIMIT) => readBudget(dir, { envelope }),
    lines: () => { try { return readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8").trim().split("\n").map((line) => JSON.parse(line)); } catch { return []; } },
  };
}

test("a cost that is no whole number of micros from 0 up is no cost: it never lowers what is committed", async (t) => {
  for (const micros of [-10_000_000, 1.5, 1e300, Number.MAX_SAFE_INTEGER + 1]) {
    const u = unit(t, [{ cost: usd(400_000) }, { cost: usd(micros) }]);
    assert.equal((await u.budget()).committedMicros, 400_000, String(micros));
    assert.deepEqual((await u.budget()).legacy, { micros: 400_000, costed: 1, uncosted: 1 }, String(micros));
    assert.equal((await u.reserve(700_000)).code, "BUDGET_EXCEEDED", String(micros));
    assert.equal((await u.reserve(600_000)).ok, true, String(micros));
  }
  const strange = unit(t, [{ cost: { currency: "dollars", micros: 5 } }]);
  assert.deepEqual((await strange.budget()).legacy, { micros: 0, costed: 0, uncosted: 1 });
});

test("it is taken into the journal once, by the first reservation asked for, refused or not", async (t) => {
  const u = unit(t, [{ cost: usd(400_000) }, {}]);
  assert.equal((await u.reserve(700_000)).code, "BUDGET_EXCEEDED");
  assert.deepEqual(u.lines().map(({ type }) => type), ["spend-carried"]);
  assert.deepEqual(u.lines()[0].data.byCurrency, { USD: 400_000 });
  // What the file says from then on, or that it is gone, changes nothing.
  for (const change of [() => u.costs([{ cost: usd(0) }]), () => u.costs([{ cost: usd(900_000) }]), () => u.says("{"), u.gone]) {
    change();
    assert.equal((await u.reserve(700_000)).code, "BUDGET_EXCEEDED");
    assert.deepEqual((await u.budget()).legacy, { micros: 400_000, costed: 1, uncosted: 1 });
  }
  assert.equal((await u.reserve(600_000)).ok, true);
  assert.deepEqual(u.lines().map(({ type }) => type), ["spend-carried", "spend-reserved"]);
  assert.equal((await u.budget()).committedMicros, 1_000_000);
});

test("a unit with nothing spent before is settled by its first reservation: a file written after it says nothing", async (t) => {
  const u = unit(t);
  assert.equal((await u.reserve(100_000)).ok, true);
  assert.deepEqual(u.lines().map(({ type }) => type), ["spend-reserved"]);
  u.costs([{ cost: usd(900_000) }]);
  assert.equal((await u.budget()).committedMicros, 100_000);
  assert.equal((await u.reserve(500_000)).ok, true);
});

test("a journal that holds reservations made before this rule still takes the older spend in", async (t) => {
  const u = unit(t, [{ cost: usd(400_000) }]);
  mkdirSync(join(u.dir, "journal"));
  writeFileSync(join(u.dir, JOURNAL_RELATIVE_PATH), `${JSON.stringify({ type: "spend-reserved", at: "2026-12-01T00:00:00.000Z", data: { reserveId: "rsv_01ARZ3NDEKTSV4RRFFQ69G5FAV", capability: "image.generate", provider: "fal", estimate: usd(300_000) } })}\n`);
  assert.equal((await u.budget()).committedMicros, 700_000);
  assert.equal((await u.reserve(400_000)).code, "BUDGET_EXCEEDED");
  assert.equal((await u.reserve(300_000)).ok, true);
  u.gone();
  assert.equal((await u.budget()).committedMicros, 1_000_000);
});

test("a file that is there and cannot be read is not nothing spent: nothing is reserved, and it is named", async (t) => {
  const u = unit(t);
  u.says("{");
  const refused = await u.reserve(1);
  assert.equal(refused.code, "BUDGET_UNAVAILABLE");
  assert.match(refused.reason, /assets\/manifest\.json/);
  await assert.rejects(u.budget(), /assets\/manifest\.json/);
  assert.deepEqual(u.lines(), []);
});

test("settings that are there and cannot be read stop what is paid, and name the file: only what is not there declares nothing", async (t) => {
  const { dir: root } = unit(t);
  const parse = (text) => JSON.parse(text);
  const at = join(root, "chan", "series", "ser", "episodes", "ep1");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(root, "chan", "settings.yaml"), JSON.stringify({ budget: LIMIT }));
  const asked = () => resolveBudgetEnvelope(root, REF, parse);
  for (const text of ["", "# nothing yet\r\n", "{}", '{"budget":null}']) {
    writeFileSync(join(at, "settings.yaml"), text);
    assert.equal((await asked()).from, "channel", text);
  }
  for (const text of ["{", '{"budget":{"limitMicros":"5"}}', '{"budget":5}']) {
    writeFileSync(join(at, "settings.yaml"), text);
    await assert.rejects(asked(), /settings\.yaml/, text);
  }
  rmSync(join(at, "settings.yaml"));
  mkdirSync(join(at, "settings.yaml"));
  await assert.rejects(asked(), /settings\.yaml/);
});
