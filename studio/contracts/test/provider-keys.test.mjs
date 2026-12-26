import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ARCHIVE_KEY_NAMES,
  ATLAS_KEY_NAME,
  CHECKABLE_PROVIDERS,
  ELEVENLABS_KEY_NAME,
  FAL_KEY_NAME,
  PROVIDER_KEYS,
  PROVIDER_KEY_NAMES,
} from "../src/provider-keys.mjs";

test("every key is named once, with its provider and what it is for", () => {
  assert.equal(new Set(PROVIDER_KEY_NAMES).size, PROVIDER_KEY_NAMES.length);
  for (const key of PROVIDER_KEYS) {
    assert.match(key.name, /^[A-Za-z][A-Za-z0-9_]*$/, key.name);
    assert.match(key.provider, /^[a-z][a-z0-9-]*$/, key.name);
    assert.ok(key.purpose.length > 10, key.name);
    assert.deepEqual(Object.keys(key).sort(), ["name", "provider", "purpose"], key.name);
  }
});

test("the names the agent's readers take from here are in the list", () => {
  for (const name of [...ARCHIVE_KEY_NAMES, FAL_KEY_NAME, ELEVENLABS_KEY_NAME, ATLAS_KEY_NAME]) {
    assert.ok(PROVIDER_KEY_NAMES.includes(name), name);
  }
});

test("only a provider of the list can be checked", () => {
  const providers = new Set(PROVIDER_KEYS.map((k) => k.provider));
  for (const provider of CHECKABLE_PROVIDERS) assert.ok(providers.has(provider), provider);
});

test("the list cannot be changed by a reader", () => {
  assert.throws(() => { PROVIDER_KEYS[0].name = "X"; });
  assert.throws(() => { ARCHIVE_KEY_NAMES.push("X"); });
});

test("a .env is read as the agent reads it: export, quotes, the last line, only the names asked", async () => {
  const { parseEnvFile, ENV_FILE_KEY_NAMES } = await import("../src/provider-keys.mjs");
  const values = parseEnvFile('# a comment\nexport FAL_KEY="a b"\nPEXELS_API_KEY=\'p\'\nPEXELS_API_KEY=q\nELEVENLABS_API_KEY=e\nOPENAI_API_KEY=o\nRunpod_Api_Key=r\n  WLT_API_KEY = w  \n', ENV_FILE_KEY_NAMES);
  assert.deepEqual([...values], [["FAL_KEY", "a b"], ["PEXELS_API_KEY", "q"], ["ELEVENLABS_API_KEY", "e"], ["Runpod_Api_Key", "r"], ["WLT_API_KEY", "w"]]);
  for (const name of ENV_FILE_KEY_NAMES) assert.ok(PROVIDER_KEY_NAMES.includes(name), name);
});

test("what a .env gives is taken beside the environment: not a key it has, set to nothing too, nor that key under its other name", async () => {
  const { besideEnvironment } = await import("../src/provider-keys.mjs");
  const file = new Map([["FAL_API_KEY", "f"], ["Runpod_Api_Key", "f"], ["RUNPOD_API_KEY", "f"], ["PEXELS_API_KEY", "f"], ["PIXABAY_API_KEY", "f"]]);
  assert.deepEqual([...besideEnvironment({}, file)], [...file]);
  assert.deepEqual([...besideEnvironment({ FAL_KEY: "e", RUNPOD_API_KEY: "e", PEXELS_API_KEY: "" }, file)], [["PIXABAY_API_KEY", "f"]]);
  // under the other name set to nothing: it is not held there
  assert.deepEqual([...besideEnvironment({ FAL_KEY: "" }, new Map([["FAL_API_KEY", "f"]]))], [["FAL_API_KEY", "f"]]);
});
