// A style the agent applies is asked for whole before anything of it is copied
// (contracts doors.mjs): one of its files that is not the agent's to write,
// whichever it is, and none is made; and one it was to replace is in its place.
// The place is not the agent's here because a link has it read as a person's settings.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { applyStyle } from "../src/index.js";
import { decidesBy } from "@studio/contracts/src/who-decides.mjs";

// Nothing here is of who decides in a film (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "style-whole-")));
  mkdirSync(join(root, "tide"));
  writeFileSync(join(root, "tide/film.yaml"), "slug: tide\ntitle: Tide\n");
  mkdirSync(join(root, "port/series/kept"), { recursive: true });
  mkdirSync(join(root, "harbour/series/boats"), { recursive: true });
  for (const [file, slug] of [["harbour/channel.json", "harbour"], ["port/channel.json", "port"], ["harbour/series/boats/series.json", "boats"], ["port/series/kept/series.json", "kept"]]) writeFileSync(join(root, file!), JSON.stringify({ slug, title: slug }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const persons = (place: string | null) => {
  rmSync(join(root, "port/series/kept/settings.yaml"), { force: true });
  if (place) symlinkSync(place, join(root, "port/series/kept/settings.yaml"));
};
/** The files under a folder, but the history the engine keeps of a level's own. */
const files = (dir: string, at = dir): string[] => (existsSync(at) ? readdirSync(at).filter((name) => ![".revisions", "journal"].includes(name)).flatMap((name) => (statSync(join(at, name)).isDirectory() ? files(dir, join(at, name)) : [relative(dir, join(at, name))])) : []);
const styleOf = (dir: string) => /id: (\S+)/.exec(readFileSync(join(dir, "style/style.yaml"), "utf-8"))?.[1];

describe.each([
  ["a film", { project: "tide" }, "tide"],
  ["a channel", { project: "harbour" }, "harbour"],
  ["a series", { project: "harbour", series: "boats" }, "harbour/series/boats"],
] as const)("a style applied to %s", (_what, target, at) => {
  const dir = () => join(root, at);
  const byAgent = (style: string, replace = false) => askedThrough({ by: "agent", entry: "a test" }, () => applyStyle(root, target, { style, replace }));

  it("is not begun where any of its files is not the agent's to write", async () => {
    await byAgent("risograph");
    const all = files(join(dir(), "style"));
    rmSync(join(dir(), "style"), { recursive: true });
    expect(all.length).toBeGreaterThan(3);
    for (const file of all) {
      persons(join(dir(), "style", file));
      await expect(byAgent("risograph"), file).rejects.toMatchObject({ code: "operator" });
      expect(existsSync(join(dir(), "style")), file).toBe(false);
    }
    persons(null);
    await byAgent("risograph");
    expect(files(join(dir(), "style"))).toEqual(all);
  });

  it("leaves the one it was to replace in its place", async () => {
    await byAgent("risograph");
    const before = files(dir());
    // What the next has and this one has not, so that it is not there, nor asked for as the old one is set aside.
    await askedThrough({ by: "human", entry: "a test" }, () => applyStyle(root, target, { style: "cut-paper", replace: true }));
    const next = files(join(dir(), "style"));
    await askedThrough({ by: "human", entry: "a test" }, () => applyStyle(root, target, { style: "risograph", replace: true }));
    rmSync(join(dir(), ".style-history"), { recursive: true });
    expect(files(dir())).toEqual(before);
    for (const file of next) {
      persons(join(dir(), "style", file));
      await expect(byAgent("cut-paper", true), file).rejects.toMatchObject({ code: "operator" });
      expect([styleOf(dir()), files(dir())], file).toEqual(["risograph", before]);
    }
    persons(null);
    await byAgent("cut-paper", true);
    expect(styleOf(dir())).toBe("cut-paper");
  });
});
