import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findIntegrations, GENERATED, renderIntegrations } from "../gen-integrations.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

function checkout(integrations) {
  const root = mkdtempSync(join(tmpdir(), "gen-integrations-"));
  for (const [folder, pkg] of Object.entries(integrations)) {
    mkdirSync(join(root, "integrations", folder), { recursive: true });
    if (pkg) writeFileSync(join(root, "integrations", folder, "package.json"), JSON.stringify(pkg));
  }
  return root;
}

test("the generated list is the list of this checkout's integrations", () => {
  assert.equal(readFileSync(join(ROOT, GENERATED), "utf-8"), renderIntegrations(ROOT));
});

test("every folder under integrations/ is imported statically by its package name, in folder order", () => {
  const root = checkout({ "rented-render": { name: "@integration/rented-render", version: "0.1.0" }, archive: { name: "@integration/archive", version: "1.0.0" } });
  try {
    const text = renderIntegrations(root);
    assert.match(text, /import archiveIntegration from "@integration\/archive";\nimport rentedRenderIntegration from "@integration\/rented-render";/);
    assert.match(text, /export const INTEGRATIONS = \[archiveIntegration, rentedRenderIntegration\] as const;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no integrations folder is an empty list", () => {
  const root = mkdtempSync(join(tmpdir(), "gen-integrations-"));
  try {
    assert.deepEqual(findIntegrations(root), []);
    assert.match(renderIntegrations(root), /export const INTEGRATIONS = \[\] as const;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a folder with no package.json is not an integration, as it is no workspace (a node_modules left after a branch switch)", () => {
  const root = checkout({ leftover: null, kept: { name: "@integration/kept", version: "0.1.0" } });
  try {
    mkdirSync(join(root, "integrations", "leftover", "node_modules"));
    assert.deepEqual(findIntegrations(root).map((i) => i.id), ["kept"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a folder whose package is not @integration/<folder>, or has no semver, is refused, every problem at once", () => {
  const root = checkout({ thing: { name: "@av/thing", version: "1" }, Bad_Name: { name: "@integration/Bad_Name", version: "0.1.0" } });
  try {
    assert.throws(() => findIntegrations(root), (error) => {
      assert.match(error.message, /integrations\/Bad_Name: the folder's name is the integration's id/);
      assert.match(error.message, /integrations\/thing\/package\.json: name must be @integration\/thing/);
      assert.match(error.message, /integrations\/thing\/package\.json: version must be semver/);
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
