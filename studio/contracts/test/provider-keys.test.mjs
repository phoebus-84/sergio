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
