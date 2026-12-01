// ---------------------------------------------------------------------------
// Under Pi: the producer's brief, and Sergio's code kept out of its reach
// ---------------------------------------------------------------------------
// A studio folder's Claude Code settings deny edits to the checkout, and the
// MCP server's instructions carry the producer's brief. Pi has neither a
// permission prompt nor server instructions, so the extension does both:
// it adds the brief to the system prompt and blocks Pi's own edit and write
// tools on files inside the checkout — but only when Pi runs outside it. A
// session started in the checkout is its developer's.
//
// Bash is not parsed: the brief and the executive producer's skill say the
// code is not the producer's, and a defect goes to pva_report_issue.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

/** Why Pi must not run this call, or null when it may. */
export function blockedEdit(call: {
  toolName: string;
  path?: unknown;
  cwd: string;
  root?: string;
  library?: string;
}): string | null {
  if (call.toolName !== "edit" && call.toolName !== "write") return null;
  if (typeof call.path !== "string" || call.path === "") return null;
  const root = call.root ?? ROOT;
  if (inside(realpathOr(call.cwd), root)) return null;
  const target = realpathOr(resolve(call.cwd, call.path));
  if (!inside(target, root)) return null;
  // A library kept inside the checkout (linked from the studio folder) is still the producer's.
  if (inside(target, call.library ?? libraryOf(call.cwd))) return null;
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
