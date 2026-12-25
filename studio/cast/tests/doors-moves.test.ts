// Beside moves that never end, a character and a cast are not changed, and
// nothing stops them from being changed later (contracts doors.mjs `inOneGo`).

import { afterAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { refusedBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { castRole, createCharacter, uncastRole, updateCharacter } from "../src/index.js";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const OWNER = ["jokes"] as const;
const HALE = { id: "hale", name: "Hale", summary: "A man.", nature: "a person" };
const library = (then: (root: string) => unknown = () => undefined) => () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cast-moves-")));
  roots.push(root);
  mkdirSync(join(root, "jokes/series/sketches/episodes"), { recursive: true });
  then(root);
  return root;
};
const withHale = library((root) => createCharacter(root, OWNER, HALE));

it.each<[string, () => string, (root: string) => unknown]>([
  ["a character made", library(), (root) => createCharacter(root, OWNER, HALE)],
  ["a character changed", withHale, (root) => updateCharacter(root, OWNER, "hale", { summary: "Another man." })],
  ["a role cast", withHale, (root) => castRole(root, { channel: "jokes", series: "sketches" }, { role: "sergeant", character: "hale" })],
  ["a role taken out", library((root) => {
    createCharacter(root, OWNER, HALE);
    castRole(root, { channel: "jokes", series: "sketches" }, { role: "sergeant", character: "hale" });
  }), (root) => uncastRole(root, { channel: "jokes", series: "sketches" }, "sergeant")],
])("%s: refused for moves that never end, it leaves nothing, and is done when it is asked for again", async (_what, make, run) => {
  expect(await refusedBeside({ make, run: (root) => inOneGo(root, () => run(root)) })).toEqual({ code: "FILE_BUSY", left: [], again: null });
});
