// ---------------------------------------------------------------------------
// FFmpeg is there before what it is to work on is paid for (issue 410)
// ---------------------------------------------------------------------------
// A provider draws a picture, or a rented machine a shot, and FFmpeg then
// scales it, joins its speech or checks it. Where FFmpeg does not run, that
// was found out once the money was spent. A tool that pays for what it hands
// to FFmpeg asks this first, before it reserves anything.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { FFMPEG_VARIABLES, FFPROBE_VARIABLES, ffmpegOf, ffprobeOf } from "@av/media-input/programs";

/**
 * The programs that ran, by name: asked once in a process. One that did not is
 * asked again, since a person may have mended it. One taken away later still
 * passes: this is no promise that FFmpeg will finish, only that it was there.
 */
const ran = new Set<string>();

const runs = (program: string): Promise<boolean> => ran.has(program) ? Promise.resolve(true) : new Promise((resolve) => {
  execFile(program, ["-version"], { timeout: 10_000, windowsHide: true }, (error) => {
    if (!error) ran.add(program);
    resolve(!error);
  });
});

/**
 * Refuse, with nothing spent, what FFmpeg could not finish. `what` is said
 * with it: "a picture is scaled"; `probe` when FFprobe is
 * needed too, `mpeg: false` when it is alone.
 */
export async function needsFfmpeg(what: string, { mpeg = true, probe = false, instead = "" }: { mpeg?: boolean; probe?: boolean; instead?: string } = {}): Promise<void> {
  const named = (of: () => string): string => {
    try {
      return of();
    } catch (error) {
      throw new Error(`${(error as Error).message}. Nothing was reserved or spent`, { cause: error });
    }
  };
  const needed = [...(mpeg ? [["FFmpeg", named(ffmpegOf), FFMPEG_VARIABLES[0]]] : []), ...(probe ? [["FFprobe", named(ffprobeOf), FFPROBE_VARIABLES[0]]] : [])] as [string, string, string][];
  for (const [name, program, variable] of needed) {
    if (await runs(program)) continue;
    throw new Error(`${what} with ${name}, and it was not found, or does not run (${program}): install it, or name it in ${variable}${instead}. Nothing was reserved or spent`);
  }
}
