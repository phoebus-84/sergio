// Every file of a character and of a cast is asked for before it is written
// (contracts doors.mjs): one where a person's settings are kept is not the
// agent's to write, and one where the engine keeps a record is nobody's.

import { afterAll, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { everyPlace } from "../../contracts/scripts/lib/every-place.mjs";
import { askedThrough, inOneGo, looks } from "@studio/contracts/src/doors.mjs";
import { castRole, createCharacter, updateCharacter } from "../src/index.js";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const OWNER = ["jokes"] as const;
const HALE = { id: "hale", name: "Hale", summary: "A man.", nature: "a person" };
const library = (then: (root: string) => unknown = () => undefined) => () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cast-doors-")));
  roots.push(root);
  mkdirSync(join(root, "jokes/series/sketches/episodes"), { recursive: true });
  then(root);
  return root;
};
const withHale = library((root) => createCharacter(root, OWNER, HALE));

it.each([
  ["a character made", library(), (root: string) => createCharacter(root, OWNER, HALE), ["backstory.md", "character.md", "character.yaml", "performance.md"].map((name) => `jokes/characters/hale/${name}`)],
  ["a character changed", withHale, (root: string) => updateCharacter(root, OWNER, "hale", { summary: "Another man." }), ["jokes/characters/hale/character.yaml"]],
  ["a role cast", withHale, (root: string) => castRole(root, { channel: "jokes", series: "sketches" }, { role: "sergeant", character: "hale" }), ["jokes/series/sketches/cast.yaml"]],
])("%s", async (_what, make, run, places) => {
  const answers = await everyPlace({ make, project: "jokes", run });
  expect([...new Set(answers.map(({ file }) => file))].sort()).toEqual([...places].sort());
  for (const { file, by, code, whole, beside } of answers) expect({ file, by, code, whole, beside }).toEqual({ file, by, code: by === "agent" ? "operator" : "ENGINE_RECORD", whole: true, beside: [] });
});

it("a character that is not made leaves no folder of its name, and is made when it is asked for again", async () => {
  const root = library()();
  const make = (moved: number) => {
    let gone = 0;
    return askedThrough({ by: "agent", entry: "a test" }, () => inOneGo(root, () => {
      if ((gone += 1) <= moved) {
        // As another process tells of a move.
        mkdirSync(join(root, ".locks"), { recursive: true });
        appendFileSync(join(root, ".locks/moves"), ".");
      }
      return createCharacter(root, OWNER, HALE);
    }));
  };
  await expect(make(looks.most)).rejects.toMatchObject({ code: "FILE_BUSY" });
  expect(existsSync(join(root, "jokes/characters"))).toBe(false);
  expect((await make(3)).createdFiles).toHaveLength(4);
});
