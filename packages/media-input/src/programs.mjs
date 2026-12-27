// Which FFmpeg and which FFprobe are started. The one place that says it: a
// file that starts either asks here, and tools/test/ffmpeg-one-way.test.mjs
// refuses one that does not. Plain JavaScript without a dependency, so that
// what runs before anything is built or installed asks here too.

/** The variables that name FFmpeg, the first that is set and not empty being taken. The later two are older names of the same thing. */
export const FFMPEG_VARIABLES = Object.freeze(["FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG"]);
/** The variables that name FFprobe, in the same order. */
export const FFPROBE_VARIABLES = Object.freeze(["FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE"]);

/** Both programs' variables: for who starts a process with an environment it chooses, and is to hand them on. */
export const PROGRAM_VARIABLES = Object.freeze([...FFMPEG_VARIABLES, ...FFPROBE_VARIABLES]);

const named = (variables, otherwise) => {
  for (const variable of variables) if (process.env[variable]) return process.env[variable];
  return otherwise;
};

/**
 * The program to start: the one the caller names, else the one the
 * environment does, else the one on the PATH. An empty name names none.
 * Read each time it is asked, never kept.
 */
export const ffmpegOf = (tools = {}) => tools.ffmpeg || named(FFMPEG_VARIABLES, "ffmpeg");
export const ffprobeOf = (tools = {}) => tools.ffprobe || named(FFPROBE_VARIABLES, "ffprobe");
