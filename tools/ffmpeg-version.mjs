// Which FFmpeg the engine is tested with, and whether another is older. The
// build is named in packages/render-worker/engine.env, which the runner and
// the render engines install; the version is read there, never written again.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ffmpegOf } from "../packages/media-input/src/programs.mjs";

const ENGINE_ENV = join(resolve(import.meta.dirname, ".."), "packages", "render-worker", "engine.env");

/** The FFmpeg engine.env names, as { major, version }; null in an engine that is not whole. */
export function testedFfmpeg(file = ENGINE_ENV) {
  try {
    const [, version, major] = /^FFMPEG_FILE=ffmpeg-n((\d+)[\d.]*)/m.exec(readFileSync(file, "utf-8"));
    return { major: Number(major), version };
  } catch {
    return null;
  }
}

/** The release in the first line of `ffmpeg -version`; null for a build of no release (N-…), which says none. */
export function releaseIn(line) {
  const found = /^ff(?:mpeg|probe) version n?((\d+)(?:\.\d+)*)/.exec(line ?? "");
  return found ? { major: Number(found[2]), version: found[1] } : null;
}

/** Audio edits and long extensions hand FFmpeg their graph in a file, `-/filter_complex`, which it reads from this release on (ADR-0047). */
const GRAPH_IN_A_FILE = 7;

/** What to say of an FFmpeg or an FFprobe by its first line, when it is older than the one the engine is tested with; null when it is not, or does not say. */
export function olderThanTested(line, tested = testedFfmpeg()) {
  const held = releaseIn(line);
  if (!held || !tested || held.major >= tested.major) return null;
  const lost = held.major < GRAPH_IN_A_FILE ? `; before ${GRAPH_IN_A_FILE}, audio edits and long extensions cannot be made` : "";
  return `${line.split(" ")[0]} ${held.version} is older than the ${tested.version} the engine is tested with (packages/render-worker/engine.env)${lost}`;
}

/** The first line of a program's `-version`; null when it cannot be started. */
export function versionLine(program) {
  const run = spawnSync(program, ["-version"], { encoding: "utf-8", windowsHide: true, timeout: 10_000 });
  return run.status === 0 ? run.stdout.split("\n")[0].trim() : null;
}

/** The first line of the held FFmpeg; null when there is none to start. */
function heldFfmpeg() {
  try {
    return versionLine(ffmpegOf());
  } catch {
    return null; // a relative path: the test's own failure says it
  }
}

/**
 * A test that is known to fail on an FFmpeg older than the tested one: it
 * runs as it is, and where it fails on such a one its failure says which it
 * needs. It is never skipped, and nothing it asks is loosened.
 */
export const onTestedFfmpeg = (test) => async (...given) => {
  try {
    return await test(...given);
  } catch (error) {
    const older = olderThanTested(heldFfmpeg());
    if (older && error instanceof Error) {
      const said = `${error.message}\n\nThis test needs FFmpeg ${testedFfmpeg().major}, and is known to fail on an older one: ${older}. Name a newer one in FFMPEG_PATH and FFPROBE_PATH.`;
      error.message = said;
      // Some reporters print the stack alone, whose head is the message as it was thrown.
      error.stack = `${error.name}: ${said}\n${(error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).join("\n")}`;
    }
    throw error;
  }
};
