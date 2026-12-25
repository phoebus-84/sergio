// The line of a render that could not be journaled is written once: its file
// is asked for first (contracts doors.mjs), so that one which may not be taken
// away is not written again and again.

import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { createFilm, filmUnit, settleRenderJournal, unitDir } from "../src/index.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("a line whose file is where a person's settings are kept waits for a person, and is then written once", async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "film-doors-")));
  createFilm(root, { slug: "tide", title: "Tide" });
  const dir = unitDir(root, filmUnit("tide"));
  const pending = join(dir, "output", "final-1.journal-pending.json");
  mkdirSync(join(dir, "output"), { recursive: true });
  writeFileSync(pending, JSON.stringify({ type: "deliverable-current-changed", actor: "pi", episode: filmUnit("tide"), data: { renderId: "final-1" } }));
  rmSync(join(dir, "settings.yaml"), { force: true });
  symlinkSync(pending, join(dir, "settings.yaml"));
  const lines = () => (existsSync(join(dir, "journal/events.jsonl")) ? readFileSync(join(dir, "journal/events.jsonl"), "utf-8").split("\n").filter((line) => line.includes("final-1")).length : 0);
  const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test" }, () => settleRenderJournal(dir));
  expect([await as("agent"), await as("agent"), lines(), existsSync(pending)]).toEqual([[], [], 0, true]);
  expect([await as("human"), await as("human"), lines(), existsSync(pending)]).toEqual([["final-1"], [], 1, false]);
});
