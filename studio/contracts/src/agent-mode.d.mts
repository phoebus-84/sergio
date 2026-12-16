// Type declarations for the operator's agent mode (ADR-0073).

/** How far the studio holds the agent to its tools. */
export type AgentMode = "guarded" | "free";

export declare const AGENT_MODES: readonly ["guarded", "free"];
export declare const DEFAULT_AGENT_MODE: "guarded";

export interface AgentModeSetting {
  mode: AgentMode;
  /** The settings.yaml that set it, or null for the default. */
  from: string | null;
}

/** What a parsed settings.yaml says: a mode, null when it does not say, "invalid" when it says something else. */
export declare function agentModeFromSettings(doc: unknown): AgentMode | null | "invalid";

/** The settings files a unit's mode is read from, nearest first: the series' and the channel's, or the film's. */
export declare function agentModeSettingsFiles(root: string, ref: { channel: string; series: string; episode: string }): string[];

/** The mode governing a unit. Unreadable or invalid settings are "guarded". */
export declare function agentMode(
  root: string,
  ref: { channel: string; series: string; episode: string },
  parse: (text: string) => unknown,
): AgentModeSetting;

/** The mode governing a series' episode, from its directory: the series' settings.yaml, else the channel's. */
export declare function agentModeOfEpisode(episodeDir: string, parse: (text: string) => unknown): AgentModeSetting;

/** The mode the first of `files` that declares one sets, with `read` in place of the disk (an absent file throws `code: "ENOENT"`). */
export declare function agentModeOfFiles(
  files: readonly string[],
  parse: (text: string) => unknown,
  read?: (file: string) => string,
): AgentModeSetting;
