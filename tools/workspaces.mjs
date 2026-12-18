// ---------------------------------------------------------------------------
// The workspaces of a checkout, as the package manager reads them.
// ---------------------------------------------------------------------------
// The root package.json lists most workspaces by path, and one pattern:
// `integrations/*`, so that an integration is a folder and nothing else
// (ADR-0074). A pattern is a folder followed by `/*`; it stands for every
// folder under it with a package.json, in name order. Every script that walks
// the workspaces reads them here rather than from the list.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The `workspaces` of `<root>/package.json`, patterns expanded. */
export function listWorkspaces(root) {
  const { workspaces = [] } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
  return expandWorkspaces(root, workspaces);
}

/** A list of workspaces with `<folder>/*` patterns replaced by the folders they match. */
export function expandWorkspaces(root, workspaces) {
  return workspaces.flatMap((workspace) => {
    if (!workspace.endsWith("/*")) return [workspace];
    const parent = workspace.slice(0, -2);
    let entries;
    try {
      entries = readdirSync(join(root, parent), { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isDirectory() && existsSync(join(root, parent, entry.name, "package.json")))
      .map((entry) => `${parent}/${entry.name}`)
      .sort();
  });
}
