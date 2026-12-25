// What the engine writes for itself, in a store of its own (src/doors.mjs,
// enginesOwn): in nobody's name, whatever it is part of, by a look taken for
// it, and nowhere but in the store it names. In the agent's own process it is
// the agent's all the same.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { agentsProcess, askedThrough, atTheDoors, enginesOwn, lookedAt } from "../src/doors.mjs";
import { makeFolder, placeAsked, putCopy, putFile, putFiles, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";

const OWN = { own: "media-copies" };
let root;
let store;
const at = (...names) => path.join(root, ...names);
const inStore = (work, given = {}) => enginesOwn(root, { own: "media-copies", store, ...given }, work);
const refused = (named) => (error) => {
  assert.equal(error.code, "ENGINE_RECORD");
  assert.equal(error.details.path, named);
  assert.match(error.message, /Nothing was written/);
  return true;
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-engines-own-")));
  store = at("acme", ".cache", "media");
  for (const dir of [store, at("other", ".cache", "media"), at("acme", "series")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(at("acme", "notes.md"), "a person's words");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test("writes in its store by a look of its own, whoever asked for what it is part of", async () => {
  const work = () => {
    assert.equal(lookedAt(), root);
    makeFolder(path.join(store, "h"), OWN);
    putFile(path.join(store, "h", "measure.json"), "1", OWN);
    return "done";
  };
  for (const by of ["agent", "human", undefined]) {
    assert.equal(await (by ? askedThrough({ by, entry: "GET /media" }, () => inStore(work)) : inStore(work)), "done");
    assert.equal(fs.readFileSync(path.join(store, "h", "measure.json"), "utf-8"), "1");
    fs.rmSync(path.join(store, "h"), { recursive: true });
  }
  // The agent's own hand stays out of it.
  await assert.rejects(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => putFile(path.join(store, "x"), "x"))), { code: "ENGINE_RECORD" });
});

test("writes nothing outside the store it names, by any way of writing", async () => {
  const made = at("made");
  const notes = at("acme", "notes.md");
  const fresh = () => fs.writeFileSync(made, "made");
  const ways = {
    putFile: (file) => putFile(file, "x", OWN), putFiles: (file) => putFiles([{ file, content: "x" }]), putCopy: (file) => putCopy(made, file, OWN), putMade: (file) => putMade(made, file, OWN),
    makeFolder: (file) => makeFolder(file, OWN), placeAsked: (file) => placeAsked(file, OWN), takeAway: (file) => takeAway(file, OWN),
  };
  const elsewhere = ["acme/notes.md", "acme/series/new.md", "acme/.cache/x", "acme/.cache/media", "acme/.cache/media-2/x", "other/.cache/media/x", "acme/.cut/history/1.json"];
  for (const named of elsewhere) {
    for (const [way, write] of Object.entries(ways)) {
      fresh();
      await assert.rejects(inStore(() => write(at(...named.split("/")))), refused(named), `${way} ${named}`);
    }
  }
  await assert.rejects(inStore(() => takeFolder(at("acme", "series"), OWN)), refused("acme/series"));
  assert.equal(fs.readFileSync(notes, "utf-8"), "a person's words");
  assert.deepEqual([fs.readdirSync(at("acme")).sort(), fs.readdirSync(at("acme", "series")), fs.readdirSync(at("other", ".cache", "media")), fs.readdirSync(store)], [[".cache", "notes.md", "series"], [], [], []]);
  // Nor by saying another asked: what is part of it stays in it.
  await assert.rejects(inStore(() => askedThrough({ by: "human", entry: "a route" }, () => { putFile(notes, "x"); })), refused("notes.md"));
  // Nor through a link kept in it, or in a folder it names that is not that store.
  fs.symlinkSync(at("acme", "series"), path.join(store, "way"));
  await assert.rejects(inStore(() => putFile(path.join(store, "way", "x"), "x", OWN)), refused("acme/.cache/media/way/x"));
  await assert.rejects(inStore(() => putFile(at("acme", "series", "x"), "x", OWN), { store: at("acme", "series") }), refused("acme/series/x"));
  assert.deepEqual(fs.readdirSync(at("acme", "series")), []);
  // One refused leaves what is asked for after it as it was.
  await atTheDoors(root, () => putFile(notes, "again"));
  assert.equal(fs.readFileSync(notes, "utf-8"), "again");
});

// Last: from here on this process is the agent's.
test("is the agent's in the agent's own process: a person's file that is kept in the store is refused", async () => {
  // The project's settings are a link to a file of the store.
  const kept = path.join(store, "kept.yaml");
  fs.writeFileSync(kept, "a: 1\n");
  fs.symlinkSync(kept, at("acme", "settings.yaml"));
  const write = () => inStore(() => putFile(kept, "a: 2\n", OWN));
  // Elsewhere it is nobody's, though the agent asked for what it is part of.
  await askedThrough({ by: "agent", entry: "GET /media" }, write);
  assert.equal(fs.readFileSync(kept, "utf-8"), "a: 2\n");
  agentsProcess();
  await assert.rejects(inStore(() => putFile(kept, "a: 3\n", OWN)), { code: "operator" });
  assert.equal(fs.readFileSync(kept, "utf-8"), "a: 2\n");
  await inStore(() => putFile(path.join(store, "other.json"), "1", OWN));
  assert.equal(fs.readFileSync(path.join(store, "other.json"), "utf-8"), "1");
});
