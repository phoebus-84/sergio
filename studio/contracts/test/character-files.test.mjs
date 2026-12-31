// A character's record (`character.yaml`) is changed for the agent by what keeps
// characters, and by no other writer, by any name that leads to the file, as a
// cast is (cast-files.test.mjs). A person's change is refused by none.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askedThrough, inOneGo } from "../src/doors.mjs";
import { isCharacterPlace } from "../src/engine-records.mjs";
import { changedNames, guardedNames } from "../src/guarded-names.mjs";
import { putFile, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-characters-")));
const at = (...parts) => path.join(root, ...parts);
const LEVELS = ["harbour", "harbour/series/boats", "tide", "tide/scenes/shore"];
const record = (level, id = "fox") => `${level}/characters/${id}/character.yaml`;
const put = (file, text) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); };
after(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  for (const name of fs.readdirSync(root)) fs.rmSync(at(name), { recursive: true, force: true });
  fs.mkdirSync(at("harbour/series/boats/episodes/one"), { recursive: true });
  put("tide/film.yaml", "title: Tide\n");
  for (const level of LEVELS) put(record(level), "as it was");
});
const as = (by, work) => askedThrough({ by, entry: "a tool" }, () => inOneGo(root, work));

test("where a character's record is read: of a channel, a series, a film and a scene, and nowhere else", () => {
  const is = (place, film) => isCharacterPlace(place.split("/"), film);
  assert.deepEqual(LEVELS.map((level) => is(record(level), level.startsWith("tide"))), [true, true, true, true]);
  assert.equal(is("harbour/Characters/fox/CHARACTER.yaml", false), true);
  for (const [place, film] of [["characters/fox/character.yaml", false], ["harbour/characters/character.yaml", false], ["harbour/characters/fox/forms/character.yaml", false], ["harbour/notes/boats/characters/fox/character.yaml", false], [`harbour/series/boats/episodes/one/characters/fox/character.yaml`, false], ["harbour/characters/fox/character.md", false]]) assert.equal(is(place, film), false, place);
});

for (const level of LEVELS) {
  test(`${level}: the agent's by what keeps characters alone, and a person's by any writer`, async () => {
    const file = at(record(level));
    put("made", "other");
    for (const write of [() => putFile(file, "other"), () => putMade(at("made"), file), () => takeAway(file), () => takeFolder(path.dirname(file)), () => putFile(at(record(level, "new")), "other")]) await assert.rejects(as("agent", write), { code: "operator" });
    assert.equal(fs.readFileSync(file, "utf-8"), "as it was");
    await as("agent", () => putFile(file, "kept", { own: "character" }));
    await as("agent", () => putFile(path.join(path.dirname(file), "character.md"), "its text"));
    await as("human", () => putFile(file, "a person's"));
    assert.equal(fs.readFileSync(file, "utf-8"), "a person's");
  });
}

test("one kept elsewhere through a link is the same, whichever of its folders the link is at, one not made yet too", async () => {
  for (const level of LEVELS) for (const below of ["characters/fox/character.yaml", "characters/fox", "characters"]) {
    const [linked, kept] = [at(level, below), at(level.split("/")[0], "kept")];
    fs.renameSync(linked, kept);
    fs.symlinkSync(kept, linked);
    const file = path.join(kept, path.relative(linked, at(record(level))));
    await assert.rejects(as("agent", () => putFile(file, "other")), { code: "operator" }, `${level} ${below}`);
    if (below === "characters") {
      await assert.rejects(as("agent", () => putFile(path.join(kept, "new/character.yaml"), "other")), { code: "operator" }, `${level} new`);
      await as("agent", () => putFile(path.join(kept, "new/notes.md"), "a note"));
    }
    await as("human", () => putFile(file, "as it was"));
    fs.unlinkSync(linked);
    fs.renameSync(kept, linked);
  }
});

test("one of a level that is not made yet, where links lead, is held as one that is", async () => {
  fs.renameSync(at("harbour/series"), at("harbour/kept"));
  fs.symlinkSync(at("harbour/kept"), at("harbour/series"));
  fs.symlinkSync(at("harbour/later/ghost"), at("harbour/kept/ghost"));
  for (const level of ["harbour/kept/boats", "harbour/kept/new", "harbour/later/ghost"]) {
    await assert.rejects(as("agent", () => putFile(at(record(level, "new")), "other")), { code: "operator" }, level);
  }
});

test("a folder that would become a series with a character in it is a change, and a series renamed is none", async () => {
  const changes = async (from, to) => {
    const before = await guardedNames(root);
    const after = await guardedNames(root, { taken: at(from), put: at(to) }, before);
    return (await changedNames(before, after, { strict: true })).map(({ came, record: what }) => [came && path.relative(root, came), what]);
  };
  put("harbour/aside/two/characters/owl/character.md", "a text");
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), []);
  put("harbour/aside/two/characters/owl/character.yaml", "x");
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), [["harbour/series/two", "character"]]);
  assert.deepEqual(await changes("harbour/series/boats", "harbour/series/ships"), []);
});
