// ---------------------------------------------------------------------------
// What the producer may not edit: Sergio's own code
// ---------------------------------------------------------------------------
// Claude Code permission rules, used by `sergio init` for a studio folder's
// settings and by the gateway for the Claude sessions it starts (which read
// no settings file). Plain JavaScript, so bin/sergio runs it without a build;
// code-denials.d.mts gives TypeScript its type.
// ---------------------------------------------------------------------------

import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

function inside(child, parent) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Permission rules that keep the producer from editing Sergio: the whole
 * checkout, or, when the studio's library lives inside it, everything in it
 * but the library — each entry beside the library and beside every folder
 * that holds it, tracked or not (node_modules, .env, .git), as it is on disk
 * when init runs. `//` makes a rule's path absolute.
 */
export function codeDenials(root, library) {
  // An Edit rule covers every tool that writes a file; a path-scoped Write rule matches nothing.
  const rules = (path) => [`Edit(/${path})`];
  if (!inside(library, root) || library === root) return rules(`${root}/**`);
  const around = (dir) =>
    readdirSync(dir).sort().flatMap((name) => {
      const path = join(dir, name);
      if (path === library) return [];
      if (inside(library, path)) return around(path);
      return rules(isDirectory(path) ? `${path}/**` : path);
    });
  return around(root);
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
