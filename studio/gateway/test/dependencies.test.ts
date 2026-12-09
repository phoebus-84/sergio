/**
 * Every workspace the gateway's code imports is declared in its package.json.
 * An undeclared one still resolves while Bun hoists it to the root's
 * node_modules, and stops resolving the day it does not.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const GATEWAY = resolve(__dirname, "..");
// `from "…"`, `import "…"`, `import("…")`, `require("…")` and `createRequire(…)("…")`.
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*|\)\s*\(\s*)["']((?:@studio|@av)\/[^/"']+)/g;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) yield path;
  }
}

describe("the gateway's dependencies", () => {
  it("declare every workspace its code imports", () => {
    const manifest = JSON.parse(readFileSync(join(GATEWAY, "package.json"), "utf-8")) as { dependencies?: Record<string, string> };
    const declared = new Set(Object.keys(manifest.dependencies ?? {}));
    const imported = new Map<string, string>();
    for (const file of sources(join(GATEWAY, "src"))) {
      for (const [, name] of readFileSync(file, "utf-8").matchAll(SPECIFIER)) {
        if (!imported.has(name!)) imported.set(name!, file.slice(GATEWAY.length + 1));
      }
    }
    expect(imported.size).toBeGreaterThan(0);
    const undeclared = [...imported].filter(([name]) => !declared.has(name)).map(([name, file]) => `${name} (${file})`);
    expect(undeclared).toEqual([]);
  });
});
