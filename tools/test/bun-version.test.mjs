// One Bun, wherever the repository names it. `packageManager` in package.json is
// the one the others follow: mise.toml installs it for who develops Sergio, the
// render engines download it (packages/render-worker/engine.env), the engine
// package is installed with it, and the installer and its page tell a person
// without mise which to have. Moving one and not the others gives two installs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf-8");
const { packageManager } = JSON.parse(read("package.json"));
const named = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
const pins = Object.fromEntries([...read("packages", "render-worker", "engine.env").matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((match) => [match[1], match[2].trim()]));

test("package.json names one Bun release", () => {
  assert.ok(named, `packageManager is ${packageManager}`);
});

test("mise.toml and the render engines install package.json's Bun", () => {
  assert.equal(/^bun = "(.+)"$/m.exec(read("mise.toml"))?.[1], named, "mise.toml");
  assert.equal(pins.BUN_VERSION, named, "packages/render-worker/engine.env");
});

// The checksums cannot be asked of anybody here, but two archives are never the
// same bytes, and the checksums of one release are never another's.
test("the render engines' Bun has a checksum for each system's archive", () => {
  for (const name of ["BUN_SHA256", "BUN_WIN_SHA256"]) assert.match(pins[name] ?? "", /^[0-9a-f]{64}$/, name);
  assert.notEqual(pins.BUN_SHA256, pins.BUN_WIN_SHA256);
});

test("a workflow that names a Bun release names package.json's", () => {
  const folder = [".github", "workflows"];
  for (const file of readdirSync(join(ROOT, ...folder)).filter((name) => /\.ya?ml$/.test(name))) {
    for (const [, version] of read(...folder, file).matchAll(/^\s*bun-version:\s*["']?(\d[^"'\s#]*)/gm)) {
      assert.equal(version, named, file);
    }
  }
});

test("the installer and its page tell a person without mise the same Bun", () => {
  const minor = named.split(".").slice(0, 2).join(".");
  for (const path of [["install.sh"], ["docs", "install.md"]]) {
    const said = [...read(...path).matchAll(/\bBun (\d+(?:\.\d+)+)/g)].map((match) => match[1]);
    assert.ok(said.length > 0, `${path.join("/")} names a Bun`);
    for (const version of said) assert.ok(version === minor || version === named, `${path.join("/")} says Bun ${version}, package.json ${named}`);
  }
});
