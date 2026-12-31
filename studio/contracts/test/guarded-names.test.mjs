// The names a library's guarded files are read by (guarded-names.mjs): where
// each leads through links, and what a move or a delete would make of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changedNames, guardedAt, guardedNames, isUntouchedBy } from "../src/guarded-names.mjs";
import { namedByReference, recordTouched } from "../src/file-place.mjs";

const library = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guarded-names-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (at, text = "") => {
    mkdirSync(dirname(join(root, at)), { recursive: true });
    writeFileSync(join(root, at), text);
  };
  const link = (at, to) => {
    mkdirSync(dirname(join(root, at)), { recursive: true });
    symlinkSync(to, join(root, at));
  };
  return { root, put, link };
};
const op = (root, taken, put = null) => ({ taken: join(root, taken), put: put && join(root, put) });
const records = (found) => found.map(({ record }) => record).sort();

test("a name is where every link on the way leads, one after another, in or out of its unit", async (t) => {
  const { root, put, link } = library(t);
  put("c/series/s/episodes/e/notes.md");
  put("c/end/lines.jsonl", "{}\n");
  link("c/series/s/episodes/e/journal/events.jsonl", join(root, "c/middle"));
  link("c/middle", "end/lines.jsonl");
  const names = await guardedNames(root);
  assert.deepEqual(records(guardedAt(names, join(root, "c/end/lines.jsonl"))), ["journal"]);
  assert.deepEqual(guardedAt(names, join(root, "c/end/other.jsonl")), []);
  for (const taken of ["c/middle", "c/end", "c/end/lines.jsonl"]) {
    assert.deepEqual(records((await changedNames(names, await guardedNames(root, op(root, taken)))).map(({ before }) => before)), ["journal"], taken);
  }
  assert.deepEqual(await changedNames(names, await guardedNames(root, op(root, "c/series/s/episodes/e"))), []);
});

test("links that lead round in a circle lead nowhere", async (t) => {
  const { root, put, link } = library(t);
  put("c/series/s/episodes/e/notes.md");
  link("c/series/s/episodes/e/journal", "../e/journal");
  link("c/series/round", "round");
  const names = await guardedNames(root);
  assert.equal([...names.names.values()].filter(({ origin }) => origin !== null).length, 0);
});

test("a render a reference names is known where a disk folds case by any of its names, and through a link of the episode's output", async (t) => {
  const { root, put, link } = library(t);
  put("c/series/s/episodes/e/episode.yaml");
  put("c/renders/one.mp4");
  link("c/series/s/episodes/e/output", join(root, "c/renders"));
  put("c/series/s/templates/look/references/r.json", JSON.stringify({ episodeRef: { episode: "e" }, render: { path: "output/one.mp4" } }));
  const render = join(root, "c/series/s/episodes/e/output");
  assert.equal(await namedByReference(join(render, "one.mp4"), false), true);
  assert.equal(await namedByReference(join(render, "ONE.mp4."), true), true);
  assert.equal(await namedByReference(join(render, "ONE.mp4"), false), false);
  assert.deepEqual(records(guardedAt(await guardedNames(root), join(root, "c/renders/one.mp4"))), ["reference-source"]);
});

test("the record of an episode's cut is known by any link that leads to it, there or not yet, and its episode moves only as an episode (ADR-0116)", async (t) => {
  const { root, put, link } = library(t);
  put("c/series/s/episodes/e/artifacts/cut-record.json", "{}");
  put("c/kept/cut-record.json", "{}");
  link("c/series/s/episodes/f/artifacts", join(root, "c/kept"));
  link("c/series/s/episodes/g/artifacts/cut-record.json", join(root, "c/later.json"));
  put("c/all/new/notes.md");
  link("c/series/t/episodes", join(root, "c/all"));
  put("c/series/t/series.md");
  const names = await guardedNames(root);
  for (const at of ["c/kept/cut-record.json", "c/later.json", "c/all/new/artifacts/cut-record.json", "c/all/none-yet/artifacts/cut-record.json"]) {
    assert.deepEqual([...new Set(records(guardedAt(names, join(root, at))))], ["cut-record"], at);
  }
  assert.deepEqual(guardedAt(names, join(root, "c/kept/notes.md")), []);
  const changed = async (...move) => changedNames(names, await guardedNames(root, op(root, ...move)), { strict: true });
  assert.deepEqual(await changed("c/series/s/episodes/e", "c/series/s/episodes/h"), []);
  assert.deepEqual((await changed("c/series/s/episodes/e", "c/aside")).map(({ left }) => left), [join(root, "c/series/s/episodes/e")]);
  assert.deepEqual((await changed("c/kept", "c/elsewhere")).map(({ before }) => before.record), ["cut-record"]);
});

test("the disk is asked in proportion to the units, not to their square", async (t) => {
  const asked = async (shots) => {
    const { root, put, link } = library(t);
    put("film/film.yaml");
    for (let n = 0; n < shots; n += 1) {
      put(`film/scenes/a/shots/s${n}/kept/cut-record.json`, "{}");
      link(`film/scenes/a/shots/s${n}/artifacts`, "kept");
    }
    const before = await guardedNames(root);
    const after = await guardedNames(root, op(root, "film/scenes/a", "film/scenes/b"));
    assert.deepEqual(await changedNames(before, after), []);
    for (let n = 0; n < shots; n += 1) assert.equal(guardedAt(before, join(root, `film/scenes/a/shots/s${n}/kept/cut-record.json`)).length, 1);
    return before.asked() + after.asked();
  };
  const [hundred, four] = [await asked(100), await asked(400)];
  assert.ok(hundred >= 100, `${hundred}`);
  assert.ok(four <= hundred * 4.2, `${hundred} for 100 shots, ${four} for 400`);
});

const e = "c/series/s/episodes/e";
/** What a move or a delete changes; the same when the second look is spared what the first has seen. */
const changed = async (root, taken, put) => {
  const before = await guardedNames(root);
  const found = [];
  for (const seen of [null, before]) found.push(records((await changedNames(before, await guardedNames(root, op(root, taken, put), seen))).map((one) => one.before ?? one.after)));
  assert.deepEqual(found[0], found[1]);
  return found[0];
};

test("a level renamed by which its own link would lead elsewhere, or nowhere, is a change", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/kept/lines.jsonl`);
  // By the unit's own name, which the rename takes away.
  link(`${e}/journal/events.jsonl`, "../../e/kept/lines.jsonl");
  assert.deepEqual(await changed(root, e, "c/series/s/episodes/f"), ["journal"]);
  put(`c/series/s/episodes/g/notes.md`);
  put(`c/series/s/episodes/g/kept/lines.jsonl`);
  link(`c/series/s/episodes/g/journal/events.jsonl`, "../kept/lines.jsonl");
  assert.deepEqual(await changed(root, "c/series/s/episodes/g", "c/series/s/episodes/h"), []);
});

test("a folder that becomes a level brings no record of another place", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/notes.md`);
  put("c/other/lines.jsonl");
  link("c/way/journal/events.jsonl", join(root, "c/other/lines.jsonl"));
  assert.deepEqual(await changed(root, "c/way", "c/series/s/episodes/new"), ["journal"]);
  put("c/own/kept.jsonl");
  link("c/own/journal/events.jsonl", "../kept.jsonl");
  assert.deepEqual(await changed(root, "c/own", "c/series/s/episodes/new"), []);
});

test("the review of a layout sheet is known through a link of its own folder", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/artifacts/notes.md`);
  put("c/sheets/review.json");
  link(`${e}/artifacts/layout-sheet/review.json`, join(root, "c/sheets/review.json"));
  assert.deepEqual(records(guardedAt(await guardedNames(root), join(root, "c/sheets/review.json"))), ["sheet-review"]);
});

test("a move makes the folders on its way: what a link leads to under them is then there", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/notes.md`);
  put("c/mine/events.jsonl");
  link(`${e}/journal`, join(root, "c/not/yet/there"));
  assert.deepEqual(await changed(root, "c/mine", "c/not/yet/there"), ["journal"]);
  // Not a folder beside it.
  assert.deepEqual(await changed(root, "c/mine", "c/not/yet/elsewhere"), []);
});

test("a folder only the engine writes is held at any depth", async (t) => {
  const { root, put, link } = library(t);
  put("c/kept/a/b/c.json");
  link(`${e}/.revisions`, join(root, "c/kept"));
  const names = await guardedNames(root);
  for (const at of ["c/kept/x", "c/kept/a/b/c.json", "c/kept/new/deep/er/x"]) assert.deepEqual(records(guardedAt(names, join(root, at))), ["revisions"], at);
  assert.deepEqual(await changed(root, "c/kept/a/b/c.json"), ["revisions"]);
});

test("a move that makes the folder a unit's link leads to brings a unit, and no record of another place", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/notes.md`);
  put("c/mine/events.jsonl");
  link("c/series/s/episodes/f", join(root, "c/made/deep"));
  assert.deepEqual(await changed(root, "c/mine", "c/made/deep/journal"), ["journal"]);
  put("c/unit/notes.md");
  assert.deepEqual(await changed(root, "c/unit", "c/made/deep"), []);
});

test("a unit with links of its own goes, or travels to another series, whole", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/kept/lines.jsonl`);
  link(`${e}/journal/events.jsonl`, "../kept/lines.jsonl");
  put("c/series/other/episodes/x/notes.md");
  assert.deepEqual(await changed(root, e), []);
  assert.deepEqual(await changed(root, e, "c/series/other/episodes/e"), []);
  assert.deepEqual(await changed(root, "c/series/s"), []);
});

test("a link made by hand is known at the agent's next write, however large the library", async (t) => {
  const { root, put, link } = library(t);
  for (let n = 0; n < 800; n += 1) mkdirSync(join(root, `c/series/s${n % 8}/episodes/e${n}/artifacts`), { recursive: true });
  put("c/kept/lines.jsonl");
  const ask = (origin) => recordTouched(join(root, "c"), join(root, "c/kept/lines.jsonl"), "kept/lines.jsonl", { root, origin });
  for (const origin of ["human", "agent"]) assert.equal(await ask(origin), null);
  link("c/series/s1/episodes/e1/journal/events.jsonl", join(root, "c/kept/lines.jsonl"));
  assert.equal((await ask("agent"))?.record, "journal");
});

test("what is written counts for a move where it is settings, a cut's record, a reference picture, or makes a film of a folder; and no other way by its name", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "untouched-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["c/series/s", "c/series/linked", "tide/scenes/a/shots/x"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  symlinkSync(join(root, "c/kept.md"), join(root, "c/series/linked/settings.yaml"));
  const look = await guardedNames(root);
  const says = (place) => isUntouchedBy(look, typeof place === "string" ? join(root, place) : { quiet: join(root, place.quiet) });
  const counts = [
    "c/settings.yaml", "c/series/s/settings.yaml", "c/series/new/settings.yaml", "new/settings.yaml", "tide/scenes/a/shots/x/settings.yaml", "c/series/s/Settings.YAML",
    "tide/artifacts/cut-record.json", "tide/scenes/a/shots/x/artifacts/cut-record.json", "tide/scenes/new/artifacts/cut-record.json", "c/notes/cut-record.json",
    "tide/reviews/t.json", "tide/scenes/a/shots/x/reviews/T.JSON", "c/series/s/episodes/e/reviews/t.json",
    "c/references/one.reference.json", "c/series/s/references/one.reference.json", "new/references/one.reference.json", "tide/references/One.Reference.JSON",
    "c/characters/fox/character.yaml", "c/series/new/characters/fox/Character.YAML", "tide/scenes/a/characters/fox/character.yaml", "c/kept/two/characters/fox/character.yaml",
    "c/film.yaml", "c/kept.md", { quiet: "c/kept.md" },
  ];
  const nothing = ["c/notes.md", "c/characters/fox/character.md", "c/series/s/episodes/e/reviews/compare/t.json", "c/series/new/series.json", "c/series/s/episodes/e/episode.json", "new/film.yaml", "new/README.md", "tide/film.yaml", "tide/artifacts/cut.json", { quiet: "c/series/new/settings.yaml" }, { quiet: "new/settings.yaml" }];
  for (const place of counts) assert.equal(says(place), false, JSON.stringify(place));
  for (const place of nothing) assert.equal(says(place), true, JSON.stringify(place));
});

test("a link that goes through a folder that is not there leads where it would once that folder is made", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/notes.md`);
  put("c/far/lines.jsonl");
  link("c/second", "far");
  link(`${e}/journal`, join(root, "c/gone") + "/../second");
  assert.deepEqual(records(guardedAt(await guardedNames(root), join(root, "c/far/events.jsonl"))), ["journal"]);
});

test("no link is put on the way to what is kept of a render, whatever it leads to; one that is there may be taken away", async (t) => {
  const { root, put, link } = library(t);
  put(`${e}/notes.md`);
  put("f/film.yaml");
  put("f/scenes/010/shots/a/shot.yaml");
  mkdirSync(join(root, "c/empty"));
  put("c/full/segments/a.mp4");
  const units = [e, "f", "f/scenes/010", "f/scenes/010/shots/a"];
  for (const [what, to] of [["an empty folder", join(root, "c/empty")], ["a folder that holds some", join(root, "c/full")], ["nothing", join(root, "c/not/there")], ["a file", join(root, "c/full/segments/a.mp4")]]) {
    link("c/aside", to);
    link("c/bringing/remotion", to);
    link("c/deeper/remotion/video", to);
    for (const unit of units) {
      for (const at of [".cache", ".cache/remotion", ".cache/remotion-sections", ".cache/remotion/segments", ".cache/remotion-sections/stills"]) {
        assert.ok((await changed(root, "c/aside", `${unit}/${at}`)).includes("render-cache"), `${what} at ${unit}/${at}`);
      }
      // Nor by a folder that has one in it.
      for (const from of ["c/bringing", "c/deeper"]) assert.ok((await changed(root, from, `${unit}/.cache`)).includes("render-cache"), `${what} in ${from} at ${unit}`);
      // What is beside is anyone's.
      for (const at of [".cache/other", "notes-of-mine", "output/remotion"]) assert.deepEqual(await changed(root, "c/aside", `${unit}/${at}`), [], `${what} at ${unit}/${at}`);
    }
    for (const at of ["c/aside", "c/bringing", "c/deeper"]) rmSync(join(root, at), { recursive: true });
  }
  // Where a unit's cache is a link already, no other is put behind it.
  link("c/aside", join(root, "c/empty"));
  mkdirSync(join(root, "c/cached"));
  link(`${e}/.cache`, join(root, "c/cached"));
  assert.deepEqual([...new Set(await changed(root, "c/aside", "c/cached/remotion"))], ["render-cache"]);
  // It may be taken away, and its unit moved whole with it.
  assert.deepEqual(await changed(root, `${e}/.cache`), []);
  assert.deepEqual(await changed(root, e, "c/series/s/episodes/new"), []);
  assert.deepEqual(await changed(root, `${e}/.cache`, "c/elsewhere"), []);
  // So is one kept elsewhere, by the link that leads to it, with a cache of its own.
  put("c/kept/notes.md");
  mkdirSync(join(root, "c/kept/.cache/remotion/segments"), { recursive: true });
  link("c/one", join(root, "c/kept"));
  assert.deepEqual(await changed(root, "c/one", "c/series/s/episodes/another"), []);
});

test("a unit put where a link leads has a cache that is a link, and is a person's to put there", async (t) => {
  const { root, put, link } = library(t);
  put("c/empty/notes.md");
  put("c/aside/notes.md");
  link("c/aside/.cache/remotion", join(root, "c/empty"));
  // The unit is a link to a folder that is not there yet: what is moved there is read as the unit, and holds none of its names.
  link("c/series/s/episodes/far", join(root, "c/kept"));
  assert.deepEqual(await changed(root, "c/aside", "c/kept"), []);
  assert.deepEqual(await changed(root, "c/aside", "c/series/s/episodes/near"), []);
  const linkless = async (from, to) => records((await changedNames(await guardedNames(root), await guardedNames(root, op(root, from, to)), { linkless: true })).map((one) => one.before ?? one.after));
  for (const to of ["c/kept", "c/series/s/episodes/near", "c/series/s2/episodes/near"]) assert.ok((await linkless("c/aside", to)).includes("render-cache"), to);
  assert.deepEqual(await linkless("c/aside", "c/beside"), []);
  // Nor as a unit that is a link to it.
  link("c/to-aside", join(root, "c/aside"));
  assert.ok((await linkless("c/to-aside", "c/series/s/episodes/by-link")).includes("render-cache"));
  assert.deepEqual(await changed(root, "c/to-aside", "c/series/s/episodes/by-link"), []);
  // What is so already stops no other move, nor one in that unit.
  put("c/series/s/episodes/near/a.md");
  link("c/series/s/episodes/near/.cache", join(root, "c/empty"));
  assert.deepEqual(await linkless("c/series/s/episodes/near/a.md", "c/series/s/episodes/near/b.md"), []);
  assert.deepEqual(await linkless("c/aside", "c/beside"), []);
  assert.ok((await linkless("c/series/s/episodes/near", "c/series/s/episodes/renamed")).includes("render-cache"));
  assert.ok((await linkless("c/series/s", "c/series/t")).includes("render-cache"));
});

// Of each link: that it is read, and what is where it leads.
test("a cache that is a link, or has them, is asked of the disk a few times for each unit, however many there are", async (t) => {
  const questions = async (units, of) => {
    const { root, put, link } = library(t);
    for (let i = 0; i < units; i += 1) {
      const unit = `c/series/s/episodes/e${i}`;
      put(`${unit}/journal/events.jsonl`);
      of({ root, put, link, unit, i });
    }
    return (await guardedNames(root)).asked();
  };
  const KINDS = ["segments", "video", "audio", "loudness", "stills"];
  const kinds = ({ root, put, link, unit, i }) => KINDS.forEach((kind) => { put(`c/kept/${i}/${kind}/a`); link(`${unit}/.cache/remotion/${kind}`, join(root, `c/kept/${i}/${kind}`)); });
  const whole = ({ root, put, link, unit, i }) => { KINDS.forEach((kind) => put(`c/kept/${i}/remotion/${kind}/a`)); link(`${unit}/.cache`, join(root, `c/kept/${i}`)); };
  for (const [what, of, most] of [["the cache", whole, 9], ["each of the five", kinds, 16]]) {
    const [ten, forty] = [await questions(10, of), await questions(40, of)];
    assert.ok(forty <= 40 * most, `${what}: ${forty} questions for 40 units, not ${40 * most} at most`);
    // As many for each, and none for the others there are.
    assert.ok(forty - ten <= 3 * ten + 10, `${what}: ${ten} for 10, ${forty} for 40`);
  }
});
