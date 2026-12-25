// A part of a project's store of measures as it is read (workspace/media-kept.ts):
// the file that was opened, by the one name it has while it is looked at.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMade, openKept, readPart, type LookStep } from "../src/workspace/media-kept.js";

let dir: string;
let part: string;
let other: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gw-media-kept-"));
  [part, other] = [join(dir, "part"), join(dir, "other")];
  writeFileSync(part, "made");
  writeFileSync(other, "another's");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What stands at the part's name now: another file's second name, or a part of its own. */
const second = () => { linkSync(other, join(dir, "next")); renameSync(join(dir, "next"), part); };
const own = () => { writeFileSync(join(dir, "next"), "made again"); renameSync(join(dir, "next"), part); };

/** What is read of the part when `at` is done at each step of looking at it. */
async function read(at: Partial<Record<LookStep, () => void>> = {}): Promise<string | null> {
  const kept = await openKept(part, (step) => at[step]?.());
  try {
    return kept && await kept.handle.readFile("utf-8");
  } finally {
    await kept?.handle.close();
  }
}

describe("a part of the store, as it is opened", () => {
  it("is read when it is a file with that one name", async () => {
    expect([await read(), await readPart(part), await isMade(part)]).toEqual(["made", "made", true]);
  });

  it("is none when it is a link, another file's second name, a folder, empty, or not there", async () => {
    const none = async (what: string) => { expect([await read(), await readPart(part), await isMade(part)], what).toEqual([null, null, false]); rmSync(part, { recursive: true, force: true }); };
    second();
    await none("a second name");
    symlinkSync(other, part);
    await none("a link");
    mkdirSync(part);
    await none("a folder");
    writeFileSync(part, "");
    await none("empty");
    expect(existsSync(part)).toBe(false);
    await none("nothing");
  });

  it.each<[string, () => void, Partial<Record<LookStep, () => void>>]>([
    ["another's when opened, and replaced before it is looked at", second, { opened: own }],
    ["another's when opened, and taken away before it is looked at", second, { opened: () => rmSync(part) }],
    ["another's when opened, replaced, and another's again as its name is looked at", second, { opened: own, counted: second }],
    ["another's as its name is looked at", own, { counted: second }],
    ["replaced by one of its own as it is looked at", own, { counted: own }],
  ])("is never another file's, whatever its name is given to meanwhile: %s", async (_when, before, at) => {
    before();
    expect(await read(at)).toBeNull();
    // Left alone, it is what stands there.
    rmSync(part, { force: true });
    own();
    expect(await read()).toBe("made again");
  });
});
