// An address is read from the environment in one place, @av/start-environment,
// which says whether it is the person's (ADR-0114). This reads the engine's
// source and fails when a file reads one by itself: a new provider's address
// goes through `ownAddress`, or is named in OPEN_ADDRESSES, with nothing
// secret sent to it.

import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { FILE_NAMES, isAddress, mayBeInAFile, OPEN_ADDRESSES } from "../../packages/start-environment/src/index.mjs";
import { ENV_FILE_KEY_NAMES, PROVIDER_KEY_NAMES } from "../../studio/contracts/src/provider-keys.mjs";
import { listWorkspaces } from "../workspaces.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const SKIP = new Set(["node_modules", "dist", "test", "tests", "bindings", "build", ".svelte-kit", "docs", "public", "static"]);

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|mts|mjs|js|cjs|tsx)$/.test(entry.name)) yield path;
  }
}

/** The names a source reads from an environment: `env.X`, `env["X"]`, `env?.X`, `{ X } = process.env`, and by a constant that holds one. */
export function namesRead(text) {
  const names = new Set();
  for (const [, name] of text.matchAll(/\benv\??\.\s*([A-Za-z_]\w*)/g)) names.add(name);
  for (const [, name] of text.matchAll(/\benv(?:\?\.)?\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]/g)) names.add(name);
  for (const [, list] of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:process\.)?env\b/g)) for (const [name] of list.matchAll(/[A-Za-z_]\w*/g)) names.add(name);
  for (const [, constant] of text.matchAll(/\benv(?:\?\.)?\[\s*([A-Z][A-Z0-9_]*)\s*\]/g)) {
    const value = new RegExp(`\\b${constant}\\s*=\\s*["'\`]([A-Za-z_]\\w*)["'\`]`).exec(text)?.[1];
    names.add(value ?? constant);
  }
  return names;
}

/** Reads that send nothing there, each with why. */
const ALLOWED = {
  "studio/agent/src/location-tools.ts": { BASE_URL_ENV: "handed to the Atlas client, which reads it through ownAddress; atlasClientEnv has held it before" },
  "studio/agent/src/comfyui-speech.ts": { COMFYUI_URL_ENV: "AVG_COMFYUI_URL, an open address" },
};

test("no source of the engine reads by itself an address a credential may be sent to", () => {
  const found = [];
  const used = new Set();
  for (const dir of listWorkspaces(ROOT)) {
    if (dir === "packages/start-environment" || dir === "studio/web") continue; // the place itself; the browser's, which has no environment
    for (const file of sources(join(ROOT, dir))) {
      const path = relative(ROOT, file).split("\\").join("/");
      for (const name of namesRead(readFileSync(file, "utf-8"))) {
        if (!isAddress(name)) continue;
        if (ALLOWED[path]?.[name]) used.add(`${path} ${name}`);
        else found.push(`${path} reads ${name}`);
      }
    }
  }
  assert.deepEqual(found, [], "read it with ownAddress (@av/start-environment)");
  assert.deepEqual([...used].sort(), Object.entries(ALLOWED).flatMap(([path, names]) => Object.keys(names).map((name) => `${path} ${name}`)).sort(), "each one allowed is still read there");
});

test("it sees a name however it is read, and lets an address nothing secret is sent to be", () => {
  const seen = (text) => [...namesRead(text)].filter(isAddress);
  for (const text of ["process.env.NEW_API_BASE_URL", "env?.NEW_API_BASE_URL", "env['NEW_API_BASE_URL']", "const { NEW_API_BASE_URL } = process.env", "const NAME = 'NEW_API_BASE_URL'; env[NAME]"]) assert.deepEqual(seen(text), ["NEW_API_BASE_URL"], text);
  for (const name of OPEN_ADDRESSES) assert.deepEqual(seen(`process.env.${name}`), []);
});

test("a .env may name every key the engine reads, and no address; the README's table is the package's own", () => {
  for (const name of [...PROVIDER_KEY_NAMES, ...ENV_FILE_KEY_NAMES]) assert.ok(mayBeInAFile(name), name);
  for (const [name] of FILE_NAMES) {
    assert.ok(!isAddress(name) && !OPEN_ADDRESSES.includes(name), `${name} is an address`);
    assert.ok(!/(PATH|HOME|DIR|ROOT|BIN|COMMAND|SHELL|SSH|FILE|OPTIONS|PRELOAD|PROXY|CERT|_CA_?)/.test(name), `${name} chooses a program, a folder or a way`);
  }
  const readme = readFileSync(join(ROOT, "packages", "start-environment", "README.md"), "utf-8");
  const rows = FILE_NAMES.map(([name, what]) => `| \`${name}\` | ${what} |`).join("\n");
  assert.ok(readme.includes(`| Name | What it is |\n|---|---|\n${rows}\n\n`), `the README's table is to be:\n${rows}`);
});
