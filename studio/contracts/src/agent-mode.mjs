// ---------------------------------------------------------------------------
// The operator's choice of how far the studio holds the agent to its tools
// ---------------------------------------------------------------------------
// Sergio's tools sit beside whatever else the operator's agent can do: a
// shell, an editor, its own skills. Two ways of working follow, and the
// operator picks one per channel, series or film in settings.yaml:
//
//   agent:
//     mode: free        # guarded (the default) | free
//
// - guarded: what the studio guarantees is held. Work done outside the tools
//   is noticed, and where it goes against something a person decided (a lock
//   on a clip, media with no record of where it came from) the studio stops
//   and says so.
// - free: the agent uses the studio's tools together with its own, and may
//   write the studio's files directly. Work done outside the tools is noticed
//   and recorded, never refused.
//
// The mode changes what the studio does about work it did not do. It does not
// change what the studio's own tools do: a tool refuses a locked clip in
// either mode, and a stage's gates, the budget and the journal are the same.
//
// It is not a security boundary. The agent runs as the operator's user and
// can write any file the operator can, settings.yaml included: guarded mode
// makes outside work visible and stops the studio from building on it, and
// cannot stop a process that sets out to forge the record.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import path from "node:path";
import { channelPath, projectKind, seriesPath } from "./layout.mjs";

export const AGENT_MODES = Object.freeze(["guarded", "free"]);
export const DEFAULT_AGENT_MODE = "guarded";

/** Only blank lines and `#` comments (a BOM and CRLF allowed): a settings.yaml that declares nothing. */
const declaresNothing = (text) => text.replace(/^﻿/, "").split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line));

/**
 * What a parsed settings.yaml says of the mode: "guarded", "free", `null`
 * when it does not say, or "invalid" when `agent` or `agent.mode` is there
 * and is not one of the two.
 */
export function agentModeFromSettings(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return "invalid";
  if (!Object.hasOwn(doc, "agent")) return null;
  const agent = doc.agent;
  if (!agent || typeof agent !== "object" || Array.isArray(agent)) return "invalid";
  if (!Object.hasOwn(agent, "mode")) return null;
  return AGENT_MODES.includes(agent.mode) ? agent.mode : "invalid";
}

/**
 * Where a unit's mode may be declared, nearest first: a series' settings.yaml
 * and then its channel's; for a film, the film's alone. Never the episode's,
 * the scene's or the shot's own settings, which the agent writes as part of
 * its work: the mode is the operator's, for the whole work.
 */
export function agentModeSettingsFiles(root, ref) {
  const files = [];
  if (projectKind(root, ref.channel) !== "film") {
    files.push(path.join(seriesPath(root, ref.channel, ref.series), "settings.yaml"));
  }
  files.push(path.join(channelPath(root, ref.channel), "settings.yaml"));
  return files;
}

/**
 * The mode governing a unit, and the settings.yaml that set it (`from` is
 * null for the default). Only an absent declaration inherits: a file that
 * cannot be read or parsed, or a mode that is not one of the two, is
 * "guarded" — a setting that cannot be read never loosens anything. `parse`
 * turns YAML into an object (contracts carries no parser). Reads only.
 */
export function agentMode(root, ref, parse) {
  return modeFrom(agentModeSettingsFiles(root, ref), parse);
}

/**
 * The same for a series' episode known by its directory
 * (library/<channel>/series/<series>/episodes/<episode>): the series'
 * settings.yaml, else the channel's.
 */
export function agentModeOfEpisode(episodeDir, parse) {
  const seriesDir = path.dirname(path.dirname(episodeDir));
  const channelDir = path.dirname(path.dirname(seriesDir));
  return modeFrom([path.join(seriesDir, "settings.yaml"), path.join(channelDir, "settings.yaml")], parse);
}

/**
 * The mode the first of `files` that declares one sets, as `agentMode` reads
 * it, with `read` in place of the disk: how a caller about to write, move or
 * remove one of them asks what the mode would be after (an absent file
 * throws an error whose `code` is "ENOENT"). `files` nearest first, as
 * `agentModeSettingsFiles` lists them.
 */
export function agentModeOfFiles(files, parse, read = (file) => readFileSync(file, "utf-8")) {
  return modeFrom(files, parse, read);
}

function modeFrom(files, parse, read = (file) => readFileSync(file, "utf-8")) {
  for (const file of files) {
    const guarded = { mode: "guarded", from: file };
    let text;
    try {
      text = read(file);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      return guarded;
    }
    if (declaresNothing(text)) continue;
    let doc;
    try {
      doc = parse(text);
    } catch {
      return guarded;
    }
    const mode = agentModeFromSettings(doc);
    if (mode === null) continue;
    return mode === "free" ? { mode: "free", from: file } : guarded;
  }
  return { mode: DEFAULT_AGENT_MODE, from: null };
}
