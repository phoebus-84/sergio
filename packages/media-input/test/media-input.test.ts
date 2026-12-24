import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotAFileError, SELF_CONTAINED_FORMATS, fileInput, listOfFiles, openedAlone, refusedAsList, regularFile, withoutWhitelists } from "../src/index.js";

let dir: string;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], { cwd: dir });
const probe = (file: string, open = fileInput(file)) => spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", ...open], { encoding: "utf8" });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "media-input-"));
  mkdirSync(join(dir, "elsewhere"));
  ffmpeg("-f", "lavfi", "-i", "testsrc=d=0.5:s=64x64:r=10", "-f", "lavfi", "-i", "sine=d=0.5", "-c:v", "libx264", "-c:a", "aac", "elsewhere/one.ts");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a picture is what its bytes are, whatever its name says", () => {
  // Every picture FFmpeg can write here that says what it is in its first bytes, and an SVG.
  const FORMATS = ["png", "jpg", "webp", "bmp", "tiff", "ppm", "pgm", "pbm", "pam", "pfm", "phm", "sgi", "xbm", "jp2", "dpx", "exr", "qoi", "hdr", "jxl", "sun", "svg"];
  const NAMES = ["plain", "photo %", "photo%02d", "photo *", "photo ?", "photo [", "photo ]", "photo {", "photo }"];
  let made: string[];

  beforeAll(() => {
    mkdirSync(join(dir, "pictures"));
    writeFileSync(join(dir, "pictures/a.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="red"/></svg>');
    made = FORMATS.filter((format) => format === "svg" || spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=48x48", "-frames:v", "1", "-update", "1", join(dir, `pictures/a.${format}`)]).status === 0);
  });

  /** Frames of 12 shown of it held as a still, as a cut holds one, and how long that took. */
  const held = (file: string, most: number) => {
    const from = performance.now();
    const got = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-loop", "1", "-framerate", "24", "-t", "0.5", ...fileInput(file), "-vf", "scale=1:1,format=gray", "-frames:v", "12", "-f", "rawvideo", "-"], { timeout: most, killSignal: "SIGKILL" });
    return { frames: got.status === 0 ? got.stdout.length : null, ms: performance.now() - from };
  };

  it.each(FORMATS)("%s, under a true extension and an untrue one, a plain name and each character of a pattern", (format) => {
    if (!made.includes(format)) return; // not an encoder of this FFmpeg
    const from = join(dir, `pictures/a.${format}`);
    const plain = held(from, 30_000);
    expect(plain.frames).toBe(12);
    for (const extension of [format, format === "png" ? "jpg" : "png", "webp"]) {
      for (const name of NAMES) {
        const file = join(dir, "pictures", `${name}.${extension}`);
        copyFileSync(from, file);
        // Its bound is the plain one's own time, taken in this run.
        expect(held(file, Math.ceil(Math.max(plain.ms, 50) * 20)).frames, `${name}.${extension}`).toBe(12);
        rmSync(file);
      }
    }
  }, 120_000);
});

describe("a file somebody named", () => {
  it("is opened, whatever media it is", () => {
    for (const ext of ["mp4", "mov", "mkv", "avi", "ts", "mpg", "y4m", "mxf", "gif", "wav", "mp3", "flac", "ogg", "m4a", "aac", "aiff", "ac3"]) {
      ffmpeg("-i", "elsewhere/one.ts", ...(ext === "mxf" ? ["-ar", "48000", "-s", "720x576", "-r", "25"] : ext === "mpg" ? ["-s", "352x288", "-r", "25"] : ext === "y4m" ? ["-pix_fmt", "yuv420p"] : []), `whole.${ext}`);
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
    expect(fileInput("/a.mp4")[0]).toBe("-protocol_whitelist");
  });

  it("is the one of exactly that name, whatever a pattern in the name would match", () => {
    const at = join(dir, "names");
    mkdirSync(at);
    ffmpeg("-f", "lavfi", "-i", "color=s=16x16", "-frames:v", "1", "-update", "1", "names/other.png");
    ffmpeg("-f", "lavfi", "-i", "color=s=48x48", "-frames:v", "1", "-update", "1", "names/asked.png");
    ffmpeg("-i", "elsewhere/one.ts", "-c", "copy", "names/clip.mp4");
    for (const match of ["a01.png", "a02.png", "b1.png"]) copyFileSync(join(at, "other.png"), join(at, match));
    const width = (file: string) => {
      try { fileInput(file); } catch (error) { expect(error).toBeInstanceOf(NotAFileError); return null; }
      const got = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", ...fileInput(file)], { encoding: "utf8" });
      return got.status === 0 ? Number.parseInt(got.stdout, 10) : null;
    };
    // Not there: nothing is found in its place.
    for (const name of ["a%02d.png", "b*.png", "b?.png", "b[1].png", "b%*.png"]) expect(width(join(at, name)), name).toBeNull();
    // There: it is the one that is read, for a picture and for a clip.
    for (const name of ["a%02d.png", "b*.png", "b?.png", "b[1].png", "b{1}.png", "50% off.png"]) {
      copyFileSync(join(at, "asked.png"), join(at, name));
      expect(width(join(at, name)), name).toBe(48);
      ffmpeg("-loop", "1", "-t", "0.2", ...fileInput(join(at, name)), "-f", "null", "-");
    }
    for (const name of ["clip%02d.mp4", "clip*.mp4"]) {
      copyFileSync(join(at, "clip.mp4"), join(at, name));
      expect(width(join(at, name)), name).toBe(64);
    }
    // A pattern in a folder's name is a name too.
    mkdirSync(join(at, "d%02d"));
    mkdirSync(join(at, "d01"));
    copyFileSync(join(at, "other.png"), join(at, "d01/x.png"));
    expect(width(join(at, "d%02d/x.png"))).toBeNull();
    copyFileSync(join(at, "asked.png"), join(at, "d%02d/x.png"));
    expect(width(join(at, "d%02d/x.png"))).toBe(48);
  });

  it("is a file, for who asks: a folder and a pipe are refused", () => {
    execFileSync("mkfifo", [join(dir, "pipe.wav")]);
    for (const name of ["pipe.wav", "elsewhere"]) for (const open of [regularFile, (file: string) => listOfFiles([file])]) expect(() => open(join(dir, name)), name).toThrow(NotAFileError);
    expect(regularFile(join(dir, "whole.mp4"))).toBe(join(dir, "whole.mp4"));
  });

  it("is opened alone in a list a program writes, whatever its name says it is", () => {
    const join_ = (files: string[]) => {
      const list = listOfFiles(files);
      writeFileSync(join(dir, "joined.txt"), list.text);
      return spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...list.input(join(dir, "joined.txt")), "-c", "copy", "-f", "matroska", join(dir, "joined.mkv")], { encoding: "utf8" });
    };
    const whole = join(dir, "whole.mp4");
    copyFileSync(whole, join(dir, "it's 50%02d.mp4"));
    expect(join_([whole, join(dir, "it's 50%02d.mp4")])).toMatchObject({ status: 0, stderr: "" });
    const length = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(dir, "joined.mkv")], { encoding: "utf8" }).stdout);
    expect(length).toBeGreaterThan(0.9);
    writeFileSync(join(dir, "script.mp4"), `ffconcat version 1.0\nfile '${join(dir, "elsewhere/one.ts")}'\n`);
    copyFileSync(join(dir, "list.m3u8"), join(dir, "hls.mp4"));
    for (const name of ["script.mp4", "hls.mp4", "list.m3u8"]) {
      const got = join_([join(dir, name)]);
      expect(got.status, name).not.toBe(0);
      expect(got.stderr, name).toMatch(/Impossible to open/);
    }
    expect(() => listOfFiles(["/a\nfile b"])).toThrow(/line break/);
  });

  it("is asked for the same way whatever formats are allowed", () => {
    expect(openedAlone(["-ss", "1", "-i", "/a.mp4", "-f", "concat", "-i", "/list.txt"], ["/a.mp4"])).toEqual(["-ss", "1", ...fileInput("/a.mp4"), "-f", "concat", "-i", "/list.txt"]);
    expect(withoutWhitelists(["-ss", "1", ...fileInput("/a.mp4"), "-vn"])).toEqual(["-ss", "1", "-i", "/a.mp4", "-vn"]);
  });
});
