// A second look at a library asks the disk what is no longer as the first saw
// it (guarded-names.mjs): each kind of change here is made by another process,
// after the looks have come to trust what they know, and is followed at once by
// a write of the agent's and by one of a person's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedThrough, atTheDoors } from "../src/doors.mjs";
import { putFile } from "../src/guarded-write.mjs";
import { guardedAt, guardedNames } from "../src/guarded-names.mjs";
import { answering } from "../src/look-thread.mjs";
import { threads } from "../src/look-threads.mjs";

const E = "c/series/s/episodes/e";

/** A library beside a folder that is not in it, and hands of another process on both. */
function box(t) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "looks-again-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "library");
  const put = (at, text = "") => {
    mkdirSync(dirname(join(top, at)), { recursive: true });
    writeFileSync(join(top, at), text);
  };
  const link = (at, to) => {
    mkdirSync(dirname(join(top, at)), { recursive: true });
    symlinkSync(join(top, to), join(top, at));
  };
  put(`library/${E}/notes.md`, "as it was");
  put("library/c/kept/lines.jsonl", "as it was");
  put("library/c/kept/other.jsonl", "as it was");
  const elsewhere = (script) => execFileSync(process.execPath, ["--input-type=module", "-e", `import fs from "node:fs"; process.chdir(${JSON.stringify(top)}); ${script}`]);
  return { top, root, put, link, elsewhere };
}

/** The thread a look asks by, in this one: with the clock and the disk that a test gives it. */
threads.begin = () => {
  const answer = answering();
  return { ask: (question, done) => setImmediate(() => done(null, answer(question))), beats: () => 0, leave: () => undefined, end: () => undefined };
};

/** Looks until the next trusts what has not changed: the clock goes on, and nobody waits for it. */
async function settled(t, root) {
  const now = performance.now.bind(performance);
  let ahead = 0;
  t.mock.method(performance, "now", () => now() + ahead);
  await guardedNames(root);
  ahead += 60_000;
  await guardedNames(root);
  ahead += 60_000;
  const read = t.mock.method(fs, "readdirSync");
  const look = await guardedNames(root);
  // But the references of a series, which are read each time.
  const listed = read.mock.calls.filter(({ arguments: [at] }) => !String(at).includes("templates"));
  if (process.platform !== "win32") assert.equal(listed.length, 0, "nothing is listed again where nothing changed");
  read.mock.restore();
  return look;
}

const write = (root, by, at, content = by) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, () => putFile(join(root, at), content)));

/** Both are refused at `at`, by `code` each, and the file is as it was; then `free` is written by both. */
async function refusedToBoth(root, at, code = { agent: "ENGINE_RECORD", human: "ENGINE_RECORD" }) {
  const before = readFileSync(join(root, at), "utf8");
  for (const by of ["agent", "human"]) {
    if (code[by]) await assert.rejects(write(root, by, at), (error) => error.code === code[by], by);
    else await write(root, by, at, before);
  }
  assert.equal(readFileSync(join(root, at), "utf8"), before);
}

const KEPT = "c/kept/lines.jsonl";
const JOURNAL = `library/${E}/journal/events.jsonl`;

const CHANGES = {
  "a unit made": {
    change: `fs.mkdirSync("library/c/series/s/episodes/new/journal", { recursive: true }); fs.symlinkSync(process.cwd() + "/library/${KEPT}", "library/c/series/s/episodes/new/journal/events.jsonl");`,
  },
  "a link made in a unit": {
    before: ({ put }) => put(`library/${E}/journal/notes.md`),
    change: `fs.symlinkSync(process.cwd() + "/library/${KEPT}", "${JOURNAL}");`,
  },
  "a link retargeted": {
    before: ({ link }) => link(JOURNAL, "library/c/kept/other.jsonl"),
    change: `fs.rmSync("${JOURNAL}"); fs.symlinkSync(process.cwd() + "/library/${KEPT}", "${JOURNAL}");`,
    free: "c/kept/other.jsonl",
  },
  "a link retargeted by a rename over it": {
    before: ({ link }) => link(JOURNAL, "library/c/kept/other.jsonl"),
    change: `fs.symlinkSync(process.cwd() + "/library/${KEPT}", "library/${E}/journal/x"); fs.renameSync("library/${E}/journal/x", "${JOURNAL}");`,
    free: "c/kept/other.jsonl",
  },
  "a link retargeted outside the library, on the way": {
    before: ({ link, put }) => { put("outside/notes.md"); link("outside/way", "library/c/kept/other.jsonl"); link(JOURNAL, "outside/way"); },
    change: `fs.rmSync("outside/way"); fs.symlinkSync(process.cwd() + "/library/${KEPT}", "outside/way");`,
    free: "c/kept/other.jsonl",
  },
  "a folder outside the library, on the way, made a link": {
    before: ({ link, put }) => { put("outside/way/lines.jsonl"); link(JOURNAL, "outside/way/lines.jsonl"); },
    change: `fs.renameSync("outside/way", "outside/old"); fs.symlinkSync(process.cwd() + "/library/c/kept", "outside/way");`,
  },
  "a file of a unit replaced by a link": {
    before: ({ put }) => put(JOURNAL, "{}\n"),
    change: `fs.renameSync("${JOURNAL}", "library/${E}/journal/old"); fs.symlinkSync(process.cwd() + "/library/${KEPT}", "${JOURNAL}");`,
  },
  "a unit replaced by another of its name": {
    before: ({ put, link }) => { put(`library/${E}/journal/events.jsonl`); link("outside/unit/journal/events.jsonl", `library/${KEPT}`); },
    change: `fs.renameSync("library/${E}", "outside/old"); fs.renameSync("outside/unit", "library/${E}");`,
  },
  "a folder in a unit replaced by another of its name": {
    before: ({ put, link }) => { put(`library/${E}/journal/events.jsonl`); link("outside/journal/events.jsonl", `library/${KEPT}`); },
    change: `fs.renameSync("library/${E}/journal", "outside/old"); fs.renameSync("outside/journal", "library/${E}/journal");`,
  },
  "a series' settings kept elsewhere": {
    change: `fs.symlinkSync(process.cwd() + "/library/${KEPT}", "library/c/series/s/settings.yaml");`,
    code: { agent: "operator", human: null },
  },
  "a folder made a film, whose settings are kept elsewhere": {
    before: ({ link, put }) => { put("library/f/scenes/a/shots/b/artifacts/notes.md"); link("library/f/scenes/a/shots/b/artifacts/cut-record.json", `library/${KEPT}`); },
    change: `fs.writeFileSync("library/f/film.yaml", "");`,
    code: { agent: "operator", human: null },
  },
};

for (const [what, { before, change, code, free }] of Object.entries(CHANGES)) {
  test(`${what}, by another process, is known at the next write of anyone`, async (t) => {
    const one = box(t);
    before?.(one);
    const look = await settled(t, one.root);
    assert.deepEqual(guardedAt(look, join(one.root, KEPT)), []);
    one.elsewhere(change);
    await refusedToBoth(one.root, KEPT, code);
    if (free) for (const by of ["agent", "human"]) await write(one.root, by, free);
  });
}

for (const [how, change] of Object.entries({
  "edited in place": `fs.writeFileSync(FILE, NEW);`,
  "edited in place, its times put back": `const { atime, mtime } = fs.statSync(FILE); fs.writeFileSync(FILE, NEW); fs.utimesSync(FILE, atime, mtime);`,
  "replaced by a rename over it": `fs.writeFileSync("x", NEW); fs.renameSync("x", FILE);`,
})) {
  test(`a reference ${how} by another process names another render at the next write of anyone`, async (t) => {
    const one = box(t);
    const file = "library/c/series/s/templates/look/references/r.json";
    const names = (render) => JSON.stringify({ episodeRef: { episode: "e" }, render: { path: `output/${render}.mp4` } });
    one.put(file, names("one"));
    one.put("outside/output/one.mp4", "one");
    one.put("outside/output/two.mp4", "two");
    one.link(`library/${E}/output`, "outside/output");
    const look = await settled(t, one.root);
    assert.deepEqual(["one", "two"].map((render) => guardedAt(look, join(one.top, `outside/output/${render}.mp4`)).length), [1, 0]);
    one.elsewhere(`const FILE = ${JSON.stringify(file)}, NEW = ${JSON.stringify(names("two"))}; ${change}`);
    await refusedToBoth(one.root, "../outside/output/two.mp4");
    for (const by of ["agent", "human"]) await write(one.root, by, "../outside/output/one.mp4");
  });
}

test("a change that leaves a folder the time it had is found: a folder is trusted once it was read after its time was old", async (t) => {
  const one = box(t);
  one.put(`library/${E}/journal/notes.md`);
  const folder = join(one.root, E, "journal");
  // A disk whose clock stands still: every change of the folder has the same time.
  const { lstatSync } = fs;
  const still = lstatSync(folder, { bigint: true });
  t.mock.method(fs, "lstatSync", (at, ...rest) => (at === folder ? still : lstatSync(at, ...rest)));
  await guardedNames(one.root);
  symlinkSync(join(one.root, KEPT), join(folder, "events.jsonl"));
  assert.equal(guardedAt(await guardedNames(one.root), join(one.root, KEPT)).length, 1);
});

test("a look that began before a write was asked for is not that write's", async (t) => {
  const one = box(t);
  one.put(`library/${E}/journal/notes.md`);
  await settled(t, one.root);
  const folder = join(one.root, E, "journal");
  const { lstatSync } = fs;
  let late;
  // The change comes just after the look under way has asked for the folder it is in.
  t.mock.method(fs, "lstatSync", (at, ...rest) => {
    const is = lstatSync(at, ...rest);
    if (at === folder && !late) {
      symlinkSync(join(one.root, KEPT), join(folder, "events.jsonl"));
      late = [guardedNames(one.root), guardedNames(one.root)];
    }
    return is;
  });
  assert.equal(guardedAt(await guardedNames(one.root), join(one.root, KEPT)).length, 0);
  for (const look of await Promise.all(late)) assert.equal(guardedAt(look, join(one.root, KEPT)).length, 1);
});

test("what is written meanwhile in a tool's call is asked for by a look of its own", async (t) => {
  const one = box(t);
  await settled(t, one.root);
  await askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(one.root, async () => {
    one.elsewhere(CHANGES["a unit made"].change);
    await assert.rejects(atTheDoors(one.root, () => putFile(join(one.root, KEPT), "x")), (error) => error.code === "ENGINE_RECORD");
  }));
});

test("a look taken between the one that judges a move and the move itself is not kept for what is written after it", async (t) => {
  const one = box(t);
  // A folder a person made, whose journal is kept elsewhere: no unit yet.
  one.link("library/c/bag/journal/events.jsonl", `library/${KEPT}`);
  one.put("library/c/bag/notes.md");
  const before = await settled(t, one.root);
  await guardedNames(one.root, { taken: join(one.root, "c/bag"), put: join(one.root, "c/series/s/episodes/new") }, before);
  assert.deepEqual(guardedAt(await guardedNames(one.root), join(one.root, KEPT)), []);
  renameSync(join(one.root, "c/bag"), join(one.root, "c/series/s/episodes/new"));
  await refusedToBoth(one.root, KEPT);
});

test("what is asked of a look after it was taken does not make the next one take a change for known", async (t) => {
  const one = box(t);
  one.link(JOURNAL, "library/c/kept/other.jsonl");
  const look = await settled(t, one.root);
  one.elsewhere(CHANGES["a link retargeted"].change);
  // As a move does, that looks for what a name was read from (changedNames).
  await look.levels.get(join(one.root, E)).disk.resolve(join(one.root, E), ["journal", "events.jsonl"]);
  assert.equal(guardedAt(await guardedNames(one.root), join(one.root, KEPT)).length, 1);
});
