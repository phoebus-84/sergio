// What a level of a film says of itself, where its file is there and cannot be read:
// it is not said to be missing, which would have another made over it.

import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManifest } from "../src/units.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it.each<[string, (at: string) => void, string, RegExp]>([
  ["none", () => undefined, "missing", /is not there$/],
  ["a folder", (at) => mkdirSync(at), "unreadable", /cannot be read: it is not a file/],
  ["a link to nothing", (at) => symlinkSync("gone", at), "unreadable", /cannot be read: it is a link to nothing/],
  ["a file longer than one may be", (at) => { writeFileSync(at, ""); truncateSync(at, 4 * 2 ** 20 + 1); }, "unreadable", /cannot be read: it is 4194305 bytes, over the 4194304/],
])("%s", (_what, make, code, says) => {
  const root = mkdtempSync(join(tmpdir(), "manifest-"));
  roots.push(root);
  const shot = join(root, "tide", "scenes", "shore", "shots", "one");
  mkdirSync(shot, { recursive: true });
  writeFileSync(join(root, "tide", "film.yaml"), "title: Tide\n");
  make(join(shot, "shot.yaml"));
  const { manifest, problems } = readManifest(root, { channel: "tide", series: "shore", episode: "one" });
  expect([manifest, problems.map((problem) => problem.code)]).toEqual([null, [code]]);
  expect(problems[0]!.message).toMatch(says);
});
