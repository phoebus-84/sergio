// What a change of a settings.yaml does to what a person alone says in it: the
// mode (ADR-0073) and the budget (ADR-0115), by the texts that are read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { modeInForce, settingsChange } from "../src/settings-said.mjs";

const FREE = "agent:\n  mode: free\n";
const GUARDED = "agent:\n  mode: guarded\n";

test("the mode is the nearest file's that says one, and guarded where none does or it cannot be told", () => {
  for (const [texts, mode] of [
    [[null, null], "guarded"], [[null, FREE], "free"], [["# none\n", FREE], "free"], [["sheet: {}\n", FREE], "free"],
    [[GUARDED, FREE], "guarded"], [["agent: [\n", FREE], "guarded"], [["agent:\n  mode: odd\n", FREE], "guarded"],
  ]) assert.equal(modeInForce(texts, parse), mode, JSON.stringify(texts));
});

test("a change is told by what is in force, before and after", () => {
  const change = (was, now, where) => settingsChange("chan/settings.yaml", was, now, where, parse);
  for (const [was, now, where] of [
    [null, GUARDED], [GUARDED, null], ["sheet: { columns: 4 }\n", "sheet: { columns: 5 }\n"], [null, "sheet: { approval: auto }\n"],
    [null, FREE, { above: [FREE] }], [FREE, null, { above: [FREE] }], [null, FREE, { says: false }],
  ]) assert.equal(change(was, now, where), null, JSON.stringify([was, now, where]));
  for (const [was, now, where, from, to] of [
    [null, FREE, {}, "guarded", "free"], [FREE, GUARDED, {}, "free", "guarded"], [FREE, null, {}, "free", "guarded"],
    [null, GUARDED, { above: [FREE] }, "free", "guarded"], [GUARDED, null, { above: [FREE] }, "guarded", "free"],
  ]) assert.match(change(was, now, where), new RegExp(`^chan/settings\\.yaml would change the operator's agent\\.mode from ${from} to ${to} \\(ADR-0073\\)`));
  for (const [was, now] of [[null, "budget: 3\n"], ["budget: 3\n", null], [null, undefined], [null, "sheet: [\n"]]) assert.match(change(was, now), /budget/);
});

test("with no reader of YAML nothing that says something is the agent's to write", () => {
  for (const now of [FREE, "sheet: {}\n"]) assert.notEqual(settingsChange("x", null, now, {}, undefined), null);
  assert.equal(settingsChange("x", null, "# none\n", {}, undefined), null);
});
