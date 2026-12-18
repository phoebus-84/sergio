#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Enforces the lines between the workspaces:
//
//   packages/* may NOT depend on studio/*.
//
// A package that imports the studio's contracts, runtime or agent is not a
// tool any more — it is a piece of this product wearing a tool's name. The
// integration between a reusable package and the studio belongs on the studio
// side of the line (studio/agent), never inside the package.
//
//   integrations/* may depend on packages/* (@av/*) and nothing else of this
//   repository (ADR-0074).
//
// An integration is handed the studio's services (@av/integration); it never
// imports them. So it imports no @studio/*, no other integration, and no file
// outside its own folder by relative path; its tests are held to it too. It
// also refuses what cannot be read here: an import() or require() of anything
// but one string literal, createRequire, an absolute path, a dependency whose
// value points into the repository (file:, link:, workspace:<name>, npm:<alias>),
// and the harness (@earendil-works/*), which the interface keeps out.
//
// This is a lint against mistakes, not a sandbox: code that means to reach the
// studio can (by reading a file, by eval); the operator's approval of what is
// loaded (ADR-0074, step 2) is the guard against that.
//
// Also checks that nothing reaches across a package boundary by relative path
// (../../other-package/src/...), which is how the previous polyrepo layout
// coupled modules while claiming they were independent.
//
//   node tools/check-boundaries.mjs [--root=<checkout>]
// ---------------------------------------------------------------------------

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { listWorkspaces } from "./workspaces.mjs";

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|svelte)$/;
const SKIP = new Set(["node_modules", ".git", "dist", ".svelte-kit", ".venv", "models", ".beads", "test", "tests", "__tests__"]);
const SKIP_IN_INTEGRATION = new Set(["node_modules", ".git", "dist"]);

function* sources(dir, skip = SKIP) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full, skip);
    else if (SOURCE.test(entry.name)) yield full;
  }
}

const STUDIO_IMPORT = /from\s+["'](@studio\/[^"']+)["']|require\(\s*["'](@studio\/[^"']+)["']\s*\)/g;
const ESCAPING_RELATIVE = /["'](\.\.\/\.\.\/[^"']*\/src\/[^"']+)["']/g;
/** Every module specifier: `from "x"`, `import "x"`, `import("x")`, `require("x")`, `/// <reference path|types="x">`. */
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|\/\/\/\s*<reference\s+(?:path|types)\s*=\s*)["']([^"']+)["']/g;
/** `import(` or `require(` whose argument is not one plain string literal: what it loads cannot be read here. */
const DYNAMIC = /\b(import|require)\s*\(\s*(?!["'][^"'`$]*["']\s*\))/g;
/** A dependency's value that names something on disk, not a published version. */
const LOCAL_VALUE = /^(file|link|portal):/;

/** Why an integration named `own` may not import `specifier`; null when it may. */
function integrationRefuses(specifier, own) {
  if (specifier.startsWith("@studio/")) return "imports the studio";
  if (specifier.startsWith("@earendil-works/")) return "imports the harness";
  if (specifier.startsWith("@integration/") && specifier !== own && !specifier.startsWith(`${own}/`)) return "imports another integration";
  if (specifier.split("/").includes("..")) return "climbs out of a package by its path";
  if (/^(\/|\\|[A-Za-z]:[\\/]|file:)/.test(specifier)) return "imports by absolute path";
  return null;
}

/** Why an integration may not have this dependency; null when it may. */
function dependencyRefuses(name, value, own) {
  if (integrationRefuses(name, own)) return name;
  const text = String(value);
  if (LOCAL_VALUE.test(text)) return `${name} (${text})`;
  if (text.startsWith("workspace:")) {
    const target = text.slice("workspace:".length);
    if (/^[@a-z]/i.test(target) && !target.startsWith("@av/")) return `${name} (${text})`;
  }
  if (text.startsWith("npm:")) {
    const target = text.slice("npm:".length).replace(/(?<=.)@[^@/]*$/, "");
    if (integrationRefuses(target, own)) return `${name} (${text})`;
  }
  return null;
}

/** Every crossing of a line in the checkout at `root`; empty when there is none. */
export function findViolations(root) {
  const workspaces = listWorkspaces(root);
  const problems = [];
  const manifest = (ws) => {
    const path = join(root, ws, "package.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : null;
  };

  // ── 1. Declared dependencies ──────────────────────────────────────────────

  for (const ws of workspaces) {
    const isPackage = ws.startsWith("packages/");
    const isIntegration = ws.startsWith("integrations/");
    const pkg = isPackage || isIntegration ? manifest(ws) : null;
    if (!pkg) continue;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    for (const dep of Object.keys(deps)) {
      if (isPackage && dep.startsWith("@studio/")) {
        problems.push(`${ws}/package.json depends on ${dep} — packages/ must not depend on studio/`);
      }
      const refused = isIntegration ? dependencyRefuses(dep, deps[dep], pkg.name) : null;
      if (refused) {
        problems.push(`${ws}/package.json depends on ${refused} — an integration depends on nothing else of this repository than @av/* (ADR-0074)`);
      }
    }
  }

  // ── 2. Source imports ─────────────────────────────────────────────────────

  for (const ws of workspaces) {
    const isPackage = ws.startsWith("packages/");
    const isIntegration = ws.startsWith("integrations/");
    const wsDir = join(root, ws);
    const own = isIntegration ? manifest(ws)?.name : undefined;
    for (const file of sources(wsDir, isIntegration ? SKIP_IN_INTEGRATION : SKIP)) {
      const text = readFileSync(file, "utf-8");
      const label = relative(root, file).split(sep).join("/");

      if (isIntegration) {
        for (const m of text.matchAll(DYNAMIC)) {
          problems.push(`${label} calls ${m[1]}() with what is not one string literal — what an integration loads must be readable (ADR-0074)`);
        }
        if (/\bcreateRequire\b/.test(text)) {
          problems.push(`${label} uses createRequire — an integration loads what it imports by name (ADR-0074)`);
        }
        for (const m of text.matchAll(SPECIFIER)) {
          const specifier = m[1];
          if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
            const target = relative(wsDir, resolve(dirname(file), specifier));
            if (target === ".." || target.startsWith(`..${sep}`)) {
              problems.push(`${label} imports ${specifier}, outside its integration — an integration is handed the studio's services, it never imports them (ADR-0074)`);
            }
            continue;
          }
          const why = integrationRefuses(specifier, own);
          if (why) problems.push(`${label} ${why} (${specifier}) — an integration is handed the studio's services, it never imports them (ADR-0074)`);
        }
        continue;
      }

      if (isPackage) {
        for (const m of text.matchAll(STUDIO_IMPORT)) {
          problems.push(`${label} imports ${m[1] ?? m[2]} — packages/ must not depend on studio/`);
        }
      }

      for (const m of text.matchAll(ESCAPING_RELATIVE)) {
        problems.push(
          `${label} reaches into another workspace by relative path (${m[1]}) — import the package instead`,
        );
      }
    }
  }

  return problems;
}

const direct = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const rootArg = process.argv.find((a) => a.startsWith("--root="));
  const root = rootArg ? resolve(rootArg.slice("--root=".length)) : resolve(import.meta.dirname, "..");
  const problems = findViolations(root);
  if (problems.length) {
    console.error(`✗ ${problems.length} boundary violation(s):\n`);
    for (const p of problems) console.error(`  ${p}`);
    console.error(
      "\npackages/* are meant to be usable without the studio, and integrations/* are\n" +
        "handed the studio's services rather than importing them. Studio glue\n" +
        "belongs in studio/agent.",
    );
    process.exit(1);
  }
  console.log("✓ packages/ does not depend on studio/, integrations/ depend on nothing of this repository but @av/*, and no workspace reaches across by relative path.");
}
