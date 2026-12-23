// ---------------------------------------------------------------------------
// What the library's listing shows, one rule (#299)
// ---------------------------------------------------------------------------
// GET /api/channels lists every content folder at the library's top as a
// channel (or, with a film.yaml, a film), and GET …/series every content
// folder of a channel's series/. The routes that make a channel or a series
// ask the same question, so a series can be made in whatever the listing
// calls a channel, and a name the listing shows is taken by what it shows.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { episodesContainerPath, projectKind, seriesContainerPath } from "@studio/contracts/src/layout.mjs";

/**
 * A content folder: a folder (a link is not followed, as a directory listing
 * does not) whose name is not dot-prefixed metadata nor an underscore-prefixed
 * holding area.
 */
export function listedEntry(name: string, isDirectory: boolean): boolean {
  return isDirectory && !name.startsWith(".") && !name.startsWith("_");
}

const isDirectory = (path: string): boolean | null => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return null;
  }
};

/** What the listing shows `name` at the library's top as: a channel, a film, or nothing (null). */
export function listedProject(root: string, name: string): "channel" | "film" | null {
  const dir = isDirectory(join(root, name));
  if (!dir || !listedEntry(name, dir)) return null;
  return projectKind(root, name) === "film" ? "film" : "channel";
}

/** Whether the listing shows `name` as an episode of a series of `channel`. */
export function listedEpisode(root: string, channel: string, series: string, name: string): boolean {
  return listedEntry(name, isDirectory(join(episodesContainerPath(root, channel, series), name)) === true);
}

/** The episodes the listing shows of a series, by name; none when they cannot be read. */
export function listedEpisodes(root: string, channel: string, series: string): string[] {
  try {
    return readdirSync(episodesContainerPath(root, channel, series), { withFileTypes: true })
      .filter((entry) => listedEntry(entry.name, entry.isDirectory()))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Whether the listing shows `name` as a series of `channel`. */
export function listedSeries(root: string, channel: string, name: string): boolean {
  return listedEntry(name, isDirectory(join(seriesContainerPath(root, channel), name)) === true);
}
