// The infographic specs that relied on words the renderer drew by itself are
// found in a library, by path, before a render shows it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratchEnv } from "./fixtures/scratch-env.mjs";
import { scenesWithoutWords, specsWithoutWords } from "../infographic-words.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const spec = (...scenes) => JSON.stringify({ version: 1, name: "n", palette: {}, scenes: scenes.map((scene, i) => ({ id: `s${i + 1}`, title: "t", ...scene })) });

function library(t) {
  const dir = mkdtempSync(join(tmpdir(), "infographic-words-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put("lib/a/assets/old.json", spec({ template: "title" }, { template: "comparison" }, { template: "orbit" }, { template: "commands" }, { template: "timeline" }, { template: "outro" }));
  put("lib/a/assets/new.json", spec({ template: "title", eyebrow: "" }, { template: "comparison", columns: ["x", "y"], badges: ["x", "y"] }, { template: "comparison", columns: ["x", "y"], items: [{ tag: "1" }, {}, { tag: "3" }] }, { template: "orbit", center: { title: "c" } }, { template: "commands", command: { name: "p" } }, { template: "timeline", command: { name: "p" } }));
  put("lib/a/scenes.json", JSON.stringify({ version: 2, palette: {}, scenes: [{ id: "x", template: "orbit" }] }));
  put("lib/a/broken.json", '{"palette" "scenes"');
  put("lib/a/.kept/old.json", spec({ template: "orbit" }));
  put("elsewhere/b.json", spec({ template: "orbit" }));
  symlinkSync(join(dir, "elsewhere"), join(dir, "lib", "b"), "junction");
  symlinkSync(join(dir, "lib"), join(dir, "elsewhere", "round"), "junction");
  return join(dir, "lib");
}

test("the specs that lack a scene's words are listed by path, with the field each scene lacks", (t) => {
  assert.deepEqual(specsWithoutWords(library(t)), {
    specs: [
      { path: join("a", "assets", "old.json"), scenes: [["s1", "title", "eyebrow"], ["s2", "comparison", "columns"], ["s2", "comparison", "badges"], ["s3", "orbit", "center"], ["s4", "commands", "command"], ["s5", "timeline", "command"]].map(([id, template, field]) => ({ id, template, field })) },
      { path: join("b", "b.json"), scenes: [{ id: "s1", template: "orbit", field: "center" }] },
    ],
    unread: [],
  });
});

test("doctor says them", { skip: existsSync(join(ROOT, "composed.json")) ? false : "needs composed.json (npm run compose)" }, (t) => {
  const lib = library(t);
  const doctor = (named) => spawnSync(process.execPath, [join(ROOT, "tools", "doctor.mjs")], { encoding: "utf-8", env: scratchEnv(join(lib, ".."), { AVG_LIBRARY_ROOT: named }) });
  const run = doctor(lib);
  assert.match(run.stdout, /old\.json: .*scene "s3" \(orbit\) says no `center`/, run.stderr);
  assert.doesNotMatch(run.stdout, /new\.json/);
  // what cannot be read is said, never passed over: here, a library that is no folder
  assert.match(doctor(join(lib, "a", "scenes.json")).stdout, /that folder could not be read/);
});

test("a comparison lacks its corners' marks only where a column's first item has no tag", () => {
  const lacks = (...tags) => scenesWithoutWords(JSON.parse(spec({ template: "comparison", columns: ["x", "y"], items: tags.map((tag) => (tag ? { label: "l", tag } : { label: "l" })) }))).map((scene) => scene.field);
  assert.deepEqual(lacks("1", "2"), []);
  assert.deepEqual(lacks("1", "", "3"), [], "the first of the second column is the third of three");
  assert.deepEqual(lacks("1", "2", ""), ["badges"]);
  assert.deepEqual(lacks("", "2"), ["badges"]);
  assert.deepEqual(lacks("1"), ["badges"], "an empty column was marked too");
});

test("a folder that cannot be read is said", (t) => {
  assert.deepEqual(specsWithoutWords(join(library(t), "a", "scenes.json")), { specs: [], unread: ["."] });
});
