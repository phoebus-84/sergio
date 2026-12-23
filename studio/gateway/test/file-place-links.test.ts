// A link to a file not there yet, by `..`, was read from the path's text and
// not from the folder the link really is in (#280): through a folder link
// that leads back up the level, a dangling link's `..` seemed to land inside
// the level, and a write of that path created a file outside the library.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { placeIn, realPathOf } from "@studio/contracts/src/file-place.mjs";

describe("a dangling link's `..`", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "gw-links-")));
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it("climbs from the real folder the link is in", async () => {
    const root = join(scratch, "library");
    const level = join(root, "acme", "series", "s1", "episodes", "ep-01");
    const assets = join(level, "assets");
    const deep = join(assets, "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8");
    mkdirSync(deep, { recursive: true });
    symlinkSync(assets, join(deep, "back"), "dir");
    const outside = join(scratch, "outside", "pwn.txt");
    symlinkSync(relative(assets, outside), join(assets, "k.txt"));
    const asked = join(deep, "back", "k.txt");
    expect(await realPathOf(asked)).toBe(outside);
    expect(await placeIn(root, level, asked)).toBeNull();
  });
});
