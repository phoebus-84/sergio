import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fakeCall, fakeUnitCall } from "../src/testing.ts";

const request = { capability: "video.generate", provider: "p", model: "m", purpose: "clip a", estimate: { amount: 0.1, currency: "USD" } };

test("the fake money reserves before perform, and settles at what the provider reports or the estimate", async () => {
  const call = fakeUnitCall({ dir: "/u", label: "u" });
  const value = await call.services.money.paid(request, async (spend) => {
    assert.deepEqual(call.ledger.map((e) => e.type), ["reserved"]);
    spend.sending();
    return { value: 7, cost: { amount: 0.08, currency: "USD" }, providerRequestId: "r1" };
  });
  assert.equal(value, 7);
  assert.deepEqual(call.ledger[1], { type: "settled", request, cost: { amount: 0.08, currency: "USD" }, basis: "provider", providerRequestId: "r1" });
  await call.services.money.paid(request, async () => ({ value: 1 }));
  assert.deepEqual(call.ledger[3], { type: "settled", request, cost: request.estimate, basis: "estimate" });
});

test("the fake money refuses over the budget without performing, releases what was not sent or was refused, settles what was sent", async () => {
  const call = fakeUnitCall({ dir: "/u", label: "u" }, { budget: { amount: 0.15, currency: "USD" } });
  await assert.rejects(call.services.money.paid(request, async () => { throw new Error("before"); }), /before/);
  await assert.rejects(call.services.money.paid(request, async (s) => { s.sending(); s.refused(); throw new Error("422"); }), /422/);
  await assert.rejects(call.services.money.paid(request, async (s) => { s.sending(); throw new Error("dropped"); }), /dropped/);
  assert.deepEqual(call.ledger.map((e) => e.type), ["reserved", "released", "reserved", "released", "reserved", "settled"]);
  let performed = false;
  await assert.rejects(call.services.money.paid(request, async () => { performed = true; return { value: 0 }; }), /over the budget/);
  assert.equal(performed, false);
  assert.equal(call.ledger.length, 6);
});

test("the fake fetch asks nothing that is not over https, as the studio's", async () => {
  await assert.rejects(fakeUnitCall({ dir: "/u", label: "u" }).services.money.fetch("http://127.0.0.1:1/a.mp4?sig=secret"), (error: Error) => /127\.0\.0\.1:1\/a\.mp4 is not asked over https/.test(error.message) && !error.message.includes("secret"));
});

test("the fake paths stay inside the unit", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fake-unit-")));
  try {
    const call = fakeUnitCall({ dir, label: "u" });
    assert.equal(await call.services.paths.inside("assets/a.png"), join(dir, "assets/a.png"));
    for (const outside of ["../x.png", "/etc/passwd", "a/../../x", ""]) await assert.rejects(call.services.paths.inside(outside), /escapes the unit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fake paths decide on the real place: a link that leaves the unit is refused, one that stays is followed (#280)", async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "fake-unit-")));
  try {
    const dir = join(scratch, "unit");
    const outside = join(scratch, "outside");
    mkdirSync(join(dir, "assets"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.png"), "outside");
    writeFileSync(join(dir, "assets", "a.png"), "inside");
    symlinkSync(join(outside, "secret.png"), join(dir, "assets", "link.png"));
    symlinkSync(join(outside, "new.png"), join(dir, "assets", "dangling.png"));
    symlinkSync(outside, join(dir, "away"), "dir");
    symlinkSync(join(dir, "assets", "a.png"), join(dir, "assets", "same.png"));
    const paths = fakeUnitCall({ dir, label: "u" }).services.paths;
    for (const out of ["assets/link.png", "assets/dangling.png", "away/secret.png", "away/new/x.png"]) {
      await assert.rejects(paths.inside(out), /escapes the unit through a symbolic link/);
      await assert.rejects(paths.read(out), /escapes the unit through a symbolic link/);
    }
    // A dangling link's `..` climbs from the folder it really is in: assets/d1/d2/back is assets.
    mkdirSync(join(dir, "assets", "d1", "d2"), { recursive: true });
    symlinkSync(join(dir, "assets"), join(dir, "assets", "d1", "d2", "back"), "dir");
    symlinkSync(relative(join(dir, "assets"), join(outside, "pwn.png")), join(dir, "assets", "k.png"));
    await assert.rejects(paths.inside("assets/d1/d2/back/k.png"), /escapes the unit through a symbolic link/);
    assert.equal(await paths.inside("assets/same.png"), join(dir, "assets", "a.png"));
    assert.equal((await paths.read("assets/same.png")).toString(), "inside");
    assert.equal(await paths.inside("assets/new/b.png"), join(dir, "assets", "new", "b.png"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the fake keys give a declared key that is set, and refuse the rest", async () => {
  const call = fakeCall({ keys: { FAL_KEY: "k" }, declared: ["FAL_KEY", "OTHER_KEY"] });
  assert.equal(await call.services.keys.get("FAL_KEY"), "k");
  await assert.rejects(call.services.keys.get("OTHER_KEY"), /^Error: OTHER_KEY env var not set$/);
  await assert.rejects(call.services.keys.get("SECRET"), /did not declare the key SECRET/);
});

test("the fake money refuses, before performing, an estimate the studio refuses: not a number, negative, or in another currency than the budget's", async () => {
  const call = fakeUnitCall({ dir: "/u", label: "u" }, { budget: { amount: 1, currency: "USD" } });
  let performed = 0;
  const perform = async () => { performed += 1; return { value: 0 }; };
  await assert.rejects(call.services.money.paid({ ...request, estimate: { amount: Number.NaN, currency: "USD" } }, perform), /A price must be a non-negative number, not NaN/);
  await assert.rejects(call.services.money.paid({ ...request, estimate: { amount: -0.1, currency: "USD" } }, perform), /A price must be a non-negative number, not -0.1/);
  await assert.rejects(call.services.money.paid({ ...request, estimate: { amount: 0.1, currency: "EUR" } }, perform), /The budget is in USD and this call is priced in EUR/);
  assert.equal(performed, 0);
  assert.deepEqual(call.ledger, []);
  // Without a budget there is nothing to compare a currency with, as in the studio.
  await fakeUnitCall({ dir: "/u", label: "u" }).services.money.paid({ ...request, estimate: { amount: 0.1, currency: "EUR" } }, perform);
  assert.equal(performed, 1);
});

test("the fake money settles at the estimate when the provider's cost is not one", async () => {
  const call = fakeUnitCall({ dir: "/u", label: "u" });
  await call.services.money.paid(request, async () => ({ value: 0, cost: { amount: -1, currency: "USD" } }));
  assert.deepEqual(call.ledger[1], { type: "settled", request, cost: request.estimate, basis: "estimate" });
});

test("the fake keys read only the keys given, never what every object inherits", async () => {
  const call = fakeCall({ keys: {} });
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    await assert.rejects(call.services.keys.get(name), new RegExp(`^Error: ${name} env var not set$`));
  }
});
