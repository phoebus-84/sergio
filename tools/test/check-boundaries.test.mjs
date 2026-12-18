import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { findViolations } from "../check-boundaries.mjs";
import { expandWorkspaces } from "../workspaces.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** A checkout with one package, one studio workspace and the integrations/* pattern. */
function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  const all = {
    "package.json": { workspaces: ["packages/tool", "studio/agent", "integrations/*"] },
    "packages/tool/package.json": { name: "@av/tool" },
    "packages/tool/src/index.ts": "export const tool = 1;\n",
    "studio/agent/package.json": { name: "@studio/agent" },
    "studio/agent/src/host.ts": 'import { thing } from "@integration/thing";\n',
    "integrations/thing/package.json": { name: "@integration/thing", dependencies: { "@av/integration": "workspace:*", "@av/tool": "workspace:*" } },
    "integrations/thing/src/index.ts": 'import { tool } from "@av/tool";\nimport { join } from "node:path";\nimport { Type } from "typebox";\nimport { helper } from "./helper.js";\nexport default { tool, join, Type, helper };\n',
    "integrations/thing/src/helper.ts": "export const helper = 1;\n",
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

function violations(files = {}) {
  const root = checkout(files);
  try {
    return findViolations(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("this checkout keeps its lines", () => {
  assert.deepEqual(findViolations(ROOT), []);
});

test("an integration that imports @av/*, a third party, node and its own files is within its line", () => {
  assert.deepEqual(violations(), []);
});

test("an integration that imports the studio is caught, in its code and in its tests", () => {
  const found = violations({
    "integrations/thing/src/spend.ts": 'import { paidCall } from "@studio/agent/src/spend.js";\n',
    "integrations/thing/test/thing.test.ts": 'const layout = await import("@studio/contracts/src/layout.mjs");\n',
  });
  assert.equal(found.length, 2);
  assert.match(found[0], /integrations\/thing\/src\/spend\.ts imports the studio \(@studio\/agent\/src\/spend\.js\)/);
  assert.match(found[1], /integrations\/thing\/test\/thing\.test\.ts imports the studio/);
});

test("an integration that reaches out of its folder by relative path is caught", () => {
  const found = violations({ "integrations/thing/src/guard.ts": 'export { guardPath } from "../../../studio/agent/src/trust-guards.js";\n' });
  assert.equal(found.length, 1);
  assert.match(found[0], /imports \.\.\/\.\.\/\.\.\/studio\/agent\/src\/trust-guards\.js, outside its integration/);
});

test("an integration that imports or depends on another integration, or on the studio, is caught", () => {
  const found = violations({
    "integrations/other/package.json": { name: "@integration/other", dependencies: { "@studio/contracts": "workspace:*", "@integration/thing": "workspace:*" } },
    "integrations/other/src/index.ts": 'import thing from "@integration/thing";\nexport default thing;\n',
  });
  assert.deepEqual(found.map((p) => p.split(" — ")[0]), [
    "integrations/other/package.json depends on @studio/contracts",
    "integrations/other/package.json depends on @integration/thing",
    "integrations/other/src/index.ts imports another integration (@integration/thing)",
  ]);
});

test("a dependency whose value reaches into the repository is caught, whatever its name", () => {
  const found = violations({
    "integrations/thing/package.json": { name: "@integration/thing", dependencies: {
      "@av/tool": "workspace:*",
      agent: "file:../../studio/agent",
      linked: "link:../../studio/agent",
      g: "workspace:@integration/graphics",
      contracts: "npm:@studio/contracts@*",
      "@av/fine": "npm:@av/tool@*",
    } },
  });
  assert.deepEqual(found.map((p) => p.split(" — ")[0]), [
    "integrations/thing/package.json depends on agent (file:../../studio/agent)",
    "integrations/thing/package.json depends on linked (link:../../studio/agent)",
    "integrations/thing/package.json depends on g (workspace:@integration/graphics)",
    "integrations/thing/package.json depends on contracts (npm:@studio/contracts@*)",
  ]);
});

test("every other way an integration could reach the studio is caught", () => {
  const cases = {
    "absolute.ts": 'import x from "/home/someone/sergio/studio/agent/src/spend.js";\n',
    "file-url.ts": 'import x from "file:///home/someone/sergio/studio/agent/src/spend.js";\n',
    "template.ts": "const m = await import(`@studio/${'agent'}`);\n",
    "variable.ts": "const name = '@studio/agent'; const m = await import(name);\n",
    "create-require.ts": 'import { createRequire } from "node:module";\nconst r = createRequire(import.meta.url);\nr("@studio/agent");\n',
    "require-variable.cjs": "const n = '@studio/agent'; module.exports = require(n);\n",
    "subpath.ts": 'import x from "@av/integration/../../studio/agent/src/spend.js";\n',
    "view.jsx": 'import x from "@studio/agent";\n',
    "mod.mjs": 'export { x } from "@studio/agent";\n',
    "mod.cjs": 'module.exports = require("@studio/agent");\n',
    "mod.mts": 'import x = require("@studio/agent");\n',
    "mod.cts": 'import "@studio/agent";\n',
    "refs.ts": '/// <reference path="../../../studio/agent/src/spend.ts" />\n/// <reference types="@studio/contracts" />\nexport {};\n',
    "harness.ts": 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\nexport type A = ExtensionAPI;\n',
  };
  const found = violations(Object.fromEntries(Object.entries(cases).map(([file, text]) => [`integrations/thing/src/${file}`, text])));
  for (const file of Object.keys(cases)) {
    assert.ok(found.some((p) => p.startsWith(`integrations/thing/src/${file} `)), `${file} was not caught:\n${found.join("\n")}`);
  }
});

test("a package that imports the studio is still caught", () => {
  const found = violations({ "packages/tool/src/bad.ts": 'import { x } from "@studio/contracts";\n' });
  assert.equal(found.length, 1);
  assert.match(found[0], /packages\/tool\/src\/bad\.ts imports @studio\/contracts/);
});

test("a workspace pattern stands for the folders under it that have a package.json, in name order", () => {
  const root = checkout({ "integrations/alpha/package.json": { name: "@integration/alpha" }, "integrations/notes/README.md": "not a workspace" });
  try {
    assert.deepEqual(expandWorkspaces(root, ["packages/tool", "integrations/*", "missing/*"]), ["packages/tool", "integrations/alpha", "integrations/thing"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
