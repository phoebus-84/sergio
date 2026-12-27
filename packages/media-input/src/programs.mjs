// Which FFmpeg and which FFprobe are started. The one place that says it: a
// file that starts either asks here, and tools/test/ffmpeg-one-way.test.mjs
// refuses one that does not. Plain JavaScript without a dependency, so that
// what runs before anything is built or installed asks here too.

import { isAbsolute } from "node:path";

/** The variables that name FFmpeg, the first that is set and not empty being taken. The later two are older names of the same thing. */
export const FFMPEG_VARIABLES = Object.freeze(["FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG"]);
/** The variables that name FFprobe, in the same order. */
export const FFPROBE_VARIABLES = Object.freeze(["FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE"]);

/** Both programs' variables: for who starts a process with an environment it chooses, and is to hand them on. */
export const PROGRAM_VARIABLES = Object.freeze([...FFMPEG_VARIABLES, ...FFPROBE_VARIABLES]);

const SEPARATOR = process.platform === "win32" ? /[\\/]/ : /\//;

const named = (variables, otherwise) => {
  const variable = variables.find((name) => process.env[name]);
  if (!variable) return otherwise;
  const program = process.env[variable];
  if (SEPARATOR.test(program) && !isAbsolute(program)) {
    throw new Error(`${variable} is "${program}", a path that begins at whichever folder a program is started in: give it from the root of the disk, or name a program that is on the PATH`);
  }
  return program;
};

/**
 * The program to start: the one the caller names, else the one the
 * environment does, else the one on the PATH. An empty name names none.
 * Throws where the environment gives a relative path: programs are started in
 * folders of their own, and it would be another file in each.
 * Read each time it is asked, never kept.
 */
export const ffmpegOf = (tools = {}) => tools.ffmpeg || named(FFMPEG_VARIABLES, "ffmpeg");
export const ffprobeOf = (tools = {}) => tools.ffprobe || named(FFPROBE_VARIABLES, "ffprobe");
