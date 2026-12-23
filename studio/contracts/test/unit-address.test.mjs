// The one guard of the names that address a unit (ADR-0097): what a name may be.

import assert from "node:assert/strict";
import { test } from "node:test";
import { UnitNameError } from "../src/layout.mjs";
import { UNIT_NAME, guardUnitNames, namesUnit } from "../src/unit-address.mjs";

const refused = (error) => error instanceof UnitNameError && error.code === UNIT_NAME;
const WORDS = ["channel", "film", "project", "owner", "series", "scene", "episode", "shot"];

test("a name that is not one folder's, or is kept by the library, is refused by whichever word gives it", () => {
  for (const bad of ["", ".", "..", "../outside", "a/b", "a\\b", "..\\outside", "/etc", "a\u0000", ".held", "_held", "__", 3, ["kitchen"]]) {
    for (const word of WORDS) assert.throws(() => guardUnitNames({ [word]: bad }), refused, `${word} ${JSON.stringify(bad)}`);
    assert.throws(() => guardUnitNames({ channel: "kitchen", source: bad }, { sourceIsUnit: true }), refused);
    // Where a tool takes a channel and a film, neither stands for the other.
    assert.throws(() => guardUnitNames({ channel: bad, film: "tide" }), refused);
    assert.throws(() => guardUnitNames({ film: "tide", channel: bad }), refused);
  }
});

test("`_` is a film's level itself, and no project's name", () => {
  guardUnitNames({ film: "tide", scene: "_", shot: "_" });
  guardUnitNames({ channel: "tide", series: "_", episode: "_" });
  for (const word of ["channel", "film", "project", "owner"]) assert.throws(() => guardUnitNames({ [word]: "_" }), refused, word);
});

test("what a person called a folder is a name, and what names no unit is not held", () => {
  for (const name of ["kitchen", "010-shore", "Vol. 2", "v1.2..3", "Caffè & Tè", "日本", "100%", "a%2Fb", "trailing.", "UPPER"]) {
    for (const word of WORDS) guardUnitNames({ [word]: name });
  }
  guardUnitNames({ channel: "kitchen", series: undefined, episode: null, source: "https://example.org/a", path: "../a", params: {} });
  assert.equal(namesUnit("threadId"), false);
});
