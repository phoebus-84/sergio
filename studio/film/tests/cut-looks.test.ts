// What a cut's history takes away, and what a render accepts of a cut changed
// outside the tools, in the library as others see it: a file taken away is told
// to its other processes, and the agent's render looks before it writes.

import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { MOVES_FILE } from "@studio/contracts/src/library-moves.mjs";
import { createFilm, createScene, cutPath, editCut, readCut, readCutRecord, renderUnit, sceneUnit, undoCut, unitDir } from "../src/index.js";

const scene = sceneUnit("tide", "010");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "film-cut-looks-"));
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010", title: "Shore" });
  editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#101010" }, duration: 12 } }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mark = (id: string) => editCut(root, scene, [{ op: "set-marker", marker: { id, at: 0 } }]);
const moves = () => join(root, ".locks", MOVES_FILE);
const told = () => (existsSync(moves()) ? statSync(moves()).size : 0);
const costOf = (work: () => unknown) => { const was = told(); work(); return told() - was; };

it.each([["with no look taken", false], ["by the look taken", true]])("tells the library's other processes of a state it drops, %s", async (_name, looked) => {
  const work = () => {
    mark("m1"); // the files of the first steps are made
    const plain = costOf(() => mark("m2"));
    undoCut(root, scene);
    const file = join(unitDir(root, scene), ".cut", "history", "3.json");
    expect(existsSync(file)).toBe(true);
    const dropping = costOf(() => mark("m3")); // what could be done again no longer can
    expect(existsSync(file)).toBe(false);
    expect(dropping).toBeGreaterThan(plain);
  };
  if (looked) await askedThrough({ by: "human", entry: "PUT cut" }, () => atTheDoors(root, work));
  else work();
});

it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("renders for the agent a cut changed outside the tools, by a look taken for its record", async () => {
  const file = cutPath(root, scene);
  writeFileSync(file, readFileSync(file, "utf-8").replace("#101010", "#202020"));
  expect(readCut(root, scene).outside).toBeTruthy();
  const done = await askedThrough({ by: "agent", entry: "pva_render_cut" }, () => renderUnit(root, scene, { quality: "preview" }));
  expect(done.frames).toBe(12);
  expect(readCutRecord(root, scene)?.outside).toHaveLength(1);
  expect(readCut(root, scene).outside).toBeFalsy();
}, 60_000);
