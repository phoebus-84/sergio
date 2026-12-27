/** The variables that name FFmpeg, the first that is set and not empty being taken: FFMPEG_PATH, then its older names. */
export declare const FFMPEG_VARIABLES: readonly string[];
/** The variables that name FFprobe, in the same order: FFPROBE_PATH, then its older names. */
export declare const FFPROBE_VARIABLES: readonly string[];
/** Both programs' variables: for who starts a process with an environment it chooses, and is to hand them on. */
export declare const PROGRAM_VARIABLES: readonly string[];
/** The FFmpeg to start: the one the caller names, else the environment's, else the one on the PATH. An empty name names none; a relative path in the environment is refused, by a throw. */
export declare function ffmpegOf(tools?: { ffmpeg?: string }): string;
/** The FFprobe to start: the one the caller names, else the environment's, else the one on the PATH. An empty name names none; a relative path in the environment is refused, by a throw. */
export declare function ffprobeOf(tools?: { ffprobe?: string }): string;
