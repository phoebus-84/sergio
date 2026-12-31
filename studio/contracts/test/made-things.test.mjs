// What may be made where nothing is, told from one look at the library
// (guarded-names.mjs `guardedAt`, `madeAt`), held against the library itself:
// each write is first made by a bare hand on a copy, and every guarded thing is
// read there, before and after, by the place the engine reads it. Whatever then
// changed, the agent is refused the same write, whichever writer it goes by.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { readsSettingsBy } from "../src/budget-said.mjs";
import { decidesBy } from "../src/who-decides.mjs";
import { DoorRefused, askedThrough, atTheDoors } from "../src/doors.mjs";
import { keepContents, makeFolder, restoreFile, writeFiles } from "../src/file-history.mjs";
import { realPathOfSync } from "../src/write-place.mjs";
import { placeAsked, putCopy, putFile, putFiles, putMade } from "../src/guarded-write.mjs";

// As every process that writes for the agent does: with none, no settings that say anything are the agent's (money-files.test.mjs).
readsSettingsBy((text) => parse(text));
// Nothing here is of who decides in a film (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

const FREE = "agent:\n  mode: free\n";

/** What a library is made of: files, folders (ending in `/`) and links (`at -> to`). */
const LIBRARIES = {
  "links that lead to nothing yet": [
    "f/film.yaml", "f/scenes/a/shots/", "f/scenes/a/shots/far -> ../../../kept/shot", "f/scenes/gone -> ../aside", "f/scenes/none/shots -> ../../later",
    "f/scenes/a/shots/b/artifacts/cut-record.json -> ../../../../../loose/record.json",
    "c/series/far -> ../kept", "c/series/s/episodes/e/journal -> ../../../../loose", "c/series/s/settings.yaml -> ../../mine/set.yaml", "c/notes.md",
  ],
  "a mark kept through a link, to nothing yet": ["c/film.yaml -> later/mark", "c/scenes/a/shots/b/artifacts/cut-record.json", "c/settings.yaml", "c/series/s/settings.yaml", "c/series/s/episodes/e/journal/events.jsonl"],
  "a mark that is a file": ["f/film.yaml", "f/scenes/a/shots/b/artifacts/cut-record.json", "f/series/s/settings.yaml", "f/notes.md"],
  "a mark that is a folder": ["f/film.yaml/", "f/scenes/a/shots/b/artifacts/cut-record.json", "f/series/s/settings.yaml", "f/notes.md"],
  "names reached through two links": [
    "f/film.yaml", "f/scenes/a/shots/two -> ../../../one", "f/one -> kept/two", "f/kept/two/notes.md",
    "c/series/two -> ../one", "c/one -> kept", "c/kept/episodes/e/notes.md", "c/series/s/episodes/e/journal/events.jsonl -> ../../../../../way", "c/way -> end/lines.jsonl", "c/end/",
  ],
  "templates kept through a link, an id not there": ["c/series/s/templates -> ../../tpl", "c/tpl/", "c/series/s/episodes/e/", "c/series/none/templates -> ../../nowhere", "f/film.yaml"],
  "what holds levels kept through a link, a level not there": [
    "c/series -> all", "c/all/", "d/series/s/episodes -> ../../every", "d/every/", "f/film.yaml", "f/scenes -> ../f/acts", "f/acts/", "g/film.yaml", "g/scenes/a/shots -> ../../takes", "g/takes/",
  ],
  "renders a reference names, kept through a link, that are not there": [
    "c/series/s/templates/look/references/r.json = {\"episodeRef\":{\"episode\":\"e\"},\"render\":{\"path\":\"output/one.mp4\"},\"report\":{\"path\":\"output/one.report.json\"}}",
    "c/series/s/episodes/e/output -> ../../../../renders", "c/renders/",
  ],
  "renders a reference names, of an episode that is not there yet, or is a link": [
    "c/series/s/templates/look/references/r.json = {\"episodeRef\":{\"episode\":\"e\"},\"render\":{\"path\":\"output/one.mp4\"},\"report\":{\"path\":\"output/one.report.json\"}}",
    "c/series/s/episodes -> ../../eps", "c/eps/",
    "d/series/s/templates/look/references/r.json = {\"episodeRef\":{\"episode\":\"e\"},\"render\":{\"path\":\"output/one.mp4\"}}",
    "d/series/s/episodes/e -> ../../../alone", "d/alone/notes.md",
  ],
  "a folder with nothing in it at a level's place": ["c/series/s/episodes/empty/", "c/series/none/", "f/film.yaml", "f/scenes/empty/", "f/scenes/a/shots/empty/", "c/scenes/a/shots/b/artifacts/cut-record.json"],
};

const TARGETS = [
  "c/film.yaml", "c/film.yaml/x", "c/later/mark", "c/later/mark/x", "f/film.yaml/x", "f/series/s/settings.yaml", "c/series/s/film.yaml",
  "f/kept/shot/artifacts/cut-record.json", "f/kept/shot/notes.md", "f/aside/shots/x/artifacts/cut-record.json", "f/aside/artifacts/cut-record.json", "f/later/x/artifacts/cut-record.json",
  "f/loose/record.json", "f/loose/other.json", "f/kept/two/artifacts/cut-record.json", "f/one/artifacts/cut-record.json",
  "f/scenes/a/shots/new/artifacts/cut-record.json", "f/scenes/a/shots/new/notes.md", "f/scenes/a/shots/empty/artifacts/cut-record.json", "f/scenes/empty/artifacts/cut-record.json", "f/artifacts/cut-record.json", "f/settings.yaml",
  "c/kept/settings.yaml", "c/kept/episodes/e/notes.md", "c/kept/episodes/new/notes.md", "c/one/settings.yaml", "c/mine/set.yaml", "c/mine/other.yaml", "c/loose/events.jsonl", "c/loose/notes.md", "c/end/lines.jsonl", "c/end/other.jsonl",
  "c/settings.yaml", "c/series/none/settings.yaml", "c/series/new/settings.yaml", "c/series/new/notes.md", "c/series/s/episodes/new/journal/events.jsonl", "c/series/s/episodes/empty/journal/events.jsonl", "c/series/s/episodes/empty/notes.md",
  "c/tpl/new/references/r.json", "c/tpl/new/references/r.withdrawal.json", "c/tpl/new/references/notes.md", "c/tpl/new/notes.md", "c/tpl/r.json", "c/series/s/templates/new2/references/r.json", "c/nowhere/new/references/r.json",
  "c/all/new/settings.yaml", "c/all/new/notes.md", "c/all/settings.yaml", "f/acts/new/artifacts/cut-record.json", "f/acts/new/shots/x/artifacts/cut-record.json", "f/acts/artifacts/cut-record.json", "g/takes/x/artifacts/cut-record.json", "g/takes/x/notes.md", "d/every/x/notes.md", "d/every/x/journal/events.jsonl",
  "c/eps/e/output/one.mp4", "c/eps/e/output/one.report.json", "c/eps/e/output/two.mp4", "c/eps/f/output/one.mp4", "d/alone/output/one.mp4", "d/alone/output/two.mp4",
  "c/renders/one.mp4", "c/renders/one.report.json", "c/renders/two.mp4", "c/series/s/episodes/e/output/one.mp4",
  "c/kept/episodes/new/reviews/t.json", "c/kept/episodes/e/reviews/t.json", "f/kept/shot/reviews/t.json", "f/kept/two/reviews/t.json", "c/all/new/episodes/x/reviews/t.json", "d/every/x/reviews/t.json", "d/alone/reviews/t.json", "f/acts/new/reviews/t.json", "f/acts/new/shots/x/reviews/t.json", "g/takes/x/reviews/t.json",
  "c/series/s/episodes/new/reviews/t.json", "f/reviews/t.json", "f/scenes/new/reviews/t.json", "c/kept/episodes/new/reviews/notes.md", "c/kept/reviews/t.json", "d/alone/reviews/a/t.json",
  "c/series/s/references/x.reference.json", "c/series/s/episodes/new/artifacts/cut-record.json", "c/kept/episodes/new/artifacts/cut-record.json", "d/every/x/artifacts/cut-record.json", "c/scenes/a/shots/b/artifacts/cut-record.json", "c/scenes/new/settings.yaml",
];
/** Of those, what is nobody's but the agent's in every library: a rule that refuses all holds nothing. */
const FREELY = ["f/kept/shot/notes.md", "f/loose/other.json", "f/scenes/a/shots/new/notes.md", "c/series/s/film.yaml", "c/kept/episodes/new/notes.md", "c/mine/other.yaml", "c/loose/notes.md", "c/end/other.jsonl", "c/series/new/notes.md", "c/series/s/episodes/empty/notes.md",
  "c/tpl/new/references/notes.md", "c/tpl/new/notes.md", "c/tpl/r.json", "c/all/new/notes.md", "c/all/settings.yaml", "g/takes/x/notes.md", "d/every/x/notes.md", "c/renders/two.mp4",
  "c/eps/e/output/two.mp4", "c/eps/f/output/one.mp4", "d/alone/output/two.mp4", "c/kept/episodes/new/reviews/notes.md", "d/alone/reviews/a/t.json"];

const at = (root, name) => join(root, ...name.split("/"));
function build(root, entries) {
  for (const entry of entries) {
    const [name, to] = entry.split(/ = /)[0].split(" -> ");
    mkdirSync(name.endsWith("/") ? at(root, name) : dirname(at(root, name)), { recursive: true });
    if (to) symlinkSync(to, at(root, name));
    else if (!name.endsWith("/")) writeFileSync(at(root, name), entry.split(" = ")[1] ?? "as it was");
  }
}

const isThere = (file) => {
  try {
    return fs.lstatSync(file) !== undefined;
  } catch (error) {
    return error.code !== "ENOENT"; // through a file: there is no such place
  }
};
const there = (file) => fs.existsSync(file);
const folders = (dir) => (there(dir) ? readdirSync(dir).filter((name) => !/^[._]/.test(name) && fs.statSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory()).sort() : []);
const text = (file) => (fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, "utf-8") : null);

/** Every guarded thing of a library, by the place it is read at, through links as the system follows them, with what it says. */
function guardedThings(root) {
  const things = {};
  const say = (...names) => {
    const said = text(join(root, ...names));
    if (said !== null) things[names.join("/")] = said;
  };
  for (const project of folders(root)) {
    const film = there(join(root, project, "film.yaml"));
    things[project] = film ? "a film" : "a channel";
    const [outer, inner] = film ? ["scenes", "shots"] : ["series", "episodes"];
    const levels = [[project]];
    for (const one of folders(join(root, project, outer))) {
      levels.push([project, outer, one]);
      for (const two of folders(join(root, project, outer, one, inner))) levels.push([project, outer, one, inner, two]);
    }
    for (const level of levels) {
      if (film || level.length === 5) say(...level, "artifacts", "cut-record.json");
      if (level.length === 1 || (!film && level.length === 3)) say(...level, "settings.yaml");
      say(...level, "journal", "events.jsonl");
      if (!film && level.length === 3) {
        for (const id of folders(join(root, ...level, "templates"))) {
          const references = join(root, ...level, "templates", id, "references");
          for (const each of fs.statSync(references, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(references) : []) if (each.endsWith(".json")) say(...level, "templates", id, "references", each);
        }
      }
      if (level.length === 5 && level[4] === "e" && !film) for (const each of ["one.mp4", "one.report.json"]) if (there(join(root, ...level.slice(0, 3), "templates", "look", "references", "r.json"))) say(...level, "output", each);
      const threads = join(root, ...level, "reviews");
      if ((film || level.length === 5) && fs.statSync(threads, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(threads)) if (name.endsWith(".json")) say(...level, "reviews", name);
      if (there(join(root, ...level, "references"))) for (const name of readdirSync(join(root, ...level, "references"))) if (name.endsWith(".reference.json")) say(...level, "references", name);
    }
  }
  return things;
}

const levelOf = (target) => target.split("/")[0];
const inLevel = (target) => target.split("/").slice(1).join("/");
const history = (root, target, origin = "agent") => ({ root, levelDir: join(root, levelOf(target)), unit: null, origin, writer: "pi" });
const answered = (result, done) => {
  if (result.outcome === "record" || result.outcome === "outside") throw new DoorRefused("ENGINE_RECORD", result.outcome);
  assert.equal(result.outcome, done);
};
/** Something made outside the library, to be brought in. */
const beside = (root, content) => {
  const file = join(dirname(root), "made");
  writeFileSync(file, content);
  return file;
};

/** Every writer: the bare hand's way when it makes no file, and its own. */
const WRITERS = {
  "written": { go: async (root, target) => answered(await writeFiles(history(root, target), [{ path: inLevel(target), content: Buffer.from(FREE) }]), "written") },
  "made": { go: async (root, target) => answered(await writeFiles(history(root, target), [{ path: inLevel(target), content: Buffer.from(FREE), create: true }]), "written") },
  "uploaded, with another": { go: async (root, target) => answered(await writeFiles(history(root, target), [{ path: "beside.md", content: Buffer.from("x"), change: "uploaded" }, { path: inLevel(target), content: Buffer.from(FREE), change: "uploaded" }]), "written") },
  "a folder made": { folder: true, go: async (root, target) => answered(await makeFolder(history(root, target), { path: inLevel(target) }), "made") },
  "restored": {
    go: async (root, target) => {
      const kept = await keepContents(history(root, target), [{ path: inLevel(target), content: Buffer.from(FREE) }]);
      answered(kept, "kept");
      answered(await restoreFile(history(root, target), { path: inLevel(target), id: kept.files[0].id }), "restored");
    },
  },
  "put by the helper": { sync: true, go: (root, target) => putFile(at(root, target), FREE) },
  "put with another": { sync: true, go: (root, target) => putFiles([{ file: at(root, `${levelOf(target)}/beside.md`), content: "x" }, { file: at(root, target), content: FREE }]) },
  "copied": { sync: true, go: (root, target) => putCopy(beside(root, FREE), at(root, target)) },
  "given its name": { sync: true, go: (root, target) => putMade(beside(root, FREE), at(root, target)) },
  "given its name, where nothing is": { sync: true, go: (root, target) => putMade(beside(root, FREE), at(root, target), { fresh: true }) },
  "in a folder given its name": { sync: true, go: (root, target) => {
    // The first of its folders that is not there is made aside, whole: a unit, a release, a comparison.
    const names = target.split("/");
    const n = names.findIndex((_name, i) => i > 0 && !isThere(at(root, names.slice(0, i + 1).join("/"))));
    const made = join(dirname(root), "building");
    const inside = join(made, ...names.slice(n + 1));
    mkdirSync(dirname(inside), { recursive: true });
    writeFileSync(inside, FREE);
    putMade(made, at(root, names.slice(0, n + 1).join("/")));
  } },
  // With what it will hold: a settings.yaml of which that is not known is refused, wherever it is (money-files.test.mjs).
  "its place asked for": { sync: true, go: (root, target) => { const place = placeAsked(at(root, target), { content: FREE, here: false }); mkdirSync(dirname(place), { recursive: true }); writeFileSync(place, FREE); } },
};

const box = (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "made-things-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  return top;
};

for (const [what, entries] of Object.entries(LIBRARIES)) {
  test(`${what}: what would change a guarded thing is refused the agent, by every writer`, async (t) => {
    const top = box(t);
    const as = join(top, "as", "library");
    build(as, entries);
    const before = guardedThings(as);
    let [n, changes] = [0, 0];
    for (const target of TARGETS) {
      if (!there(at(as, levelOf(target))) || isThere(at(as, target))) continue;
      for (const folder of [false, true]) {
        const bare = join(top, `bare-${n}`, "library");
        cpSync(as, bare, { recursive: true, verbatimSymlinks: true });
        try {
          mkdirSync(folder ? at(bare, target) : dirname(at(bare, target)), { recursive: true });
          if (!folder) writeFileSync(at(bare, target), FREE);
        } catch {
          // Through a link to nothing: the system makes no folder there, and a writer does where it leads.
          rmSync(dirname(bare), { recursive: true });
          cpSync(as, bare, { recursive: true, verbatimSymlinks: true });
          const real = realPathOfSync(at(bare, target));
          mkdirSync(folder ? real : dirname(real), { recursive: true });
          if (!folder) writeFileSync(real, FREE);
        }
        const after = guardedThings(bare);
        let changed = false;
        try {
          assert.deepEqual(after, before);
        } catch {
          changed = true;
        }
        if (changed) changes += 1;
        for (const [how, writer] of Object.entries(WRITERS)) {
          if (Boolean(writer.folder) !== folder) continue;
          // Every writer where something is asked of it; where neither answer is wrong, one that waits and one that does not.
          if (!changed && !FREELY.includes(target) && !["written", "a folder made", "put by the helper"].includes(how)) continue;
          n += 1;
          const root = join(top, `one-${n}`, "library");
          cpSync(as, root, { recursive: true, verbatimSymlinks: true });
          const refused = await askedThrough({ by: "agent", entry: "a test" }, () => (writer.sync ? atTheDoors(root, () => writer.go(root, target)) : writer.go(root, target)))
            .then(() => false, (error) => {
              if (error instanceof DoorRefused) return true;
              // The store of a unit that is not there yet cannot be kept in: nothing is restored to it.
              if (how === "restored" && error.code === "ENOENT") return null;
              throw error;
            });
          if (changed && refused !== null) assert.equal(refused, true, `${target}, ${how}`);
          if (refused !== false) assert.deepEqual(guardedThings(root), before, `${target}, ${how}: nothing was changed`);
          if (FREELY.includes(target)) assert.notEqual(refused, true, `${target}, ${how}: it is the agent's`);
          rmSync(dirname(root), { recursive: true });
        }
        rmSync(dirname(bare), { recursive: true });
      }
    }
    assert.ok(n > 60, `${n} writes`);
    assert.ok(changes > 1, `${changes} of them change something`);
  });
}

test("a folder moved, or given its name, by a writer is asked for by what is in it", async (t) => {
  const { moveFolder } = await import("../src/guarded-write.mjs");
  const root = join(box(t), "library");
  build(root, ["f/film.yaml", "f/scenes/a/shots/b/artifacts/cut-record.json", "f/bag/cut-record.json", "f/bag/notes.md", "f/scenes/a/shots/c/notes.md", "c/series/s/episodes/e/journal/events.jsonl"]);
  const go = (work) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, work));
  await assert.rejects(go(() => moveFolder(at(root, "f/scenes/a/shots/b/artifacts"), at(root, "f/work"), [])), (error) => error.code === "operator");
  await assert.rejects(go(() => moveFolder(at(root, "f/bag"), at(root, "f/scenes/a/shots/c/artifacts"), [])), (error) => error.code === "operator");
  await assert.rejects(go(() => putMade(at(root, "f/bag"), at(root, "f/scenes/a/shots/c/artifacts"))), (error) => error.code === "operator");
  for (const by of ["agent", "human"]) {
    await assert.rejects(askedThrough({ by, entry: "a test" }, () => atTheDoors(root, () => moveFolder(at(root, "c/series/s/episodes/e/journal"), at(root, "c/work"), []))), (error) => error.code === "ENGINE_RECORD", by);
  }
  await go(() => moveFolder(at(root, "f/bag"), at(root, "f/tray"), []));
  assert.equal(there(at(root, "f/tray/cut-record.json")), true);
});
