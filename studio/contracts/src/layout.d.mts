// Type declarations for the canonical workspace layout.
// Kept alongside layout.mjs so TypeScript consumers get the same contract the
// runtime and gateway rely on at runtime.

export declare const LAYOUT_VERSION: number;
export declare const SERIES_CONTAINER: string;
export declare const EPISODES_CONTAINER: string;
export declare const SCENES_CONTAINER: string;
export declare const SHOTS_CONTAINER: string;
export declare const SELF: "_";
export declare const CONTAINERS: Readonly<Record<"channel" | "film", readonly [string, string]>>;
export declare const FILM_MANIFEST: "film.yaml";
export declare const SCENE_MANIFEST: "scene.yaml";
export declare const SHOT_MANIFEST: "shot.yaml";
export declare const FILM_KNOWLEDGE: readonly string[];
export declare const SCENE_KNOWLEDGE: readonly string[];
export declare const UNIT_DIRECTORIES: readonly string[];
/** A unit's record of its session with the agent (ADR-0064): its name, and its path relative to the unit's folder. */
export declare const AGENT_SESSION_FILE: "agent-session.jsonl";
export declare const AGENT_SESSION_PATH: string;
export declare const WORKSPACE_DIR: string;
export declare const EPISODE_SPEC_PATH: "episode-spec.json";
export declare const SERIES_TEMPLATE_MANIFEST: "series-template.json";
export declare const CHANNEL_KNOWLEDGE: readonly string[];
export declare const SERIES_KNOWLEDGE: readonly string[];
export declare const LEGACY_SERIES_SUPPORT_DIRECTORIES: readonly string[];

/** The code of a name that is no unit's. */
export declare const UNIT_NAME: "UNIT_NAME";
/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export declare function isName(name: unknown): name is string;
/** Whether a folder so named is a level of the library where levels are: the one answer for its guard, its readers and the tools. */
export declare function isLevelName(name: unknown): name is string;
/** Refuse (UnitNameError) a name that is no level's. */
export declare function holdLevelName(name: unknown): void;

export type ProjectKind = "channel" | "film";
export type UnitLevel = "episode" | "film" | "scene" | "shot";
export interface UnitRef { channel: string; series: string; episode: string }

/** A film when the directory has a film.yaml, a channel otherwise. Read from disk on every call. */
export declare function projectKind(root: string, project: string): ProjectKind;
/** The level a three-position reference names: an episode in a channel; the shot, scene or film in a film. */
export declare function unitLevel(root: string, ref: UnitRef): UnitLevel;
/** The same in a project whose kind is told already: nothing is read. */
export declare function unitLevelAs(kind: ProjectKind, ref: UnitRef): UnitLevel;
/** The unit a film unit belongs to; null for the film itself. */
export declare function parentUnit(ref: UnitRef): UnitRef | null;
export declare function filmPath(root: string, film: string): string;
export declare function scenePath(root: string, film: string, scene: string): string;
export declare function shotPath(root: string, film: string, scene: string, shot: string): string;
export declare function channelPath(root: string, channel: string): string;
export declare function seriesContainerPath(root: string, channel: string): string;
export declare function seriesPath(root: string, channel: string, series: string): string;
export declare function episodesContainerPath(root: string, channel: string, series: string): string;
/** A unit named in a way the layout cannot place: a caller's mistake, not a fault. */
export declare class UnitNameError extends RangeError {
    constructor(code: string, message: string);
    readonly code: string;
}
export declare function episodePath(root: string, channel: string, series: string, episode: string): string;
/** The same in a project whose kind is told already: nothing is read. */
export declare function episodePathAs(kind: ProjectKind, root: string, channel: string, series: string, episode: string): string;
/** Whether a reference names a channel itself (`<channel>/_/_`) or a series itself (`<channel>/<series>/_`): a history of its own files, and no unit. */
export declare function isLevelItself(kind: ProjectKind, ref: { episode: string }): boolean;
/** The folder whose journal a reference names: a unit's, or a channel's or a series' own. Throws UnitNameError as episodePath does. */
export declare function historyPath(root: string, ref: { channel: string; series: string; episode: string }): string;
/** The same in a project whose kind is told already: nothing is read. */
export declare function historyPathAs(kind: ProjectKind, root: string, ref: { channel: string; series: string; episode: string }): string;
export declare function seriesTemplatePath(root: string, channel: string, series: string, id: string, version: string): string;
export declare function seriesReferencePath(root: string, channel: string, series: string, templateId: string, referenceId: string): string;
export declare function seriesReferenceWithdrawalPath(root: string, channel: string, series: string, templateId: string, referenceId: string): string;
export declare const LOCATIONS_DIR: "locations";
export declare const PLACE_MANIFEST: "location.yaml";
/** The folder of a place of a channel (`series` left out) or of a series; a film's is refused (UnitNameError). */
export declare function placePath(root: string, level: { channel: string; series?: string | undefined }, id: string): string;
/** The folder of a 3D set of such a place (ADR-0137). */
export declare function placeSetPath(root: string, level: { channel: string; series?: string | undefined }, id: string, set: string): string;
/** Where a channel or a series keeps the job each set of its places has at a provider (ADR-0137): the engine's own. */
export declare function isSetName(name: unknown): name is string;
export declare function isSetStep(name: unknown): name is string;
export declare const PLACE_JOBS_DIR: ".place-jobs";
/** The note of the one job a set of such a place can have. */
export declare function placeJobPath(root: string, level: { channel: string; series?: string | undefined }, id: string, set: string): string;
/** The note of the job a step of a film's set can have (ADR-0138); of a channel, refused. */
export declare function filmSetJobPath(root: string, film: string, location: string, set: string, step: string): string;
export declare function sourcePath(root: string, channel: string, name: string): string;
export declare function workspacePath(
  root: string,
  ref: { channel?: string; series?: string; episode?: string },
): string;
export declare function isLayout2Channel(entryNames: readonly string[]): boolean;
export declare function isLayout2Series(entryNames: readonly string[]): boolean;
