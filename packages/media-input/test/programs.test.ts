import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { FFMPEG_VARIABLES, FFPROBE_VARIABLES, PROGRAM_VARIABLES, ffmpegOf, ffprobeOf } from "@av/media-input/programs";

beforeEach(() => { for (const name of PROGRAM_VARIABLES) vi.stubEnv(name, ""); });
afterEach(() => { vi.unstubAllEnvs(); });

describe.each([
  ["FFmpeg", ["FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG"], FFMPEG_VARIABLES, ffmpegOf, "ffmpeg"],
  ["FFprobe", ["FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE"], FFPROBE_VARIABLES, ffprobeOf, "ffprobe"],
] as const)("which %s is started", (_name, order, variables, programOf, plain) => {
  it("is the caller's, then each variable's in its order, then the one on the PATH; an empty name is none", () => {
    expect(variables).toEqual(order);
    expect(programOf()).toBe(plain);
    for (const variable of [...order].reverse()) {
      vi.stubEnv(variable, resolve("/programs", variable));
      expect(programOf()).toBe(resolve("/programs", variable));
    }
    expect(programOf({ [plain]: "/the/caller's" })).toBe("/the/caller's");
    expect(programOf({ [plain]: "" })).toBe(resolve("/programs", order[0]));
  });

  it("is never one by a relative path, whichever variable gives it: each program is started in a folder of its own", () => {
    for (const variable of order) {
      for (const relative of [`./${plain}`, `../bin/${plain}`, `bin/${plain}`]) {
        vi.stubEnv(variable, relative);
        expect(() => programOf()).toThrow(`${variable} is "${relative}", a path that begins at whichever folder a program is started in: give it from the root of the disk, or name a program that is on the PATH`);
      }
      vi.stubEnv(variable, `${plain}-9`);
      expect(programOf()).toBe(`${plain}-9`);
      vi.stubEnv(variable, "");
    }
  });
});
