/** A character and a cast are written in their owner's folder, wherever a link leads (ADR-0104). */

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { castRole, createCharacter, releaseForm, updateCharacter } from "../src/index.js";

let scratch: string, root: string, outside: string;
const owner = ["jokes"] as const;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "cast-place-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(join(root, "jokes/series/sketches/episodes"), { recursive: true });
  mkdirSync(outside);
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));
const CHARACTER = { id: "hale", name: "Hale", summary: "A man.", nature: "a person" };

it("makes no character where a link leads out", () => {
  symlinkSync(outside, join(root, "jokes/characters"), "dir");
  expect(() => createCharacter(root, owner, CHARACTER)).toThrow(/symbolic link/);
  expect(readdirSync(outside)).toEqual([]);
});

it("casts nobody through a cast that is a link out", async () => {
  createCharacter(root, owner, CHARACTER);
  symlinkSync(join(outside, "cast.yaml"), join(root, "jokes/series/sketches/cast.yaml"));
  await expect(castRole(root, { channel: "jokes", series: "sketches" }, { role: "sergeant", character: "hale" })).rejects.toThrow();
  expect(readdirSync(outside)).toEqual([]);
});

it("releases an entry of the release's own folder, and looks at no other", () => {
  createCharacter(root, owner, CHARACTER);
  updateCharacter(root, owner, "hale", { form: { id: "flat", medium: "puppet-2d", title: "Flat" } });
  const folder = join(root, "jokes/characters/hale/forms/flat/v1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "a.svg"), "<svg/>");
  writeFileSync(join(outside, "b.svg"), "<svg/>");
  for (const entry of ["../../../../../../../elsewhere/b.svg", "../v1/a.svg", join(outside, "b.svg")]) {
    expect(() => releaseForm(root, owner, "hale", { form: "flat", release: "v1", entry }), entry).toThrow(/the entry file is one of the release's folder/);
  }
  expect(releaseForm(root, owner, "hale", { form: "flat", release: "v1", entry: "a.svg" }).release.entry).toBe("a.svg");
  expect(existsSync(join(folder, "a.svg"))).toBe(true);
});
