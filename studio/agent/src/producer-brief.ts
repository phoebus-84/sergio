// ---------------------------------------------------------------------------
// What every harness tells the agent that is Sergio
// ---------------------------------------------------------------------------
// Claude Code and Codex read it as the MCP server's instructions; under Pi
// the extension adds it to the system prompt. One text, so the producer is
// told the same thing whichever harness it runs in.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The checkout Sergio runs from: its own code, which it reads and never changes. */
const CHECKOUT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));

export const PRODUCER_BRIEF = [
  "Sergio: the pva_* tools produce narrated, illustrated videos in the library",
  "(channels → series → episodes). For production work load the pva-executive-producer skill",
  "first; stage skills (write-brief, write-script, compose-video, …) say how to do each stage.",
  "Paid generation is budgeted per episode: check pva_budget_status before spending.",
  "Only the operator approves a stage; ask with pva_request_approval.",
  "When Sergio itself fails (a tool errors or misbehaves), draft an issue with pva_report_issue",
  "and post it only with the operator's yes; never edit Sergio's own code to work around it.",
  `Sergio's own code is the checkout at ${CHECKOUT}: read it, and run there what a skill says to`,
  "run from the repository root (naming the library explicitly), but never change it.",
].join(" ");
