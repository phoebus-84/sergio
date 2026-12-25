// Beside moves that never end, what is made of a film is refused, and leaves
// nothing that holds its name; asked for again, it is made (contracts doors.mjs
// `inOneGo`).

import { afterAll, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { refusedBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { createFilm, createScene, createShot, ingestFootage } from "../src/index.js";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const folder = (name: string) => {
  roots.push(realpathSync(mkdtempSync(join(tmpdir(), name))));
  return roots.at(-1)!;
};
const make = () => {
  const root = folder("film-moves-");
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "storm", title: "Storm" });
  return root;
};
const clip = () => {
  const file = join(folder("film-camera-"), "sea.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x36:r=10:d=1", file]);
  return file;
};
const plain = { sheet: false, segments: false, proxy: false };

it.each<[string, (root: string) => unknown]>([
  ["a film", (root) => inOneGo(root, () => createFilm(root, { slug: "ebb", title: "Ebb" }))],
  ["a scene in the running order", (root) => inOneGo(root, () => createScene(root, { film: "tide", slug: "calm", title: "Calm", sequence: "one" }))],
  ["a shot", (root) => inOneGo(root, () => createShot(root, { film: "tide", scene: "storm", slug: "sea", title: "Sea", source: "footage" }))],
  ["footage copied", (root) => ingestFootage(root, "tide", clip(), plain)],
  ["footage linked", (root) => ingestFootage(root, "tide", clip(), { ...plain, link: true })],
])("%s", async (_what, run) => {
  expect(await refusedBeside({ make, run })).toEqual({ code: "FILE_BUSY", left: [], again: null });
}, 60_000);
