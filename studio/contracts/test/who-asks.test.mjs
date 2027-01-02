// ---------------------------------------------------------------------------
// Whoever changes a level's files for the agent asks who decides (ADR-0136, ADR-0141)
// ---------------------------------------------------------------------------
// Told by the source, as level-files-readers.test.mjs does of who reads: each
// function of the history that judges a change asks it, or is here with why not;
// and each module that changes files on the disk by itself is here, with who asks.
// A new one joins the list, or asks.
// ---------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const SRC = new URL("../src/", import.meta.url);
const codeOf = (name) => readFileSync(new URL(name, SRC), "utf-8").split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join("\n");

/** The functions of the history that judge a change, each with what asks. */
const JUDGES = {
  writeOnce: "askWhoDecides", restoreOnce: "askWhoDecides", deleteOnce: "askWhoDecides", judgedStep: "askWhoDecides", moveAsked: "askWhoDecides",
  makeFolderOnce: "allow: a route's, which asks it itself; a tool makes a folder by guarded-write.mjs",
};
test("each function of the history that judges a change asks who decides, or is known with what does", () => {
  const found = {};
  for (const [, name, body] of codeOf("file-history.mjs").matchAll(/^(?:export )?(?:async )?function (\w+)([\s\S]*?)(?=^(?:export )?(?:async )?function |^(?:export )?const |(?![\s\S]))/gm)) {
    if (name !== "judged" && /\bjudged\(history/.test(body)) found[name] = /\baskWhoDecides\(/.test(body) ? "askWhoDecides" : "allow";
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(JUDGES).map(([name, what]) => [name, what.split(":")[0]])));
});

/** What the tools write by, each with how all that one call changes is asked of together. */
const WRITERS = {
  putFile: "one file", putCopy: "one file", placeAsked: "one file", takeAway: "one file", makeFolder: "a folder with nothing in it", takeFolder: "the folder that goes, as one",
  putFiles: "askTogether", putMade: "askTogether", moveFolder: "askTogether",
};
test("each function that the tools write by asks of all it changes together", () => {
  const found = {};
  for (const [, name, body] of codeOf("guarded-write.mjs").matchAll(/^export function (\w+)([\s\S]*?)(?=^(?:export )?(?:async )?function |^(?:export )?(?:const|class) |(?![\s\S]))/gm)) {
    if (/\baskTheDoors\(/.test(body)) found[name] = /\baskTogether\(/.test(body);
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(WRITERS).map(([name, how]) => [name, how === "askTogether"])));
});

/** The modules that change files on the disk by themselves. */
const CHANGE = {
  "file-history.mjs": "its functions, above", "guarded-write.mjs": "asks the doors, which ask",
  // What the engine keeps for itself, which no tool names.
  "cache-mark.mjs": "the mark of its caches", "engine-folder-now.mjs": "a folder of its own", "engine-folder.mjs": "the same", "file-locks.mjs": "its locks", "lock-file.mjs": "the same", "ledger-lock.mjs": "the same",
  "file-place.mjs": "a probe of how the disk folds names", "file-revisions-now.mjs": "what is kept of a file", "file-revisions.mjs": "the same", "journal.mjs": "a journal's folder", "journal-aside.mjs": "a unit's full journal, kept under another name: a person asks it, and no tool does", "level-journal.mjs": "the same",
  "library-moves.mjs": "the count of what moved", "move-at-once.mjs": "the same", "older-spend.mjs": "the ledger", "recovered.mjs": "what could not be put in place, in its cache", "step-record.mjs": "a step written down", "turn-files.mjs": "what it knows of a turn",
  "unit-outputs.mjs": "where a step makes its files; what it puts in the unit goes by the history", "unit-space.mjs": "kept versions and caches, freed by a person",
  // The library's own, of no level.
  "model-pairings.mjs": "what is proven of models", "people.mjs": "whose decisions count, a person's",
  "regular-file.mjs": "a copy, for whoever asked",
};
test("each module that changes files on the disk by itself is known, with who asks", () => {
  const CHANGES = /\b(?:writeFile|rename|rm|unlink|copyFile|symlink|appendFile|mkdir|rmdir|link)(?:Sync)?\(/;
  // disk.mjs and its gate hand the calls on; guarded-names.mjs has a `link` of its own.
  const found = readdirSync(SRC).filter((name) => name.endsWith(".mjs") && !/^(disk|disk-gate|guarded-names)\.mjs$/.test(name) && /from "(?:node:fs(?:\/promises)?|\.\/disk\.mjs)"/.test(codeOf(name)) && CHANGES.test(codeOf(name)));
  assert.deepEqual(found.sort(), Object.keys(CHANGE).sort());
});
