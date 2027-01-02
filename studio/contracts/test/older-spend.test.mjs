// What was spent before there was a ledger (budget.mjs, ADR-0115): read from
// a unit's assets/manifest.json with every value checked, taken into the
// journal once, and from then on the journal's to say.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carryOlder, readBudget, reserveSpend, resolveBudgetEnvelope } from "../src/budget.mjs";
import { guardedNames } from "../src/guarded-names.mjs";
import { mostOf } from "../src/held-files.mjs";
import { JOURNAL_RELATIVE_PATH } from "../src/journal.mjs";
import { carryTouched, saysSpend } from "../src/older-spend.mjs";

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
  assert.equal(refused.code, "BUDGET_UNREADABLE");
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

test("a reservation under way goes by what was taken in meanwhile, and not by what the file says after", async (t) => {
  const u = unit(t, [{ cost: usd(900_000) }]);
  const open = fsp.open;
  t.after(() => { fsp.open = open; syncBuiltinESMExports(); });
  let isFirst = true;
  // Between its first look at the journal and its look at the file, another takes the spend in and the file is changed.
  fsp.open = async (file, ...how) => {
    const mine = isFirst && String(file).endsWith("events.jsonl");
    const answer = await open(file, ...how).then((handle) => () => handle, (error) => () => { throw error; });
    if (mine) {
      isFirst = false;
      carryOlder(u.dir, REF, { always: true });
      u.says("{}");
    }
    return answer();
  };
  syncBuiltinESMExports();
  const answer = await u.reserve(500_000);
  assert.equal(isFirst, false);
  assert.equal(answer.code, "BUDGET_EXCEEDED");
  assert.deepEqual(u.lines().map(({ type }) => type), ["spend-carried"]);
});

test("taken in twice, by two at once, the first line counts and no other", async (t) => {
  const u = unit(t, [{ cost: usd(400_000) }]);
  carryOlder(u.dir, REF);
  const [line] = u.lines();
  for (const byCurrency of [{ USD: 400_000 }, { USD: 0 }, { USD: 900_000 }]) appendFileSync(join(u.dir, JOURNAL_RELATIVE_PATH), `${JSON.stringify({ ...line, data: { ...line.data, byCurrency } })}\n`);
  assert.deepEqual((await u.budget()).legacy, { micros: 400_000, costed: 1, uncosted: 0 });
  assert.equal((await u.reserve(700_000)).code, "BUDGET_EXCEEDED");
  assert.equal((await u.reserve(600_000)).ok, true);
  carryOlder(u.dir, REF, { always: true });
  assert.equal(u.lines().filter(({ type }) => type === "spend-carried").length, 4);
});

test("a file that is a link is not read: nothing is reserved, nor taken in", { skip: process.platform === "win32" }, async (t) => {
  const u = unit(t);
  writeFileSync(join(u.dir, "elsewhere.json"), "{}");
  symlinkSync(join(u.dir, "elsewhere.json"), join(u.dir, "assets", "manifest.json"));
  const refused = await u.reserve(100_000);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /manifest\.json.*it is a link/);
  assert.throws(() => carryOlder(u.dir, REF), /it is a link/);
  assert.deepEqual(u.lines(), []);
});

test("what a file brings is asked of a change that touches a unit's assets alone, and one longer than is read for it cannot be told to bring nothing", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "older-asked-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const unit = join(root, "chan", "series", "ser", "episodes", "ep1");
  mkdirSync(join(unit, "assets"), { recursive: true });
  writeFileSync(join(unit, "episode.json"), "{}");
  const look = await guardedNames(root);
  let asked = 0;
  const brings = () => { asked += 1; return false; };
  for (const name of ["clip.mp4", "assets/clip.mp4", "manifest.json"]) carryTouched(look, join(unit, name), { brings });
  assert.equal(asked, 0);
  carryTouched(look, join(unit, "assets", "manifest.json"), { brings });
  assert.equal(asked, 1);

  const none = JSON.stringify({ assets: [] });
  assert.deepEqual([none, Buffer.from(none), none.padEnd(mostOf("assets")), none.padEnd(mostOf("assets") + 1)].map(saysSpend), [false, false, false, true]);
});
