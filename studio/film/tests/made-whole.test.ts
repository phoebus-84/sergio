// A film, a scene and a shot the agent makes are asked for whole before anything
// of them is made (contracts doors.mjs): one file that is not the agent's to
// write, whichever it is, and nothing of the unit is there, a folder neither.
// The place is not the agent's here because a link has it read as a person's settings.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";
import { createFilm, createScene, createShot } from "../src/index.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "film-whole-")));
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "storm", title: "Storm" });
  mkdirSync(join(root, "harbour/series/kept"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Have the file at `place` read as a person's settings, or no more. */
const persons = (place: string | null) => {
  rmSync(join(root, "harbour/series/kept/settings.yaml"), { force: true });
  if (place) symlinkSync(join(root, place), join(root, "harbour/series/kept/settings.yaml"));
};
const byAgent = <T>(make: () => T) => askedThrough({ by: "agent", entry: "a test" }, () => inOneGo(root, make));

describe.each([
  ["a film", "ebb", (slug: string) => createFilm(root, { slug, title: "Ebb" })],
  ["a scene", "tide/scenes/ebb", (slug: string) => createScene(root, { film: "tide", slug, title: "Ebb", sequence: "one" })],
  ["a shot", "tide/scenes/storm/shots/ebb", (slug: string) => createShot(root, { film: "tide", scene: "storm", slug, title: "Ebb", source: "stock" })],
] as const)("%s", (_what, dir, make) => {
  it("is not begun where any of its files is not the agent's to write", async () => {
    const files = make("ebb").createdFiles;
    rmSync(join(root, dir), { recursive: true });
    if (dir !== "ebb") expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      // A settings file that sets nothing is made with its unit, wherever it is read.
      if (file.endsWith("/settings.yaml")) continue;
      persons(file);
      await expect(byAgent(() => make("ebb")), file).rejects.toMatchObject({ code: "operator" });
      expect(existsSync(join(root, dir)), file).toBe(false);
    }
    persons(null);
    expect((await byAgent(() => make("ebb"))).createdFiles).toEqual(files);
  });
});

it("a scene that joins a sequence is not begun where its film's manifest is not the agent's to write", async () => {
  persons("tide/film.yaml");
  const film = readFileSync(join(root, "tide/film.yaml"), "utf-8");
  await expect(byAgent(() => createScene(root, { film: "tide", slug: "ebb", title: "Ebb", sequence: "one" }))).rejects.toMatchObject({ code: "operator" });
  expect([readdirSync(join(root, "tide/scenes")), readFileSync(join(root, "tide/film.yaml"), "utf-8")]).toEqual([["storm"], film]);
  // One that joins none changes nothing of its film, and does not ask for it.
  expect((await byAgent(() => createScene(root, { film: "tide", slug: "ebb", title: "Ebb" }))).createdFiles).toContain("tide/scenes/ebb/scene.yaml");
});

it("what a unit has already is not asked for: one that is there is found, though a file of it is a person's", async () => {
  persons("tide/README.md");
  rmSync(join(root, "tide/footage/catalog.json"));
  const found = await byAgent(() => createFilm(root, { slug: "tide", title: "Tide" }));
  expect([found.createdFiles, found.existingFiles.includes("tide/README.md")]).toEqual([["tide/footage/catalog.json"], true]);
});
