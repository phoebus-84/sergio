// ---------------------------------------------------------------------------
// What the producer may not edit by hand: Sergio's own code, and research's records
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

/**
 * The records of research, at any level of a library (ADR-0095): whether a
 * picture may be used, what a source is, and what such a record said before.
 * The studio's tools write them; whether a picture is free is a person's.
 */
const RESEARCH_RECORDS = ["references/*.reference.json", "research/sources/*.json", ".revisions/references/**"];

/**
 * The records of what each file of an episode's sections was made from
 * (ADR-0117), and what is kept of an episode's renders for the next ones: the
 * engine alone writes them.
 */
const SECTION_RECORDS = [".cut/sections/**", ".cache/remotion/**", ".cache/remotion-sections/**"];

/** Where a person says whose decisions count (ADR-0127): of a channel, a film and the library. A person's alone to write. */
const PEOPLE = [".people/**"];

/** Permission rules that keep the host's own edit tools off research's records, off the sections' and off who decides. A shell is not held by them. */
export function recordDenials(library) {
  return [...RESEARCH_RECORDS, ...SECTION_RECORDS, ...PEOPLE].map((record) => `Edit(/${library}/**/${record})`);
}

const RECORD = new RegExp(`(^|/)(${RESEARCH_RECORDS.map((record) => record.replace(/\./g, "\\.").replace(/\*\*/g, ".+").replace(/(^|[^.])\*/g, "$1[^/]*")).join("|")})$`, "i");

/** Whether a path relative to a library is one of those records: the same rule, for a host that asks before it writes. */
export function isResearchRecord(path) {
  return RECORD.test(path.replaceAll("\\", "/"));
}

/** Whether a path relative to a library is one of the records of an episode's sections, or of what is kept of its renders. */
export function isSectionRecord(path) {
  return /(^|\/)(\.cut\/sections|\.cache\/remotion(-sections)?)\/./i.test(path.replaceAll("\\", "/"));
}

/** Whether a path relative to a library is one of the files that say whose decisions count. */
export function isPeopleFile(path) {
  return /(^|\/)\.people(\/|$)/i.test(path.replaceAll("\\", "/"));
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
