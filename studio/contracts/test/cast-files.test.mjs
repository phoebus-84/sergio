// A production's cast (`cast.yaml`) is changed for the agent by what casts, and
// by no other writer: by the doors each asks (doors.mjs), whichever function
// writes, and by any name that leads to the file. A person's change is refused by none.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askedThrough, inOneGo } from "../src/doors.mjs";
import { isCastPlace } from "../src/engine-records.mjs";
import { writeFiles } from "../src/file-history.mjs";
import { changedNames, guardedNames } from "../src/guarded-names.mjs";
import { putFile, putMade, takeAway } from "../src/guarded-write.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-casts-")));
const at = (...parts) => path.join(root, ...parts);
const PLACES = ["harbour/series/boats/cast.yaml", "tide/cast.yaml", "tide/scenes/shore/cast.yaml"];
after(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  for (const name of fs.readdirSync(root)) fs.rmSync(at(name), { recursive: true, force: true });
  fs.mkdirSync(at("harbour/series/boats/episodes/one"), { recursive: true });
  fs.mkdirSync(at("tide/scenes/shore/shots"), { recursive: true });
  fs.writeFileSync(at("tide/film.yaml"), "title: Tide\n");
  for (const place of PLACES) fs.writeFileSync(at(place), "as it was");
});
const as = (by, work) => askedThrough({ by, entry: "a tool" }, () => inOneGo(root, work));

test("where a cast is read: a series, a film and its scenes, and no other level", () => {
  const cast = (place, film) => isCastPlace(place.split("/"), film);
  assert.deepEqual([cast(PLACES[0], false), cast(PLACES[1], true), cast(PLACES[2], true), cast("harbour/series/boats/CAST.yaml", false)], [true, true, true, true]);
  for (const [place, film] of [["harbour/cast.yaml", false], ["cast.yaml", false], ["harbour/series/boats/episodes/one/cast.yaml", false], ["harbour/notes/boats/cast.yaml", false], ["tide/scenes/shore/shots/a/cast.yaml", true]]) assert.equal(cast(place, film), false, place);
});

for (const place of PLACES) {
  test(`${place}: the agent's by what casts alone, and a person's by any writer`, async () => {
    fs.writeFileSync(at("made"), "other");
    for (const write of [() => putFile(at(place), "other"), () => putMade(at("made"), at(place)), () => takeAway(at(place))]) await assert.rejects(as("agent", write), { code: "operator" });
    assert.equal(fs.readFileSync(at(place), "utf-8"), "as it was");
    const history = { root, unit: null, levelDir: path.dirname(at(place)), origin: "agent" };
    await assert.rejects(writeFiles(history, [{ path: "cast.yaml", content: Buffer.from("other") }]), { code: "operator" });
    assert.equal((await writeFiles(history, [{ path: "cast.yaml", content: Buffer.from("cast"), own: "cast" }])).outcome, "written");
    await as("human", () => putFile(at(place), "a person's"));
    assert.equal(fs.readFileSync(at(place), "utf-8"), "a person's");
  });
}

test("one kept elsewhere through a link is the same cast, by the file it leads to", async () => {
  for (const [i, place] of PLACES.entries()) {
    const kept = at(place.split("/")[0], `kept-${i}.yaml`);
    fs.renameSync(at(place), kept);
    fs.symlinkSync(kept, at(place));
    await assert.rejects(as("agent", () => putFile(kept, "other")), { code: "operator" }, place);
    assert.equal(fs.readFileSync(kept, "utf-8"), "as it was");
    await as("human", () => putFile(kept, "a person's"));
  }
});

test("one of a level that is not made yet, where links lead, is held as one that is", async () => {
  // The folder of the series is kept elsewhere: a new one there is a series.
  fs.renameSync(at("harbour/series"), at("harbour/kept"));
  fs.symlinkSync(at("harbour/kept"), at("harbour/series"));
  fs.renameSync(at("tide/scenes"), at("tide/kept"));
  fs.symlinkSync(at("tide/kept"), at("tide/scenes"));
  // A series that is a link to nothing yet.
  fs.symlinkSync(at("harbour/later/ghost"), at("harbour/kept/ghost"));
  for (const place of ["harbour/kept/new/cast.yaml", "tide/kept/new/cast.yaml", "harbour/later/ghost/cast.yaml"]) {
    await assert.rejects(as("agent", () => putFile(at(place), "other")), { code: "operator" }, place);
    assert.equal(fs.existsSync(at(place)), false);
  }
  await as("agent", () => putFile(at("harbour/kept/new/notes.md"), "a note"));
  await as("human", () => putFile(at("harbour/kept/new/cast.yaml"), "a person's"));
});

test("what casts writes no other person's file by it", async () => {
  fs.writeFileSync(at("harbour/settings.yaml"), "agent: {mode: guided}\n");
  await assert.rejects(as("agent", () => putFile(at("harbour/settings.yaml"), "agent: {mode: free}\n", { own: "cast" })), { code: "operator" });
});

test("a folder that would become a series with a cast already in it is a change, and a series renamed is none", async () => {
  const changes = async (from, to) => {
    const before = await guardedNames(root);
    const after = await guardedNames(root, { taken: at(from), put: at(to) }, before);
    return (await changedNames(before, after, { strict: true })).map(({ came, record }) => [came && path.relative(root, came), record]);
  };
  fs.mkdirSync(at("harbour/aside/two"), { recursive: true });
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), []);
  fs.writeFileSync(at("harbour/aside/two/cast.yaml"), "x");
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), [["harbour/series/two", "cast"]]);
  assert.deepEqual(await changes("harbour/series/boats", "harbour/series/ships"), []);
});
