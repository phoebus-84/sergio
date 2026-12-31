// The record of a place of a channel or a series (`locations/<id>/location.yaml`)
// is changed for the agent by the function that writes one, and by no other
// writer, by any name that leads to it. A person's change is refused by none, and
// a film's places are held by nothing (ADR-0133).

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askedThrough, inOneGo } from "../src/doors.mjs";
import { engineRecordAt, isPlaceRecord, personsRecordAt, personsRecordOn } from "../src/engine-records.mjs";
import { writeFiles } from "../src/file-history.mjs";
import { changedNames, guardedNames, isUntouchedBy } from "../src/guarded-names.mjs";
import { putFile, putMade, takeAway } from "../src/guarded-write.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-places-")));
const at = (...parts) => path.join(root, ...parts);
const PLACES = ["harbour/locations/quay/location.yaml", "harbour/series/boats/locations/quay/location.yaml"];
const put = (place, text = "as it was") => {
  fs.mkdirSync(path.dirname(at(place)), { recursive: true });
  fs.writeFileSync(at(place), text);
};
after(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  for (const name of fs.readdirSync(root)) fs.rmSync(at(name), { recursive: true, force: true });
  fs.mkdirSync(at("harbour/series/boats/episodes/one"), { recursive: true });
  put("tide/film.yaml", "title: Tide\n");
  fs.mkdirSync(at("tide/scenes/shore/shots"), { recursive: true });
  for (const place of PLACES) put(place);
});
const as = (by, work) => askedThrough({ by, entry: "a tool" }, () => inOneGo(root, work));
const refused = (place, message) => assert.rejects(as("agent", () => putFile(at(place), "other")), { code: "operator" }, message ?? place);

test("where a place's record is read: a channel and a series, and no film, episode or other folder", () => {
  const is = (place, film = false) => isPlaceRecord(place.split("/"), film);
  assert.deepEqual([...PLACES, "harbour/Locations/quay/LOCATION.yaml"].map((place) => is(place)), [true, true, true]);
  for (const place of ["harbour/locations/location.yaml", "harbour/notes/quay/location.yaml", "harbour/locations/quay/sets/location.yaml", "harbour/notes/boats/locations/quay/location.yaml", "harbour/series/boats/episodes/one/locations/quay/location.yaml"]) assert.equal(is(place), false, place);
  for (const place of ["tide/locations/quay/location.yaml", "tide/scenes/shore/locations/quay/location.yaml"]) assert.equal(is(place, true), false, place);
  // It is the work itself, and no record the engine alone writes.
  for (const place of PLACES) assert.equal(engineRecordAt(place.split("/")), null);
});

for (const place of PLACES) {
  test(`${place}: the agent's by what writes a place alone, and a person's by any writer`, async () => {
    fs.writeFileSync(at("made"), "other");
    for (const write of [() => putFile(at(place), "other"), () => putMade(at("made"), at(place)), () => takeAway(at(place))]) await assert.rejects(as("agent", write), { code: "operator" });
    const history = { root, unit: null, levelDir: path.dirname(at(place)), origin: "agent" };
    await assert.rejects(writeFiles(history, [{ path: "location.yaml", content: Buffer.from("other") }]), { code: "operator" });
    assert.equal(fs.readFileSync(at(place), "utf-8"), "as it was");
    assert.equal((await writeFiles(history, [{ path: "location.yaml", content: Buffer.from("a place"), own: "location" }])).outcome, "written");
    await as("human", () => putFile(at(place), "a person's"));
    assert.equal(fs.readFileSync(at(place), "utf-8"), "a person's");
    // What is beside it is anyone's.
    await as("agent", () => putFile(path.join(path.dirname(at(place)), "pictures/a.png"), "x"));
  });

  test(`${place}: the same record where it, its folder or locations/ is kept elsewhere`, async () => {
    const parts = place.split("/");
    for (const up of [0, 1, 2]) {
      const linked = at(...parts.slice(0, parts.length - up));
      const kept = at("harbour", `kept-${up}`);
      fs.renameSync(linked, kept);
      fs.symlinkSync(kept, linked);
      const real = path.relative(root, path.join(kept, ...parts.slice(parts.length - up)));
      await refused(real);
      assert.equal(fs.readFileSync(at(real), "utf-8"), "as it was");
      // Nor one that is not there yet, in a folder of places kept elsewhere.
      if (up === 2) await refused(path.join(path.relative(root, kept), "new/location.yaml"));
      await as("human", () => putFile(at(real), "as it was"));
      fs.unlinkSync(linked);
      fs.renameSync(kept, linked);
    }
  });
}

test("one of a series that is not made yet, where links lead, is held as one that is", async () => {
  fs.renameSync(at("harbour/series"), at("harbour/kept"));
  fs.symlinkSync(at("harbour/kept"), at("harbour/series"));
  await refused("harbour/kept/new/locations/quay/location.yaml");
  await as("agent", () => putFile(at("harbour/kept/new/locations/quay/notes.md"), "a note"));
});

test("a path through a record's name is held as the record is, by its own place and where a link leads", async () => {
  fs.mkdirSync(at("tide/artifacts"), { recursive: true });
  for (const through of ["harbour/locations/new/location.yaml", "harbour/series/boats/locations/new/location.yaml", "harbour/series/boats/cast.yaml", "tide/cast.yaml", "tide/scenes/shore/cast.yaml", "tide/artifacts/cut-record.json", "harbour/references/a.reference.json"]) {
    for (const below of ["x.md", "a/b/x.md"]) await refused(`${through}/${below}`);
    assert.equal(fs.existsSync(at(through)), false);
  }
  fs.renameSync(at("harbour/series"), at("harbour/kept"));
  fs.symlinkSync(at("harbour/kept"), at("harbour/series"));
  for (const through of ["harbour/kept/boats/locations/new/location.yaml", "harbour/kept/boats/cast.yaml", "harbour/kept/new/cast.yaml", "harbour/kept/new/locations/quay/location.yaml"]) await refused(`${through}/x.md`);
  await as("agent", () => putFile(at("harbour/kept/boats/locations/new/pictures/x.md"), "x"));
});

test("a path through a record that is itself a link is held where the link leads, whether or not anything is there", async () => {
  for (const [i, record] of [...PLACES, "harbour/series/boats/cast.yaml"].entries()) {
    fs.rmSync(at(record), { force: true });
    fs.symlinkSync(at("harbour", `later-${i}.yaml`), at(record));
    for (const below of ["", "/x.md", "/a/b/x.md"]) await refused(`harbour/later-${i}.yaml${below}`);
    assert.equal(fs.existsSync(at("harbour", `later-${i}.yaml`)), false);
  }
  await as("agent", () => putFile(at("harbour/later-9.yaml"), "x"));
});

test("a path goes through a record's place by its own names, and what is kept of earlier contents is another door's", () => {
  const on = (place) => personsRecordOn(place.split("/"), false);
  assert.deepEqual([on("harbour/series/boats/cast.yaml/a/b.md"), on("harbour/locations/quay/location.yaml/b.md"), on("harbour/references/a.reference.json/b.md")].map((found) => [found.record, found.level]), [["cast", 3], ["location", 1], ["reference-picture", 1]]);
  // The store keeps what a record said before in a folder of the record's name.
  const kept = "harbour/.revisions/references/a.reference.json";
  assert.equal(on(`${kept}/1`), null);
  assert.equal(engineRecordAt(`${kept}/1`.split("/")), "revisions");
  assert.equal(personsRecordAt(kept.split("/"), false).record, "reference-picture");
});

test("what is made by a record's name where a level's link leads to nothing yet, or in a folder set aside, is not taken for nothing", async () => {
  const look = await guardedNames(root);
  for (const place of ["harbour/aside/location.yaml", "harbour/aside/cast.yaml"]) assert.equal(isUntouchedBy(look, at(place)), false, place);
  assert.equal(isUntouchedBy(look, at("harbour/aside/notes.md")), true);
  // A series that is a link to a folder that is not there: a place's record made below it would be read as the series'.
  fs.symlinkSync(at("harbour/later"), at("harbour/series/ghost"));
  await refused("harbour/later/locations/quay/location.yaml");
  await as("agent", () => putFile(at("harbour/later/notes.md"), "x"));
});

test("a film's locations/ is held by nothing, whatever a file there is called", async () => {
  for (const place of ["tide/locations/quay/location.yaml", "tide/locations/quay.md", "tide/scenes/shore/locations/quay/location.yaml"]) {
    await as("agent", () => putFile(at(place), "the agent's"));
    assert.equal(fs.readFileSync(at(place), "utf-8"), "the agent's");
  }
});

test("what writes a place writes no other person's file by it", async () => {
  put("harbour/settings.yaml", "agent: {mode: guided}\n");
  await assert.rejects(as("agent", () => putFile(at("harbour/settings.yaml"), "agent: {mode: free}\n", { own: "location" })), { code: "operator" });
});

test("a folder that would become a series with a place already in it is a change, and a series renamed is none", async () => {
  const changes = async (from, to) => {
    const before = await guardedNames(root);
    const after = await guardedNames(root, { taken: at(from), put: at(to) }, before);
    return (await changedNames(before, after, { strict: true })).map(({ came, record }) => [came && path.relative(root, came), record]);
  };
  put("harbour/aside/two/locations/quay/notes.md");
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), []);
  put("harbour/aside/two/locations/quay/location.yaml");
  assert.deepEqual(await changes("harbour/aside/two", "harbour/series/two"), [["harbour/series/two", "location"]]);
  assert.deepEqual(await changes("harbour/series/boats", "harbour/series/ships"), []);
});

test("settings that are no regular file, or longer than any, are not the agent's to write, whatever they would say; and a person's to take away", async () => {
  const file = at("harbour/notes/settings.yaml");
  put("harbour/notes/settings.yaml", `# ${"x".repeat(2 ** 21)}\n`);
  for (const write of [() => putFile(file, "a: 1\n"), () => takeAway(file)]) await assert.rejects(as("agent", write), { code: "operator", message: /is no regular file, or is larger than any settings/ });
  await as("human", () => takeAway(file));
  assert.equal(fs.existsSync(file), false);
});
