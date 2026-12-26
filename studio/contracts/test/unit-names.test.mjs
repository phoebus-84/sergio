// What a unit may be called, by everyone who asks (ADR-0115): the look that a
// level's settings, moves and older spend are guarded by, the layout that makes
// a unit's path, and the budget's reader by it. One function says it
// (`isLevelName`); this walks them over the same names, so that none takes for a
// unit what another does not hold as one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBudgetEnvelope } from "../src/budget.mjs";
import { askedThrough, atTheDoors } from "../src/doors.mjs";
import { guardedNames } from "../src/guarded-names.mjs";
import { putFile } from "../src/guarded-write.mjs";
import { UNIT_NAME, UnitNameError, episodePath, isLevelName, seriesPath } from "../src/layout.mjs";
import { guardUnitNames } from "../src/unit-address.mjs";

/** Each name, and whether a level may have it. */
const NAMES = [
  ["one", true], ["A", true], ["one.", true], ["one ", true], ["a--b", true], ["Vol. 2", true], ["a..b", true], ["x_", true], ["-", true], ["n".repeat(200), true],
  // Looks like one that is no level's, and is another name.
  ["\uff3f", true], ["\uff3fx", true], ["\u2024x", true], ["\u203f", true],
  ["_", false], ["__", false], ["_x", false], ["_ ", false], [".x", false], ["._", false], ["...", false], [". ", false],
];
/** Those no folder can have: only who is handed a name meets them. */
const NO_FOLDERS = ["", ".", "..", "a/b", "/", "a\\b", "a\0b"];

const parse = (text) => JSON.parse(text);
const refusesName = (error) => error instanceof UnitNameError && error.code === UNIT_NAME;
const says = (work) => { try { work(); return true; } catch (error) { assert.ok(refusesName(error), String(error)); return false; } };

/** A unit in each place a name may have in a library: how it is asked for, and the folder that a look has it at. */
const PLACES = {
  "a series": { at: (name) => ["chan", "series", name], ref: (name) => ({ channel: "chan", series: name, episode: "one" }) },
  "an episode": { at: (name) => ["chan", "series", "boats", "episodes", name], ref: (name) => ({ channel: "chan", series: "boats", episode: name }) },
  "an episode of a series so named": { at: (name) => ["chan", "series", name, "episodes", "one"], ref: (name) => ({ channel: "chan", series: name, episode: "one" }) },
  "a scene": { at: (name) => ["film", "scenes", name], ref: (name) => ({ channel: "film", series: name, episode: "one" }), film: true },
  "a shot": { at: (name) => ["film", "scenes", "shore", "shots", name], ref: (name) => ({ channel: "film", series: "shore", episode: name }), film: true },
  "a shot of a scene so named": { at: (name) => ["film", "scenes", name, "shots", "one"], ref: (name) => ({ channel: "film", series: name, episode: "one" }), film: true },
  "a film": { at: (name) => [name], ref: (name) => ({ channel: name, series: "shore", episode: "one" }), marked: true },
  "a channel": { at: (name) => [name], ref: (name) => ({ channel: name, series: "boats", episode: "one" }) },
};

test("a name is a unit's for the guard, the layout, the budget and the tools' names alike, or for none of them", async (t) => {
  for (const [where, { at, ref, film }] of Object.entries(PLACES)) {
    const { marked } = PLACES[where];
    const root = realpathSync(mkdtempSync(join(tmpdir(), "unit-names-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "film"));
    writeFileSync(join(root, "film", "film.yaml"), "slug: film\n");
    for (const [name] of NAMES) {
      mkdirSync(join(root, ...at(name)), { recursive: true });
      if (marked) writeFileSync(join(root, name, "film.yaml"), "slug: x\n");
    }
    const look = await guardedNames(root);
    for (const [name, is] of NAMES) {
      const what = `${where} called ${JSON.stringify(name.slice(0, 20))}`;
      assert.equal(isLevelName(name), is, what);
      assert.equal(look.levels.has(join(root, ...at(name))), is, `${what}, to the guard`);
      const { channel, series, episode } = ref(name);
      // `_` is a film's own level, and that is the film's or the scene's folder: held as that, and no folder of its own.
      if (film && name === "_" && where !== "a shot of a scene so named") {
        const own = where === "a scene" ? ["film"] : ["film", "scenes", "shore"];
        assert.equal(episodePath(root, channel, series, "_"), join(root, ...own));
        assert.ok(look.levels.has(join(root, ...own)));
        continue;
      }
      // A film has no shot outside a scene: refused, in its own words.
      if (film && name === "_") {
        assert.throws(() => episodePath(root, channel, series, episode), { code: "SHOT_OUTSIDE_SCENE" });
        continue;
      }
      assert.equal(says(() => episodePath(root, channel, series, episode)), is, `${what}, to the layout`);
      if (where === "a series" || where === "a scene") assert.equal(says(() => seriesPath(root, channel, series)), is, `${what}, to the layout of a series`);
      const reads = await resolveBudgetEnvelope(root, { channel, series, episode }, parse).then(() => true, (error) => (assert.ok(refusesName(error), String(error)), false));
      assert.equal(reads, is, `${what}, to the budget`);
      // Whoever is handed a name alone lets `_` by, for a film; the layout then says it, as above.
      if (name !== "_") assert.equal(says(() => guardUnitNames({ channel, series, episode })), is, `${what}, to whoever is handed it`);
    }
    for (const name of NO_FOLDERS) {
      const { channel, series, episode } = ref(name);
      assert.equal(isLevelName(name), false);
      assert.equal(says(() => episodePath(root, channel, series, episode)), false, `${where}: ${JSON.stringify(name)}`);
    }
  }
});

test("settings are a person's to write at every place whose budget is read, by the doors of a tool", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "unit-names-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "chan", "series", "boats", "episodes"), { recursive: true });
  // The doors hold it for a name no level has too: more than is read, never less.
  for (const [name, is] of NAMES.filter(([, each]) => each)) for (const parts of [["series", name], ["series", "boats", "episodes", name], ["series", name, "episodes", "one"]]) {
    const file = join(root, "chan", ...parts, "settings.yaml");
    await assert.rejects(askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => putFile(file, "{}"))), { code: "operator" }, file);
    assert.equal(existsSync(file), !is, file);
  }
});
