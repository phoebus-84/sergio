// What the settings say that is a person's alone (settings-said.mjs).

import type { AgentMode } from "./agent-mode.mjs";

/** The operator's mode by the texts of the settings that are read, nearest first; null for one that is not there. */
export declare function modeInForce(texts: readonly (string | null)[], parse?: (text: string) => unknown): AgentMode;
/** Why the agent may not have the mode go from `was` to `now`, by what is called `named`; null when it stays. */
export declare function modeChange(named: string, was: string, now: string): string | null;
/** Why the agent may not have the settings.yaml called `named` say `now` where it says `was`; null when it may. `above`: the settings read where it says nothing; `says`: whether a mode is read from it; `modeBy`: the reader of YAML that it is read with, where not the budget's. */
export declare function settingsChange(named: string, was: string | null, now: string | null | undefined, where?: { above?: readonly (string | null)[]; says?: boolean; modeBy?: (text: string) => unknown }, parse?: (text: string) => unknown): string | null;
