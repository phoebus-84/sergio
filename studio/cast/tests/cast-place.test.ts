/** A character and a cast are written in their owner's folder, wherever a link leads (ADR-0104). */

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { castRole, recordText, createCharacter, readCast, releaseForm, uncastRole, updateCharacter, withoutRole, writeCast } from "../src/index.js";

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

const SERIES = { channel: "jokes", series: "sketches" };
const cast = () => join(root, "jokes/series/sketches/cast.yaml");

it("a cast that is a link to itself is said to be one, and not to be busy", async () => {
  createCharacter(root, owner, CHARACTER);
  symlinkSync("cast.yaml", cast());
  await expect(castRole(root, SERIES, { role: "sergeant", character: "hale" })).rejects.toMatchObject({ code: "invalid-cast", message: expect.stringMatching(/cast\.yaml is a link that leads round to itself/) });
});

it("a cast with a byte that is not UTF-8 is not written again without it", async () => {
  createCharacter(root, owner, CHARACTER);
  await castRole(root, SERIES, { role: "sergeant", character: "hale", note: "late" });
  const [before, after] = readFileSync(cast(), "latin1").split("late");
  const bytes = Buffer.from(`${before}lat\xe9${after}`, "latin1");
  writeFileSync(cast(), bytes);
  await expect(castRole(root, SERIES, { role: "guest", character: "hale" })).rejects.toMatchObject({ code: "invalid-cast", message: expect.stringMatching(/not UTF-8/) });
  await expect(uncastRole(root, SERIES, "sergeant")).rejects.toMatchObject({ code: "invalid-cast" });
  expect(readFileSync(cast())).toEqual(bytes);
  expect(readCast(root, SERIES).cast!.roles).toHaveLength(1);
});

it("a cast made a link since it was read is not written through it, where no link is to be gone through", async () => {
  createCharacter(root, owner, CHARACTER);
  await castRole(root, SERIES, { role: "sergeant", character: "hale" });
  const read = readCast(root, SERIES);
  const kept = join(root, "jokes/series/sketches/kept.yaml");
  const was = readFileSync(cast(), "utf-8");
  renameSync(cast(), kept);
  symlinkSync(kept, cast());
  const next = withoutRole(SERIES, read, "sergeant");
  await expect(writeCast(root, SERIES, read, next, {}, { throughLinks: false })).rejects.toMatchObject({ code: "link" });
  expect(readFileSync(kept, "utf-8")).toBe(was);
  await writeCast(root, SERIES, read, next);
  expect(readFileSync(kept, "utf-8")).not.toBe(was);
});

it("a cast longer than one that is read, or nested too deep to be written out, is not written", async () => {
  createCharacter(root, owner, CHARACTER);
  const start = "apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - role: sergeant\n    character: hale\nmetadata:\n";
  for (const [metadata, why] of [[`  tags: [${Array(60_000).fill("1").join(",")}]\n`, /would be \d+ bytes, over the 262144/], [`  a: ${"{b: ".repeat(600)}1${"}".repeat(600)}\n`, /would be \d+ bytes|nested too deep/]] as const) {
    writeFileSync(cast(), start + metadata);
    await expect(castRole(root, SERIES, { role: "guest", character: "hale" })).rejects.toMatchObject({ code: "too-large", message: expect.stringMatching(why) });
    await expect(uncastRole(root, SERIES, "sergeant")).rejects.toMatchObject({ code: "too-large" });
    expect(readFileSync(cast(), "utf-8")).toBe(start + metadata);
  }
  const deep: Record<string, unknown> = {};
  let at = deep;
  for (let i = 0; i < 100_000; i += 1) at = at.b = {} as Record<string, unknown>;
  expect(recordText({ apiVersion: "studio.video/v1alpha1", kind: "Cast", roles: [], metadata: deep } as never)).toBeNull();
});
