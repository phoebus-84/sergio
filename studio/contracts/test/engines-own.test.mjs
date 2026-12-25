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
  // Nor by a store that is a link to another's.
  fs.rmSync(at("acme", ".cache"), { recursive: true });
  fs.symlinkSync(at("other", ".cache"), at("acme", ".cache"));
  await assert.rejects(inStore(() => putFile(path.join(store, "x"), "x", OWN)), refused("acme/.cache/media/x"));
  assert.deepEqual(fs.readdirSync(at("other", ".cache", "media")), []);
  // One refused leaves what is asked for after it as it was.
  await atTheDoors(root, () => putFile(notes, "again"));
  assert.equal(fs.readFileSync(notes, "utf-8"), "again");
});

test("writes through no link of its store, be it the first write of a go or a later one, and takes away the link alone", async () => {
  const beside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contracts-engines-beside-")));
  try {
    fs.writeFileSync(path.join(beside, "kept"), "outside");
    fs.mkdirSync(path.join(store, "h"));
    fs.writeFileSync(path.join(store, "h", "own"), "own");
    const name = path.join(store, "h", "proof");
    const targets = [at("acme", "notes.md"), at("acme", "not-there.md"), at("acme", "series"), path.join(beside, "kept"), path.join(beside, "not-there"), path.join(store, "h", "own"), path.join(store, "h", "not-there")];
    const seen = () => targets.map((file) => (!fs.existsSync(file) ? null : fs.statSync(file).isDirectory() ? fs.readdirSync(file) : fs.readFileSync(file, "utf-8")));
    const was = seen();
    for (const target of targets) {
      fs.symlinkSync(target, name);
      for (const write of [() => putFile(name, "x", OWN), () => putCopy(at("acme", "notes.md"), name, OWN), () => placeAsked(name, OWN), () => makeFolder(name, OWN)]) {
        await assert.rejects(inStore(write), refused("acme/.cache/media/h/proof"), target);
        await assert.rejects(inStore(() => { putFile(path.join(store, "first"), "1", OWN); write(); }), refused("acme/.cache/media/h/proof"), target);
      }
      assert.deepEqual(seen(), was, target);
      assert.equal(fs.readlinkSync(name), target);
      // Taken away, or replaced, it is the link that goes.
      await inStore(() => { takeAway(name, OWN); putFile(name, "mine", OWN); });
      assert.equal(fs.readFileSync(name, "utf-8"), "mine");
      fs.rmSync(name);
      fs.symlinkSync(target, name);
      fs.writeFileSync(at("made"), "made");
      await inStore(() => putMade(at("made"), name, OWN));
      assert.ok(fs.lstatSync(name).isFile());
      fs.rmSync(name);
      assert.deepEqual(seen(), was, target);
    }
    // By a name the library is reached by that is a link itself, it is the same store.
    const other = path.join(beside, "library");
    fs.symlinkSync(root, other);
    await enginesOwn(other, { own: "media-copies", store: path.join(other, "acme", ".cache", "media") }, () => putFile(path.join(other, "acme", ".cache", "media", "x"), "x", OWN));
    await enginesOwn(other, { own: "media-copies", store }, () => putFile(path.join(store, "y"), "y", OWN));
    assert.deepEqual(["x", "y"].map((each) => fs.readFileSync(path.join(store, each), "utf-8")), ["x", "y"]);
    // A project kept elsewhere, by a link in the library, has its store there; nothing else of it is written.
    const far = path.join(beside, "far", ".cache", "media");
    fs.mkdirSync(far, { recursive: true });
    fs.symlinkSync(path.join(beside, "far"), at("far"));
    await inStore(() => putFile(path.join(far, "x"), "x", OWN), { store: far });
    assert.equal(fs.readFileSync(at("far", ".cache", "media", "x"), "utf-8"), "x");
    fs.symlinkSync(path.join(beside, "kept"), path.join(far, "proof"));
    for (const file of [path.join(far, "proof"), path.join(beside, "far", "notes.md"), path.join(store, "x")]) {
      await assert.rejects(inStore(() => putFile(file, "y", OWN), { store: far }), { code: "ENGINE_RECORD" }, file);
    }
    await assert.rejects(inStore(() => putFile(path.join(beside, "far", "x"), "y", OWN), { store: path.join(beside, "far") }), { code: "ENGINE_RECORD" });
    assert.equal(fs.readFileSync(path.join(beside, "kept"), "utf-8"), "outside");
  } finally {
    fs.rmSync(beside, { recursive: true, force: true });
  }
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
