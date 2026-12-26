// What the library's worldlabs-atlas.json may say of a price (ADR-0115): it
// raises a published one and never lowers it, 0 is a price nobody knows, and
// a file that is there and cannot be read lets no paid step begin.

import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimate, PUBLISHED_CREDITS } from "@av/worldlabs-atlas";
import { readAtlasSettings } from "../src/atlas-settings.js";

let root: string;
const file = () => join(root, ".render", "worldlabs-atlas.json");
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "atlas-settings-")); mkdirSync(join(root, ".render")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const DRAFT = PUBLISHED_CREDITS["posedImages2Splats.draft"]!;
const priced = (credits: object) => {
  writeFileSync(file(), JSON.stringify({ credits }));
  return readAtlasSettings(root).credits;
};

it("a price above the published one is used, and one below it is not", () => {
  expect(estimate("posedImages2Splats", { refine: false }, priced({ "posedImages2Splats.draft": DRAFT + 100 }))).toMatchObject({ credits: DRAFT + 100, basis: "operator" });
  expect(estimate("posedImages2Splats", { refine: false }, priced({ "posedImages2Splats.draft": 1 }))).toMatchObject({ credits: DRAFT, basis: "published" });
});

it("0 is a price nobody knows, not a step that costs nothing", () => {
  expect(estimate("splats2Mesh", {}, priced({ splats2Mesh: 0 }))).toMatchObject({ priced: false, basis: "unknown" });
  expect(estimate("posedImages2Splats", { refine: false }, priced({ "posedImages2Splats.draft": 0 }))).toMatchObject({ credits: DRAFT, basis: "published" });
});

it("a file that is there and cannot be read, or a price that is none, is why no paid step begins", () => {
  expect(readAtlasSettings(root).unusable).toBeUndefined();
  for (const text of ["{", "[]", JSON.stringify({ credits: { splats2Mesh: -1 } }), JSON.stringify({ credits: { splats2Mesh: "250" } }), JSON.stringify({ credits: 5 })]) {
    writeFileSync(file(), text);
    expect(readAtlasSettings(root).unusable, text).toMatch(/worldlabs-atlas\.json/);
  }
  rmSync(file());
  mkdirSync(file());
  expect(readAtlasSettings(root).unusable).toMatch(/worldlabs-atlas\.json/);
});
