import type {
  ChannelSummary,
  SeriesSummary,
  EpisodeSummary,
  EpisodeDetail,
} from "../contracts/types";

/** Gateway error with structured fields. */
export class WorkspaceError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 500,
    /** What the refusal says beside its message: for what is not there, its level and the unit as named. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

export const workspaceNotFound = (detail: string) =>
  new WorkspaceError(detail, "WORKSPACE_NOT_FOUND", 404);

export const episodeNotFound = (slug: string) =>
  new WorkspaceError(`Episode not found: ${slug}`, "EPISODE_NOT_FOUND", 404);

export const channelNotFound = (slug: string) =>
  new WorkspaceError(`Channel not found: ${slug}`, "CHANNEL_NOT_FOUND", 404, { level: "channel", unit: slug });

/**
 * What a route of the library names and the library does not hold (#200):
 * the first level, from the top, that is not there, with its code. A series
 * or a scene that is there and holds nothing is not this: it is listed empty.
 */
export class NotInLibrary extends WorkspaceError {
  constructor(
    code: "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "SCENE_NOT_FOUND" | "EPISODE_NOT_FOUND" | "SHOT_NOT_FOUND",
    level: "channel" | "series" | "scene" | "episode" | "shot",
    unit: string,
    message: string,
  ) {
    super(message, code, 404, { level, unit });
    this.name = "NotInLibrary";
  }
}

/** The refusal of a unit that is not there, from the names of its levels; the first one missing is `missing`. */
export function notInLibrary(
  kind: "channel" | "film",
  missing: "channel" | "series" | "episode",
  names: { channel: string; series?: string; episode?: string },
): NotInLibrary {
  const { channel, series = "", episode = "" } = names;
  if (missing === "channel") return new NotInLibrary("CHANNEL_NOT_FOUND", "channel", channel, `Channel not found: ${channel}`);
  if (missing === "series") {
    return kind === "film"
      ? new NotInLibrary("SCENE_NOT_FOUND", "scene", `${channel}/${series}`, `There is no scene ${series} in the film ${channel}.`)
      : new NotInLibrary("SERIES_NOT_FOUND", "series", `${channel}/${series}`, `There is no series ${series} in the channel ${channel}.`);
  }
  return kind === "film"
    ? new NotInLibrary("SHOT_NOT_FOUND", "shot", `${channel}/${series}/${episode}`, `There is no shot ${episode} in the scene ${channel}/${series}.`)
    : new NotInLibrary("EPISODE_NOT_FOUND", "episode", `${channel}/${series}/${episode}`, `There is no episode ${episode} in the series ${channel}/${series}.`);
}

/**
 * Injectable workspace service. Tests use fixture implementations;
 * production reads from the filesystem via the pipeline runtime.
 */
export interface WorkspaceService {
  listChannels(): Promise<ChannelSummary[]>;
  listSeries(channelSlug: string): Promise<SeriesSummary[]>;
  listEpisodes(
    channelSlug: string,
    seriesSlug: string,
  ): Promise<EpisodeSummary[]>;
  /**
   * What a route names that the library does not hold, the first level from
   * the top (#200); null when all of it is there. A route asks it when a
   * listing comes back empty or a detail null, to tell "not there" from
   * "there and empty".
   */
  missing(ref: { channel: string; series?: string; episode?: string }): Promise<NotInLibrary | null>;
  /** Null when the episode does not exist; callers must handle it. */
  getEpisode(
    channelSlug: string,
    seriesSlug: string,
    episodeSlug: string,
  ): Promise<EpisodeDetail | null>;
  findEvents(
    ref: { channel: string; series: string; episode: string },
    query: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>>;
}
