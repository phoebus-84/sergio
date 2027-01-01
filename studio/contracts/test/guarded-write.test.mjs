// What writes beside the history asks for the place first (doors.mjs,
// guarded-write.mjs): by the look its request, or its tool's call, took.

import assert from "node:assert/strict";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DoorRefused, askedThrough, atTheDoors } from "../src/doors.mjs";
import { moveFolder, placeAsked, putCopy, putFile, putFiles, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";
import { decidesBy } from "../src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

/** A channel whose settings are kept in `kept/`, and an episode of it whose journal is. */
function library(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guarded-write-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const unit = join(root, "c/series/s/episodes/e");
  mkdirSync(join(unit, "journal"), { recursive: true });
  mkdirSync(join(root, "c/kept"));
  writeFileSync(join(root, "c/kept/settings.md"), "agent: {mode: guarded}\n");
  symlinkSync("kept/settings.md", join(root, "c/settings.yaml"));
  writeFileSync(join(root, "c/kept/lines.jsonl"), "{}\n");
  symlinkSync(join(root, "c/kept/lines.jsonl"), join(unit, "journal/events.jsonl"));
  return { root, unit, at: (...parts) => join(root, ...parts) };
}
const as = (by, root, work) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));
const refused = (code) => (error) => error instanceof DoorRefused && error.code === code;

test("a person's file is held from the agent by any of its names, and the engine's from anyone", async (t) => {
  const { root, unit, at } = library(t);
  for (const file of [at("c/kept/settings.md"), at("c/settings.yaml"), at("c/series/s/settings.yaml")]) {
    await assert.rejects(as("agent", root, () => putFile(file, "agent: {mode: free}\n")), refused("operator"), file);
  }
  for (const by of ["agent", "human"]) {
    for (const file of [at("c/kept/lines.jsonl"), join(unit, "journal/events.jsonl"), join(unit, "journal/steps/x.json")]) {
      await assert.rejects(as(by, root, () => putFile(file, "")), refused("ENGINE_RECORD"), `${by} ${file}`);
      await assert.rejects(as(by, root, () => putFiles([{ file: join(unit, "notes.md"), content: "" }, { file, content: "" }])), refused("ENGINE_RECORD"));
    }
    await assert.rejects(as(by, root, () => putCopy(at("c/kept/settings.md"), at("c/kept/lines.jsonl"))), refused("ENGINE_RECORD"));
    await assert.rejects(as(by, root, () => takeAway(at("c/kept/lines.jsonl"))), refused("ENGINE_RECORD"));
    await assert.rejects(as(by, root, () => takeAway(join(unit, "journal/events.jsonl"))), refused("ENGINE_RECORD"));
    await assert.rejects(as(by, root, () => moveFolder(at("c/kept"), at("c/aside"), ["lines.jsonl"])), DoorRefused);
  }
  assert.equal(existsSync(join(unit, "notes.md")), false, "none of several is written");
  assert.equal(readFileSync(at("c/kept/lines.jsonl"), "utf-8"), "{}\n");
  await as("human", root, () => putFile(at("c/settings.yaml"), "agent: {mode: free}\n"));
  assert.equal(readFileSync(at("c/kept/settings.md"), "utf-8"), "agent: {mode: free}\n");
  assert.ok(lstatSync(at("c/settings.yaml")).isSymbolicLink(), "a link is followed, and stays");
});

test("the record of an episode's cut is held from the agent, as a shot's is, and its history from anyone (ADR-0116)", async (t) => {
  const { root, unit, at } = library(t);
  mkdirSync(join(unit, "artifacts"));
  const record = join(unit, "artifacts/cut-record.json");
  writeFileSync(record, "{}\n");
  symlinkSync(record, join(unit, "notes.json"));
  const ways = { written: () => putFile(record, "x"), "through a link": () => putFile(join(unit, "notes.json"), "x"), "taken away": () => takeAway(record), "copied over": () => putCopy(at("c/kept/settings.md"), record), "of one set aside": () => putFile(at("c/series/s/drafts/e/artifacts/cut-record.json"), "x"), "of an episode not there yet": () => putFile(at("c/series/s/episodes/new/artifacts/cut-record.json"), "x") };
  for (const [way, write] of Object.entries(ways)) await assert.rejects(as("agent", root, write), refused("operator"), way);
  assert.equal(readFileSync(record, "utf-8"), "{}\n");
  for (const by of ["agent", "human"]) await assert.rejects(as(by, root, () => putFile(join(unit, ".cut/history/index.json"), "{}")), refused("ENGINE_RECORD"), by);
  // The engine's own writer has it by its name; and a file so named in another folder than a cut's is anyone's.
  await as("agent", root, () => putFile(record, "kept", { own: "cut-record" }));
  await as("agent", root, () => putFile(at("c/series/s/notes/cut-record.json"), "x"));
  assert.equal(readFileSync(record, "utf-8"), "kept");
});

test("a new file takes the name: another name of the old one keeps what it had, and nothing is left beside it", async (t) => {
  const { root, unit } = library(t);
  const file = join(unit, "a.json");
  writeFileSync(file, "old");
  chmodSync(file, 0o640);
  linkSync(file, join(unit, "b.json"));
  await as("agent", root, () => putFile(file, "new"));
  assert.deepEqual([readFileSync(file, "utf-8"), readFileSync(join(unit, "b.json"), "utf-8"), statSync(file).mode & 0o777], ["new", "old", 0o640]);
  await assert.rejects(as("agent", root, () => putFile(file, "other", { fresh: true })), { code: "EEXIST" });
  writeFileSync(join(unit, "made"), "made");
  await as("agent", root, () => putMade(join(unit, "made"), file));
  assert.equal(readFileSync(file, "utf-8"), "made");
  assert.deepEqual(readdirSync(unit).sort(), ["a.json", "b.json", "journal"]);
});

test("several files are written, or none", async (t) => {
  const { root, unit } = library(t);
  writeFileSync(join(unit, "a"), "a");
  mkdirSync(join(unit, "c", "full"), { recursive: true });
  await assert.rejects(as("human", root, () => putFiles([{ file: join(unit, "a"), content: "x" }, { file: join(unit, "b"), content: "x" }, { file: join(unit, "c"), content: "x" }])));
  assert.equal(readFileSync(join(unit, "a"), "utf-8"), "a");
  assert.deepEqual(readdirSync(unit).sort(), ["a", "c", "journal"]);
});

test("with no look taken, the agent's write is refused and says what was to take it; a person's is made, and said once", async (t) => {
  const { unit } = library(t);
  const file = join(unit, "notes.md");
  assert.throws(() => askedThrough({ by: "agent", entry: "PUT /some/route" }, () => putFile(file, "x")), (error) => refused("operator")(error) && /PUT \/some\/route/.test(error.message));
  assert.equal(existsSync(file), false);
  const said = t.mock.method(console, "warn", () => {});
  for (const text of ["x", "y"]) askedThrough({ by: "human", entry: "PUT /some/route" }, () => putFile(file, text));
  assert.equal(readFileSync(file, "utf-8"), "y");
  assert.equal(said.mock.callCount(), 1);
});

test("a file that says nothing is made with its unit where a person's settings are read, and never put over what is there", async (t) => {
  const { root, at } = library(t);
  rmSync(at("c/settings.yaml"));
  const text = (name) => readFileSync(at(name), "utf-8");
  for (const said of ["agent: {mode: strict}\n", "", "# a note\n"]) {
    writeFileSync(at("c/settings.yaml"), said);
    for (const blank of ["", "# nothing\n"]) {
      await assert.rejects(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => putFile(join(root, "c/settings.yaml"), blank))), refused("operator"));
      assert.equal(text("c/settings.yaml"), said);
    }
  }
  await askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => putFile(join(root, "c/series/new/settings.yaml"), "# nothing\n")));
  assert.equal(text("c/series/new/settings.yaml"), "# nothing\n");
  // By its own name: a text that is only a heading is not one, where a link has it read as settings.
  mkdirSync(at("c/series/kept"), { recursive: true });
  symlinkSync(at("c/README.md"), at("c/series/kept/settings.yaml"));
  for (const ask of [() => putFile(join(root, "c/README.md"), "# C\n"), () => placeAsked(join(root, "c/README.md"), { content: "# C\n" })]) {
    await assert.rejects(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, ask)), refused("operator"));
  }
  assert.equal(existsSync(at("c/README.md")), false);
});

test("no film is made of a channel where a journal is read through a link, by anyone", async (t) => {
  const { root, at } = library(t);
  for (const by of ["agent", "human"]) await assert.rejects(as(by, root, () => putFile(at("c/film.yaml"), "slug: c\n")), refused(by === "agent" ? "operator" : "ENGINE_RECORD"), by);
  assert.equal(existsSync(at("c/film.yaml")), false);
});

test("the helper makes no film of a folder that stands, empty or not, for the agent; a person's asking makes it", async (t) => {
  const { root, at } = library(t);
  for (const [name, holds] of [["empty", null], ["holds", "notes.md"]]) {
    mkdirSync(at(name));
    if (holds) writeFileSync(at(name, holds), "x");
    writeFileSync(at(`${name}.made`), "slug: x\n");
    const ways = {
      put: () => putFile(at(name, "film.yaml"), "slug: x\n"),
      several: () => putFiles([{ file: at(name, "film.yaml"), content: "slug: x\n" }]),
      asked: () => placeAsked(at(name, "film.yaml"), { content: "slug: x\n" }),
      copied: () => putCopy(at(`${name}.made`), at(name, "film.yaml")),
      made: () => putMade(at(`${name}.made`), at(name, "film.yaml")),
    };
    for (const [way, write] of Object.entries(ways)) await assert.rejects(as("agent", root, write), refused("operator"), `${name}, ${way}`);
    assert.deepEqual(readdirSync(at(name)), holds ? [holds] : []);
    await as("human", root, ways.put);
    assert.equal(existsSync(at(name, "film.yaml")), true);
  }
});

test("a write judged before a move was made beside it is not made by that look: the agent's is asked again", async (t) => {
  const { root, at } = library(t);
  const { moveFile } = await import("../src/file-history.mjs");
  mkdirSync(at("c/one"));
  const moved = () => moveFile({ root, levelDir: at("c"), unit: null, origin: "human", writer: "gateway" }, { from: "one", to: "two" });
  await assert.rejects(as("agent", root, async () => {
    assert.equal((await moved()).outcome, "moved");
    putFile(at("c/notes.md"), "x");
  }), (error) => error.code === "FILE_BUSY");
  assert.equal(existsSync(at("c/notes.md")), false);
  // What the same request moves does not stop it.
  await as("agent", root, () => { moveFolder(at("c/two"), at("c/three"), []); putFile(at("c/notes.md"), "x"); });
  assert.equal(existsSync(at("c/notes.md")), true);
});

test("the names of the library's channels are folded once for a look, however many files are asked for by it", async (t) => {
  /** How many names are folded while `n` files are asked for, by one look, in a library of `channels`. */
  const folded = async (channels, n) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "folded-once-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (let i = 0; i < channels; i += 1) mkdirSync(join(root, `c${i}/series`), { recursive: true });
    return as("agent", root, () => {
      const { normalize } = String.prototype;
      let count = 0;
      String.prototype.normalize = function counted(form) {
        if (form === "NFD") count += 1;
        return normalize.call(this, form);
      };
      try {
        for (let i = 0; i < n; i += 1) putFile(join(root, `c0/${i}.md`), "x");
      } finally {
        String.prototype.normalize = normalize;
      }
      return count;
    });
  };
  // What twenty more files cost is the same beside two channels as beside forty.
  const more = async (channels) => (await folded(channels, 24)) - (await folded(channels, 4));
  const few = await more(2);
  assert.ok(few > 0, "it counts the folding");
  assert.equal(await more(40), few);
});

test("the names of a look are its own: a channel renamed is known by its new name to the next look, and by the old one to none", async (t) => {
  const { root, at } = library(t);
  mkdirSync(at("d/series"), { recursive: true });
  const mark = (name) => as("agent", root, () => putFile(at(name, "film.yaml"), "title: T\n"));
  await assert.rejects(mark("d"), refused("operator"));
  renameSync(at("d"), at("later"));
  await assert.rejects(mark("later"), refused("operator"));
  // No channel is there any more: a folder's file, as any other.
  await mark("d");
});

test("a folder taken away is asked for with all it holds", async (t) => {
  const { root, unit, at } = library(t);
  mkdirSync(at("c/bag/reviews/references/one"), { recursive: true });
  writeFileSync(at("c/bag/reviews/references/one/proposal.json"), "{}");
  for (const by of ["agent", "human"]) {
    await assert.rejects(as(by, root, () => takeFolder(at("c/bag"))), refused("ENGINE_RECORD"), by);
    // The writer that keeps one takes away what it made, and no other's.
    await assert.rejects(as(by, root, () => takeFolder(at("c/bag"), { own: "sheet-review" })), refused("ENGINE_RECORD"), by);
  }
  assert.ok(existsSync(at("c/bag/reviews/references/one/proposal.json")));
  await as("agent", root, () => takeFolder(at("c/bag"), { own: "reference-snapshot" }));
  assert.equal(existsSync(at("c/bag")), false);
  assert.ok(existsSync(unit));
});

test("the record a writer keeps is its own at that record's name alone: what it writes beside it is asked for as anyone's", async (t) => {
  const { root, unit, at } = library(t);
  // Another episode's journal is kept where a new one's notes would be.
  rmSync(join(unit, "journal/events.jsonl"));
  symlinkSync(at("c/series/s/episodes/new/notes.md"), join(unit, "journal/events.jsonl"));
  const made = at("c/series/s/episodes/.new");
  mkdirSync(join(made, "journal"), { recursive: true });
  writeFileSync(join(made, "journal/events.jsonl"), "");
  writeFileSync(join(made, "notes.md"), "");
  const place = at("c/series/s/episodes/new");
  for (const by of ["agent", "human"]) {
    await assert.rejects(as(by, root, () => putMade(made, place, { own: "journal" })), refused("ENGINE_RECORD"), by);
    await assert.rejects(as(by, root, () => putFile(join(place, "notes.md"), "", { own: "journal" })), refused("ENGINE_RECORD"), by);
    await assert.rejects(as(by, root, () => putCopy(join(made, "notes.md"), join(place, "notes.md"), { own: "journal" })), refused("ENGINE_RECORD"), by);
  }
  rmSync(join(made, "notes.md"));
  await as("agent", root, () => putMade(made, place, { own: "journal" }));
  assert.ok(existsSync(join(place, "journal/events.jsonl")));
});

test("a folder is not moved into itself, and nothing is made for it", async (t) => {
  const { root, at } = library(t);
  mkdirSync(at("c/one/in"), { recursive: true });
  symlinkSync("one", at("c/way"));
  for (const to of ["c/one/x", "c/one/new/x", "c/way/x"]) for (const by of ["agent", "human"]) {
    await assert.rejects(as(by, root, () => moveFolder(at("c/one"), at(to), [])), { code: "INSIDE_ITSELF", message: /cannot be moved into itself/ }, `${by} ${to}`);
    assert.deepEqual(readdirSync(at("c/one")), ["in"]);
  }
});
