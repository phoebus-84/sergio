// ---------------------------------------------------------------------------
// Under Pi: the producer's brief, and Sergio's code kept out of its reach
// ---------------------------------------------------------------------------
// A studio folder's Claude Code settings deny edits to the checkout, and the
// MCP server's instructions carry the producer's brief. Pi has neither a
// permission prompt nor server instructions, so the extension does both:
// it adds the brief to the system prompt and blocks Pi's own edit and write
// tools on files inside the checkout — but only when Pi runs outside it, or
// in a library kept inside it (the gateway starts Pi in an episode's folder).
// A session started anywhere else in the checkout is its developer's.
// The same two tools are kept off research's records in the library (ADR-0095),
// off what the engine keeps of cuts and renders and off its locks (ADR-0116,
// ADR-0117), off a unit's journal, and off who decides in a channel (ADR-0127).
//
// Bash is not parsed: the brief and the executive producer's skill say the
// code is not the producer's, and a defect goes to pva_report_issue.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isJournal, isPeopleFile, isResearchRecord, isSectionRecord } from "../cli/code-denials.mjs";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import { PRODUCER_BRIEF } from "./producer-brief.js";

const ROOT = realpathOr(fileURLToPath(new URL("../../../", import.meta.url)));

/** The real path, through links, of a file that may not exist yet (a write creates it). */
function realpathOr(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realpathOr(parent), basename(full));
  }
}

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The library a session in `cwd` writes to: AVG_LIBRARY_ROOT, else <cwd>/library. */
function libraryOf(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return realpathOr(resolve(cwd, env.AVG_LIBRARY_ROOT ?? "library"));
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * The file Pi's edit and write tools open for `path`, as Pi 1.4 resolves it
 * (resolveToCwd): unicode spaces made plain, a leading @ dropped, ~ expanded,
 * a file:// URL read as its path, then taken from `cwd`.
 */
export function piPath(path: string, cwd: string, home = homedir()): string {
  let normalized = path.replace(UNICODE_SPACES, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (normalized === "~") normalized = home;
  else if (normalized.startsWith("~/")) normalized = join(home, normalized.slice(2));
  else if (/^file:\/\//.test(normalized)) normalized = fileURLToPath(normalized);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}

/** The records of the engine these tools are kept off, by any spelling a disk may take for theirs: `isSectionRecord`, as the engine's own doors compare a name. */
const isEngines = (path: string): boolean => isSectionRecord(path) || ["sections", "render-cache", "locks", "cut-work", "cut-history", "media-copies"].includes(engineRecordAt(path.split(sep), true) ?? "");

/** Why Pi must not run this call, or null when it may. */
export function blockedEdit(call: {
  toolName: string;
  path?: unknown;
  cwd: string;
  root?: string;
  library?: string;
  home?: string;
}): string | null {
  if (call.toolName !== "edit" && call.toolName !== "write") return null;
  if (typeof call.path !== "string" || call.path === "") return null;
  const root = call.root ?? ROOT;
  // The session's library, and the one the checkout keeps at its top: the gateway starts Pi inside the latter.
  const libraries = [call.library ?? libraryOf(call.cwd), join(root, "library")].map(realpathOr);
  const target = realpathOr(piPath(call.path, call.cwd, call.home));
  if (libraries.some((library) => inside(target, library) && isResearchRecord(relative(library, target)))) {
    return (
      `${call.path} is a record of research (ADR-0095), and is not written by hand: pva_save_reference_picture keeps a picture, ` +
      "pva_add_research_source a source. Whether a picture may be used is for a person to say, in the studio."
    );
  }
  if (libraries.some((library) => inside(target, library) && isEngines(relative(library, target)))) {
    return `${call.path} is what the engine keeps of a cut, of a section's file or of a render, or one of its locks (ADR-0116, ADR-0117): only the engine writes there. pva_edit_cut edits a cut, and pva_render_cut and pva_render_sections render again.`;
  }
  if (libraries.some((library) => inside(target, library) && isJournal(relative(library, target)))) {
    return `${call.path} is a unit's journal: only the engine writes there, a line for each thing that is done. What a tool does is in it without being asked.`;
  }
  if (libraries.some((library) => inside(target, library) && isPeopleFile(relative(library, target)))) {
    return `${call.path} is where a person says whose decisions count (ADR-0127): it is a person's to change, not yours. Ask them.`;
  }
  const cwd = realpathOr(call.cwd);
  // A session in the checkout is its developer's, unless it runs in a library kept there.
  if (inside(cwd, root) && !libraries.some((library) => inside(cwd, library))) return null;
  if (!inside(target, root)) return null;
  // A library kept inside the checkout (linked from the studio folder) is still the producer's.
  if (libraries.some((library) => inside(target, library))) return null;
  return (
    `${call.path} is Sergio's own code (${root}), and you are its producer, not its developer. ` +
    "Do not change it: if Sergio is failing, draft an issue with pva_report_issue and show it to the operator."
  );
}

export function registerProducerGuard(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => ({
    systemPrompt: `${event.systemPrompt}\n\n${PRODUCER_BRIEF}`,
  }));

  pi.on("tool_call", (event, ctx) => {
    const input = (event as { input?: { path?: unknown } }).input;
    const reason = blockedEdit({ toolName: event.toolName, path: input?.path, cwd: ctx.cwd });
    return reason ? { block: true, reason } : undefined;
  });
}
