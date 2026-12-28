// The line of a render that could not be journaled is written once: its file
// is asked for first (contracts doors.mjs), so that one which may not be taken
// away is not written again and again.

import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { atTheDoors } from "@studio/contracts/src/doors.mjs";
import { createFilm, cutPath, editCut, filmUnit, readCut, settleRenderJournal, unitDir } from "../src/index.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("a line whose file is where a person's settings are kept waits for a person, and is then written once", async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "film-doors-")));
  createFilm(root, { slug: "tide", title: "Tide" });
  const dir = unitDir(root, filmUnit("tide"));
  const id = "final-1-0a1b2c3d";
  const pending = join(dir, ".cache/media/cut-journal", `${id}.json`);
  mkdirSync(join(dir, ".cache/media/cut-journal"), { recursive: true });
  writeFileSync(pending, JSON.stringify({ renderId: id, frames: 12, cutRevision: 1, actor: "pi", correlationId: "step" }));
  rmSync(join(dir, "settings.yaml"), { force: true });
  symlinkSync(pending, join(dir, "settings.yaml"));
  const lines = () => (existsSync(join(dir, "journal/events.jsonl")) ? readFileSync(join(dir, "journal/events.jsonl"), "utf-8").split("\n").filter((line) => line.includes(id)).length : 0);
  const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test" }, () => settleRenderJournal(dir));
  expect([await as("agent"), await as("agent"), lines(), existsSync(pending)]).toEqual([[], [], 0, true]);
  expect([await as("human"), await as("human"), lines(), existsSync(pending)]).toEqual([[id], [], 1, false]);
});

it("no tool of the agent's takes away a cut that has a record, nor puts another file in its place; a person's may", async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "film-doors-")));
  createFilm(root, { slug: "tide", title: "Tide" });
  const ref = filmUnit("tide");
  const cut = cutPath(root, ref);
  editCut(root, ref, [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#000000" }, duration: 4 } }]);
  const was = readFileSync(cut, "utf-8");
  const made = join(unitDir(root, ref), "made.json");
  writeFileSync(made, "{}");
  const as = (by: "agent" | "human", work: () => void) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));
  for (const work of [() => takeAway(cut), () => putMade(made, cut)]) await expect(as("agent", work)).rejects.toMatchObject({ code: "operator" });
  expect(readFileSync(cut, "utf-8")).toBe(was);
  await as("human", () => takeAway(cut));
  expect(readCut(root, ref)).toMatchObject({ exists: false, outside: { hash: null, held: false, recorded: { revision: 1 } } });
});
