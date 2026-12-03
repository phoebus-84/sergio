import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderMap } from "../gen-map.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

test("the code map names every workspace and every skill set", () => {
  const map = renderMap(ROOT);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));
  for (const workspace of pkg.workspaces) assert.ok(map.includes(`\`${workspace}/\``), `${workspace} is missing`);
  const config = JSON.parse(readFileSync(join(ROOT, "compose.config.json"), "utf-8"));
  for (const set of Object.values(config.skillSets)) assert.ok(map.includes(`\`${set.path}/\``), `${set.path} is missing`);
});

test("docs/map.md is the map of this checkout", () => {
  assert.equal(readFileSync(join(ROOT, "docs", "map.md"), "utf-8"), renderMap(ROOT));
});
