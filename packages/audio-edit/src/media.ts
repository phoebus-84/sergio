import { fileInput } from "@av/media-input";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { AudioEditError } from "./errors.js";

const started = promisify(execFile);
/** What ends every program started for a render: its own deadline, wherever in the package the program is started. */
export const until = new AsyncLocalStorage<AbortSignal>();
/** A program run to its end, or to the render's. */
export const run = (command: string, args: string[], options: { maxBuffer?: number } = {}): Promise<{ stdout: string; stderr: string }> => {
  const signal = until.getStore();
  return started(command, args, { ...options, encoding: "utf8", ...(signal ? { signal, killSignal: "SIGKILL" as const } : {}) });
};
/** The same for a program read as it goes. */
export function endsWithRender(program: ChildProcess): void {
  const signal = until.getStore();
  if (!signal) return;
  const kill = () => { program.kill("SIGKILL"); };
  if (signal.aborted) kill();
  signal.addEventListener("abort", kill, { once: true });
  program.once("close", () => signal.removeEventListener("abort", kill));
}
export const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";
export const FFPROBE = () => process.env.FFPROBE_PATH || "ffprobe";

/** A file's audio duration, in seconds; `bad-audio` when it has no audio ffprobe can read. */
export async function audioDuration(file: string): Promise<number> {
  try {
    const { stdout } = await run(FFPROBE(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration:format=duration", "-of", "json", ...fileInput(file)]);
    const info = JSON.parse(stdout) as { streams?: { duration?: string }[]; format?: { duration?: string } };
    if (!info.streams || info.streams.length === 0) throw new Error("no audio stream");
    const seconds = Number(info.streams[0]!.duration ?? info.format?.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("no duration");
    return seconds;
  } catch (error) {
    throw new AudioEditError("bad-audio", `${file} is not audio ffprobe can read: ${(error as Error).message}`);
  }
}
