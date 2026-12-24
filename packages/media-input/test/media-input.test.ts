import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ONLY_THIS_FILE, SELF_CONTAINED_FORMATS, fileInput, refusedAsList } from "../src/index.js";

let dir: string;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], { cwd: dir });
const probe = (file: string, open = fileInput(file)) => spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", ...open], { encoding: "utf8" });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "media-input-"));
  mkdirSync(join(dir, "elsewhere"));
  ffmpeg("-f", "lavfi", "-i", "testsrc=d=0.5:s=64x64:r=10", "-f", "lavfi", "-i", "sine=d=0.5", "-c:v", "libx264", "-c:a", "aac", "elsewhere/one.ts");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a file somebody named", () => {
  it("is opened, whatever media it is", () => {
    for (const ext of ["mp4", "mov", "mkv", "avi", "ts", "mxf", "gif", "wav", "mp3", "flac", "ogg", "m4a", "aac", "aiff", "ac3"]) {
      ffmpeg("-i", "elsewhere/one.ts", ...(ext === "mxf" ? ["-ar", "48000", "-s", "720x576", "-r", "25"] : []), `whole.${ext}`);
      expect(probe(join(dir, `whole.${ext}`)), ext).toMatchObject({ status: 0, stderr: "" });
    }
    for (const ext of ["png", "jpg", "bmp", "tiff", "ppm"]) {
      ffmpeg("-i", "elsewhere/one.ts", "-frames:v", "1", "-update", "1", `still.${ext}`);
      expect(probe(join(dir, `still.${ext}`)), ext).toMatchObject({ status: 0, stderr: "" });
    }
  });

  it("is refused when it is a list of other files, whatever its list names and whatever its name says", () => {
    const one = join(dir, "elsewhere", "one.ts");
    const hls = `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${one}\n#EXT-X-ENDLIST\n`;
    const lists: Record<string, string> = {
      "list.m3u8": hls, "list.ffconcat": "ffconcat version 1.0\nfile elsewhere/one.ts\n",
      "list.mpd": `<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1"><BaseURL>${one}</BaseURL></Representation></AdaptationSet></Period></MPD>\n`,
    };
    for (const [name, text] of Object.entries(lists)) {
      writeFileSync(join(dir, name), text);
      const got = probe(join(dir, name));
      expect(got.status, name).not.toBe(0);
      expect(got.stdout, name).toBe("");
    }
    // What the options are for: without them the list is followed.
    expect(probe(join(dir, "list.m3u8"), [join(dir, "list.m3u8")]).stdout.trim()).toBe("hls");
    expect(refusedAsList(probe(join(dir, "list.m3u8")).stderr)).toMatch(/"hls", a playlist/);
  });

  it("is no address, and no list written as a name", () => {
    for (const name of ["http://127.0.0.1:9/a.mp4", `concat:${join(dir, "elsewhere/one.ts")}`]) {
      const got = probe(name);
      expect(got.status).not.toBe(0);
      expect(got.stderr).toMatch(/not on whitelist|whitelist/i);
    }
  });

  it("is decoded by FFmpeg under the same options, a still held for a time too", () => {
    ffmpeg("-loop", "1", "-t", "0.3", ...fileInput(join(dir, "still.jpg")), ...fileInput(join(dir, "whole.wav")), "-f", "null", "-");
  });

  it("another failure is not taken for a list", () => {
    writeFileSync(join(dir, "words.txt"), "nothing\n");
    expect(refusedAsList("Invalid data found when processing input")).toBeNull();
    expect(SELF_CONTAINED_FORMATS).not.toEqual(expect.arrayContaining(["hls"]));
    for (const other of ["hls", "dash", "concat", "imf", "webm_dash_manifest", "vobsub", "sdp", "rtsp", "lavfi"]) expect(SELF_CONTAINED_FORMATS).not.toContain(other);
    expect(new Set(SELF_CONTAINED_FORMATS).size).toBe(SELF_CONTAINED_FORMATS.length);
    expect(ONLY_THIS_FILE[0]).toBe("-protocol_whitelist");
  });
});
