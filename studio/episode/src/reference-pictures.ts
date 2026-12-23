// Pictures kept as a reference only (ADR-0095), looked for where an episode or
// a source would make one its own: among its assets, whatever record is beside
// them, and in the timeline its picture is rendered from.

import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { projectOf, referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import type { BuildProblem } from "./edit-timeline-builder.js";

/** What says a file is kept as a reference only, for one piece of work in a folder of the library: a project's, or a unit's. */
export function lookIn(dir: string): ReferenceLook {
  const at = projectOf(resolve(dir));
  return referenceLook(at?.root ?? dir, at?.project);
}

/** The same for all of a channel or a film, by its folder: whatever is in it yet. */
export const lookOf = (projectDir: string): ReferenceLook => referenceLook(dirname(resolve(projectDir)), basename(resolve(projectDir)));

/** The files under a workspace's `assets/` that are pictures kept as a reference only: each with why it is no asset. */
export function checkReferences(workspaceDir: string): { ok: boolean; problems: { path: string; message: string }[] } {
  const problems: { path: string; message: string }[] = [];
  const look = lookIn(workspaceDir);
  const walk = (folder: string): void => {
    if (!existsSync(join(workspaceDir, folder))) return;
    for (const entry of readdirSync(join(workspaceDir, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith(".")) continue;
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else {
        const kept = look.refusal(join(workspaceDir, path), entry.name);
        if (kept) problems.push({ path, message: kept });
      }
    }
  };
  walk("assets");
  return { ok: problems.length === 0, problems };
}

/** A string that can be a file's path: the timeline's captions and code are not looked for on the disk. */
const PATH = /^[^\0\n]{1,1024}\.[A-Za-z0-9]{2,5}$/;

/**
 * The files a timeline names that are pictures kept as a reference only,
 * wherever in it they are named: in the episode's folder, or in a root it
 * shares (its theme, what it pins).
 */
export function referencesInTimeline(episodeDir: string, sharedRoots: readonly string[], timeline: unknown): BuildProblem[] {
  const problems: BuildProblem[] = [];
  const look = lookIn(episodeDir);
  const roots = [episodeDir, ...sharedRoots].map((root) => resolve(root));
  const seen = new Set<string>();
  const visit = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      if (seen.has(value) || !PATH.test(value)) return;
      seen.add(value);
      for (const root of roots) {
        const file = resolve(root, value);
        const kept = file.startsWith(root + sep) ? look.refusal(file, value) : null;
        if (kept) return void problems.push({ code: "reference-only", path, message: kept });
      }
    } else if (Array.isArray(value)) value.forEach((item, i) => visit(item, `${path}[${i}]`));
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) visit(item, `${path}.${key}`);
  };
  visit(timeline, "$");
  return problems;
}
