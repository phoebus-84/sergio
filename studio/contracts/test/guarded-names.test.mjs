// The names a library's guarded files are read by (guarded-names.mjs): where
// each leads through links, and what a move or a delete would make of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changedNames, guardedAt, guardedNames } from "../src/guarded-names.mjs";
import { namedByReference } from "../src/file-place.mjs";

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
