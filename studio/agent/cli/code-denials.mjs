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
 * What the engine keeps of a unit's cut and of its renders, and nobody else
 * writes: all of `.cut/` (the history, what each section of an episode was made
 * from, the pieces the renders are made from, ADR-0116, ADR-0117), the lock of
 * who writes the cut, the record of it, what is in `.cache/media/`, and what an episode's renders keep for the next ones.
 * And its locks, among them the mark that says that what is kept is the engine's.
 */
const SECTION_RECORDS = [".cut/**", ".cache/media/**", "artifacts/cut.json.lock", "artifacts/cut-record.json", ".cache/remotion/**", ".cache/remotion-sections/**", ".locks/**"];

/** A unit's journal: what its stages' state, its takes and its signed decisions are read from. */
const JOURNAL = "journal/events.jsonl";
/** Where a person says whose decisions count (ADR-0127): of a channel, a film and the library. A person's alone to write. */
const PEOPLE = ".people/**";

/** Permission rules that keep the host's own edit tools off research's records, off what the engine keeps of cuts and renders, off its locks, off a unit's journal and off who decides. A shell is not held by them. */
export function recordDenials(library) {
  return [...RESEARCH_RECORDS, ...SECTION_RECORDS, JOURNAL, PEOPLE].map((record) => `Edit(/${library}/**/${record})`);
}

const RECORD = new RegExp(`(^|/)(${RESEARCH_RECORDS.map((record) => record.replace(/\./g, "\\.").replace(/\*\*/g, ".+").replace(/(^|[^.])\*/g, "$1[^/]*")).join("|")})$`, "i");

/** Whether a path relative to a library is one of those records: the same rule, for a host that asks before it writes. */
export function isResearchRecord(path) {
  return RECORD.test(path.replaceAll("\\", "/"));
}

/** Whether a path relative to a library is something the engine keeps of a cut, of an episode's sections or of a render, or one of its locks. */
export function isSectionRecord(path) {
  return /(^|\/)((\.cut|\.cache\/media|\.cache\/remotion(-sections)?|\.locks)\/.|artifacts\/(cut\.json\.lock|cut-record\.json)$)/i.test(path.replaceAll("\\", "/"));
}

/** Whether a path relative to a library is a unit's journal. */
export function isJournal(path) {
  return /(^|\/)journal\/events\.jsonl$/i.test(path.replaceAll("\\", "/"));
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
