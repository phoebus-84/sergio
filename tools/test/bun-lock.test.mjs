// bun.lock, the one lock of the repository (ADR-0031), says what each
// workspace's manifest says. `bun install --frozen-lockfile`, which every
// check of a pull request runs, installs all the same from a lock that has an
// older version of a workspace: what it does not see is held here.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listWorkspaces } from "../workspaces.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf-8"));
/** bun's lock is JSON but for a comma after the last of a list; none is inside a text of it that a bracket follows. */
const lock = JSON.parse(readFileSync(join(ROOT, "bun.lock"), "utf-8").replace(/,(\s*[}\]])/g, "$1"));

const LISTS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** What the lock keeps of a manifest; the root's version is not in it. */
const kept = (from, { version }) => ({
  name: from.name,
  ...(version ? { version: from.version } : {}),
  ...Object.fromEntries(LISTS.map((list) => [list, from[list] ?? {}])),
});

test("bun.lock has each workspace as its package.json has it", () => {
  const folders = ["", ...listWorkspaces(ROOT)];
  assert.deepEqual(Object.keys(lock.workspaces).sort(), [...folders].sort(), "run `bun install` and commit bun.lock");
  for (const folder of folders) {
    const version = folder !== "";
    assert.deepEqual(
      kept(lock.workspaces[folder], { version }), kept(json(join(folder, "package.json")), { version }),
      `bun.lock is behind ${join(folder, "package.json")}: run \`bun install\` and commit bun.lock`,
    );
  }
});

test("bun.lock is the only lock", () => {
  for (const folder of ["", ...listWorkspaces(ROOT)]) {
    for (const name of ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", ...(folder ? ["bun.lock"] : [])]) assert.ok(!existsSync(join(ROOT, folder, name)), join(folder, name));
  }
});
