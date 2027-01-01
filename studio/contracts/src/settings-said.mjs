// ---------------------------------------------------------------------------
// What a settings.yaml says that is a person's alone, and what a change makes it
// ---------------------------------------------------------------------------
// Two things of it are the operator's at any time: how far the agent is held to
// the tools (`agent.mode`, ADR-0073) and what may be spent (`budget`, ADR-0115).
// Whose reading of a layout sheet counts (`sheet.approval`) turns on whether work
// is under way, and is asked with who decides (who-decides.mjs). The rest of
// the file is the agent's as much as anybody's.
//
// Whoever writes for the agent asks one question here, of the file as it is and
// as it would be: what it sets, and what is in force where it is read, by the
// files above it that speak where it says nothing.
// ---------------------------------------------------------------------------

import { agentModeOfFiles } from "./agent-mode.mjs";
import { budgetChange, readsSettings } from "./budget-said.mjs";

/** With no reader of YAML nothing can be told: what is strict holds. */
const noReader = () => { throw new Error("no reader of YAML was given"); };

/** The mode by the texts of the settings that are read, nearest first (null: there is none). */
export function modeInForce(texts, parse = readsSettings() ?? noReader) {
  return agentModeOfFiles(texts.map((_, i) => i), parse, (i) => {
    if (texts[i] === null) throw Object.assign(new Error("not there"), { code: "ENOENT" });
    return texts[i];
  }).mode;
}

/** Why the agent may not have the mode go from `was` to `now` by what is called `named`; null when it stays. */
export const modeChange = (named, was, now) =>
  (was === now ? null : `${named} would change the operator's agent.mode from ${was} to ${now} (ADR-0073): that is a person's to choose, not the agent's. Nothing was changed`);

/**
 * Why the agent may not have the settings.yaml called `named` say `now` where
 * it says `was` (null: none; `now` undefined: not known); null when it may.
 * `above`: the texts of the settings read where it says nothing, nearest first.
 * `says`: whether a mode is read from it; `modeBy`: the reader of YAML that the
 * mode is read with, where it is another than the budget's.
 */
export function settingsChange(named, was, now, { above = [], says = true, modeBy } = {}, parse = readsSettings()) {
  const mode = says && now !== undefined ? modeChange(named, ...[was, now].map((text) => modeInForce([text, ...above], modeBy ?? parse ?? noReader))) : null;
  return mode ?? budgetChange(named, was, now, parse);
}
