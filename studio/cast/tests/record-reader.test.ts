// A record read by a thread: as the tools read it, given up when it takes too
// long, and never the end of who asked. The thread is the built one: the
// package is built before its tests, as every one that imports it finds it.

import { expect, it } from "vitest";
import { readRecord, RecordNotRead } from "@studio/cast";
import { castFrom, characterFrom } from "../src/index.js";

const HEAD = "apiVersion: studio.video/v1alpha1\nkind: Character\nid: fox\nname: Fox\n";
const MS = 60_000;
const character = (text: string, ms = MS, signal?: AbortSignal) => readRecord({ kind: "character", id: "fox", text }, { ms, signal });

it.each<[string, string]>([
  ["whole", `${HEAD}forms:\n  - {id: rig, medium: rig-3d, releases: []}\n`], ["with metadata", `${HEAD}metadata: {a: {b: 1}}\n`], ["of another id", HEAD.replace("fox", "owl")], ["not YAML", "id: [\n"], ["a key twice", `${HEAD}name: Fox\n`],
  ["a list", "- 1\n"], ["empty", ""], ["wrong in many ways", `${HEAD}${Array.from({ length: 50 }, (_, i) => `k${i}: 1\n`).join("")}`],
  ["nested 10,000 deep", `${HEAD}metadata: {a: ${"[".repeat(10_000)}${"]".repeat(10_000)}}\n`], ["nested 300 deep", `${HEAD}metadata: {a: ${"[".repeat(300)}${"]".repeat(300)}}\n`], ["aliases that grow", `${HEAD}metadata:\n  a: &a [1, 1]\n${Array.from({ length: 12 }, (_, i) => `  ${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${`*${String.fromCharCode(97 + i)}, `.repeat(9)}]\n`).join("")}`],
])("%s: what the tools' reading says", async (_name, text) => {
  const { manifest, problems } = characterFrom("", "fox", () => text);
  const read = await character(text);
  const { metadata: _metadata, ...said } = manifest ?? {} as never;
  const words = (all: { code: string; path: string; message: string }[]) => all.slice(0, 5).map(({ code, path, message }) => [code, path, message.replace(/ at line \d+, column \d+[^]*/, "")]);
  expect(read).toMatchObject({ kind: "character", manifest: problems.length > 0 || !manifest ? null : said });
  expect(words(read.problems)).toEqual(words(problems));
  expect(read.problems.length).toBeLessThanOrEqual(5);
});

it("a cast, as the tools' reading says", async () => {
  for (const text of ["apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - {role: a, character: fox}\nmetadata: {x: 1}\n", "roles: 3\n", "{"]) {
    const { cast, problems } = castFrom(() => text);
    const { metadata: _metadata, ...said } = cast ?? {} as never;
    expect(await readRecord({ kind: "cast", id: "", text }, { ms: MS })).toMatchObject({ cast: cast ? said : null, problems: problems.slice(0, 5) });
  }
});

/** 200 KB the parser reads in a minute and more: each stray bracket is held against all the others. */
const ENDLESS = HEAD + "}".repeat(200_000);

it("one that takes too long is given up, the next is read, and a hundred wait their turn", async () => {
  await expect(character(ENDLESS, 50)).rejects.toMatchObject({ name: "RecordNotRead", why: "time" });
  await expect(character(ENDLESS, 50)).rejects.toBeInstanceOf(RecordNotRead);
  const read = await Promise.all(Array.from({ length: 100 }, () => character(HEAD)));
  expect(read.every((one) => one.kind === "character" && one.manifest?.name === "Fox")).toBe(true);
});

it("one that takes more memory than it is given ends its thread, not who asked, and the next is read", async () => {
  // Each of a hundred aliases of a long list is written out to be measured.
  const list = Array.from({ length: 60_000 }, (_, i) => `a${i}`).join(",");
  const text = `${HEAD}forms:\n  - {id: f0, medium: images, can: &c {actions: [${list}]}}\n${Array.from({ length: 99 }, (_, i) => `  - {id: g${i}, medium: images, can: *c}\n`).join("")}`;
  const read = await character(text).catch((error: RecordNotRead) => error.why);
  // By the machine's own memory it is measured, or its thread ends: either is one record's.
  if (typeof read === "string") expect(read).toBe("ended");
  else expect(read).toMatchObject({ written: expect.any(Number) });
  expect(await character(HEAD)).toMatchObject({ manifest: { name: "Fox" }, took: expect.any(Number) });
});

it("whoever leaves ends theirs, under way or waiting, and no other", async () => {
  const leaving = new AbortController();
  const theirs = [character(ENDLESS, MS, leaving.signal), character(ENDLESS, MS, leaving.signal), character(HEAD, MS, leaving.signal)].map((one) => one.catch((error: Error) => error.message));
  const other = character(HEAD);
  leaving.abort(new Error("gone"));
  expect(await Promise.all(theirs)).toEqual(["gone", "gone", "gone"]);
  expect((await other as { manifest: { name: string } }).manifest.name).toBe("Fox");
  await expect(character(HEAD, MS, leaving.signal)).rejects.toThrow("gone");
});
