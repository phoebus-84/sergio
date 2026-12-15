// A unit's title, and the name a client shows for it (#207).

import { test } from "node:test";
import assert from "node:assert/strict";
import { unitName, unitTitle } from "../src/unit-title.mjs";

test("a manifest's title is taken when it is a string with something in it", () => {
  assert.equal(unitTitle({ title: "Tide" }), "Tide");
  for (const manifest of [{ title: "" }, { title: "  " }, { title: 7 }, {}, null, [], "Tide"]) {
    assert.equal(unitTitle(manifest), null, JSON.stringify(manifest));
  }
});

test("a unit is named by its title, else by its slug, never by its slug in words", () => {
  assert.equal(unitName({ slug: "first-light", title: null }), "first-light");
  assert.equal(unitName({ slug: "tide", title: "Tide" }), "Tide");
});
