// The one guard of the names that address a unit: what a name may be, and
// that its folder is in the library, links followed.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UnitNameError } from "../src/layout.mjs";
import { UNIT_NAME, UNIT_OUTSIDE, guardNamedUnits, guardUnitNames } from "../src/unit-address.mjs";

let base;
let library;
before(() => {
  base = mkdtempSync(join(tmpdir(), "unit-address-"));
  library = join(base, "library");
  for (const dir of ["library/kitchen/series/basics/episodes/ep-one", "library/kitchen/sources", "library/tide/scenes/010-shore/shots/010-sky", "outside/series/basics/episodes/ep-one"]) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(library, "tide", "film.yaml"), "title: Tide\n");
  for (const [to, at] of [
    ["outside", "library/away"], ["outside", "library/kitchen/series/away"], ["outside", "library/kitchen/series/basics/episodes/away"], ["outside", "library/kitchen/sources/away"],
    ["outside", "library/tide/scenes/away"], ["outside", "library/tide/scenes/010-shore/shots/away"], ["outside/not-there", "library/kitchen/series/nowhere"],
    ["library/kitchen", "library/again"],
  ]) symlinkSync(join(base, to), join(base, at));
  symlinkSync(library, join(base, "linked-library"));
});
after(() => rmSync(base, { recursive: true, force: true }));

const refused = (code) => (error) => error instanceof UnitNameError && error.code === code && !error.message.includes(base);
const unit = (channel, series, episode) => ({ channel, ...(series !== undefined ? { series } : {}), ...(episode !== undefined ? { episode } : {}) });

test("a name that is not one folder's, or is reserved, is refused at every level", async () => {
  for (const bad of ["", ".", "..", "../outside", "a/b", "a\\b", "..\\outside", "/etc", "a\u0000", ".held", "_held", 3, null, ["kitchen"]]) {
    for (const names of [unit(bad), unit("kitchen", bad), unit("kitchen", "basics", bad), unit("tide", bad, "010-sky"), { channel: "kitchen", source: bad }]) {
      await assert.rejects(guardUnitNames(library, names), refused(UNIT_NAME), JSON.stringify(names));
    }
  }
  await assert.rejects(guardUnitNames(library, unit("_")), refused(UNIT_NAME));
});

test("a name that is a link out of the library is refused at every level, there or not", async () => {
  for (const names of [
    unit("away"), unit("away", "basics"), unit("away", "basics", "ep-one"), unit("kitchen", "away"), unit("kitchen", "away", "ep-one"), unit("kitchen", "nowhere"),
    unit("kitchen", "basics", "away"), unit("tide", "away", "_"), unit("tide", "010-shore", "away"), { channel: "kitchen", source: "away" },
  ]) await assert.rejects(guardUnitNames(library, names), refused(UNIT_OUTSIDE), JSON.stringify(names));
});

test("what a person called a folder is a name, there or not, and so is a link that stays inside", async () => {
  for (const names of [
    unit("kitchen", "basics", "ep-one"), unit("tide", "010-shore", "010-sky"), unit("tide", "010-shore", "_"), unit("tide", "_", "_"),
    unit("Vol. 2"), unit("v1.2..3", "Caffè", "Ep One"), unit("100%", "%2F", "a.b"), unit("again", "basics", "ep-one"), unit("nowhere", "at", "all"), {},
    // A shot without its scene is the layout's to refuse.
    unit("tide", "_", "010-sky"),
  ]) await guardUnitNames(library, names);
  await guardUnitNames(join(base, "linked-library"), unit("kitchen", "basics", "ep-one"));
});

test("every word that names a unit is held, and neither of two for one level stands for the other", async () => {
  await guardNamedUnits(library, { film: "tide", scene: "010-shore", shot: "_", threadId: "../x", slug: null });
  await guardNamedUnits(library, { project: "kitchen", series: undefined });
  for (const params of [
    { film: "away" }, { project: "away" }, { owner: "away" }, { film: "tide", scene: "away" }, { film: "tide", scene: "010-shore", shot: "away" }, { channel: "kitchen", source: "away" },
    { channel: "away", film: "tide" }, { channel: "kitchen", film: "away" }, { channel: "kitchen", series: "away", film: "tide" }, { film: "tide", series: "basics", scene: "away" },
  ]) await assert.rejects(guardNamedUnits(library, params), refused(UNIT_OUTSIDE), JSON.stringify(params));
  await assert.rejects(guardNamedUnits(library, { scene: "../x" }), refused(UNIT_NAME));
});
