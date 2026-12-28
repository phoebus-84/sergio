// A review thread's file is a person's by the doors every writer asks
// (doors.mjs), whichever function writes: a tool's, the history's, or a writer
// beside it. The gateway's file routes are held by its own test.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askedThrough, inOneGo } from "../src/doors.mjs";
import { changedNames, guardedNames } from "../src/guarded-names.mjs";
import { putCopy, putFile, putFiles, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";
import { placeOutputs } from "../src/unit-outputs.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-threads-")));
const ONE = "harbour/series/boats/episodes/one";
const at = (...parts) => path.join(root, ...parts);
const thread = at(ONE, "reviews/t1.json");
const made = at("made");
after(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  for (const name of fs.readdirSync(root)) fs.rmSync(at(name), { recursive: true, force: true });
  fs.mkdirSync(at(ONE, "reviews/compare"), { recursive: true });
  fs.mkdirSync(at("tide/scenes/shore/shots/close/reviews"), { recursive: true });
  fs.writeFileSync(at("tide/film.yaml"), "title: Tide\n");
  fs.writeFileSync(thread, "as it was");
  fs.writeFileSync(made, "other words");
});

const as = (by, work) => askedThrough({ by, entry: "a tool" }, () => inOneGo(root, work));
const WAYS = {
  putFile: () => putFile(thread, "other words"),
  putFiles: () => putFiles([{ file: at(ONE, "notes.md"), content: "n" }, { file: thread, content: "other words" }]),
  putCopy: () => putCopy(made, thread),
  putMade: () => putMade(made, thread),
  takeAway: () => takeAway(thread),
  takeFolder: () => takeFolder(at(ONE, "reviews")),
};
for (const [way, write] of Object.entries(WAYS)) {
  test(`${way}: refused for the agent, done for a person`, async () => {
    await assert.rejects(as("agent", write), { code: "operator" });
    assert.equal(fs.readFileSync(thread, "utf-8"), "as it was");
    assert.equal(fs.existsSync(at(ONE, "notes.md")), false);
    await as("human", write);
    assert.notEqual(fs.existsSync(thread) ? fs.readFileSync(thread, "utf-8") : null, "as it was");
  });
}

test("the thread's own writer says so, and writes nothing else of a person's by it", async () => {
  const own = { own: "review-thread" };
  await as("agent", () => putFile(thread, "an answer", own));
  assert.equal(fs.readFileSync(thread, "utf-8"), "an answer");
  await assert.rejects(as("agent", () => putFile(at("harbour/settings.yaml"), "agent: {mode: free}\n", own)), { code: "operator" });
});

test("what a tool puts in a unit, in any of its places for a thread, is refused for the agent and not for a person", async () => {
  for (const [dir, unit] of [[ONE, { channel: "harbour", series: "boats", episode: "one" }], ["tide/scenes/shore/shots/close", { channel: "tide", series: "shore", episode: "close" }]]) {
    const outputs = [{ path: "reviews/t9.json", content: "{}" }];
    const put = (origin) => placeOutputs(at(dir), outputs, { root, unit, origin, writer: origin === "agent" ? "pi" : "human" });
    await assert.rejects(put("agent"), /person/);
    assert.equal(fs.existsSync(at(dir, "reviews/t9.json")), false);
    await put("human");
    assert.equal(fs.existsSync(at(dir, "reviews/t9.json")), true);
    // Beside the threads a tool writes as before.
    await placeOutputs(at(dir), [{ path: "reviews/compare/a--b/report.json", content: "{}" }], { root, unit, origin: "agent", writer: "pi" });
  }
});

test("a folder that would become a unit with a thread already in it is a change, by a look at the library as it would be", async () => {
  fs.mkdirSync(at("harbour/series/boats/aside/two/reviews"), { recursive: true });
  const op = { taken: at("harbour/series/boats/aside/two"), put: at("harbour/series/boats/episodes/two") };
  const came = async () => {
    const before = await guardedNames(root);
    return (await changedNames(before, await guardedNames(root, op, before), { strict: true })).filter((change) => change.came !== undefined).map(({ came: place, record }) => [path.relative(root, place), record]);
  };
  assert.deepEqual(await came(), []);
  fs.writeFileSync(at("harbour/series/boats/aside/two/reviews/t1.json"), "{}");
  assert.deepEqual(await came(), [["harbour/series/boats/episodes/two", "review-thread"]]);
});

test("a thread of any unit kept elsewhere through a link is known where it is, and one that would be made there", async () => {
  for (const unit of [ONE, "tide", "tide/scenes/shore", "tide/scenes/shore/shots/close"]) {
    fs.rmSync(at(unit, "reviews"), { recursive: true, force: true });
    const kept = at("harbour/kept", path.basename(unit));
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, "t1.json"), "{}");
    fs.symlinkSync(kept, at(unit, "reviews"));
    for (const name of ["t1.json", "t2.json"]) await assert.rejects(as("agent", () => putFile(path.join(kept, name), "other words")), { code: "operator" }, `${unit}: ${name}`);
    await as("agent", () => putFile(path.join(kept, "notes.md"), "beside them"));
    await as("human", () => putFile(path.join(kept, "t1.json"), "other words"));
  }
});
