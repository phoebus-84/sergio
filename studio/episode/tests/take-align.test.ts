import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validateWordTiming } from "@studio/contracts/src/word-timing.mjs";
import { alignTake } from "../src/take-align.js";
import { AlignError, MOST_SOUND_BYTES, ownSound } from "../src/speech-align.js";
import { sha256, specEpisode } from "../src/testing.js";

/**
 * alignTake (avg-8hs.2) on a poetry-short episode whose takes are real audio
 * (ffmpeg: a tone, a 0.6 s pause, a tone). The voice worker is a local fake
 * answering POST /align; ElevenLabs is a local fake of its API.
 */

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let worker: Server;
let workerUrl: string;
let workerAnswers: ((body: any) => { status: number; body: unknown })[];
const workerCalls: any[] = [];
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
const at = (relative: string) => join(dir(), relative);
const takes = () => JSON.parse(readFileSync(at("artifacts/narration/takes.json"), "utf-8"));

/** A take: tone, 0.6 s of silence, tone — `seconds` long in all. */
function audio(path: string, _take: string, seconds: number): void {
  const half = ((seconds - 0.6) / 2).toFixed(3);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `sine=frequency=300:duration=${half}`,
    "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.6",
    "-f", "lavfi", "-i", `sine=frequency=300:duration=${half}`,
    "-filter_complex", "[0:a]aresample=24000[a];[2:a]aresample=24000[c];[a][1:a][c]concat=n=3:v=0:a=1", "-ac", "1", path]);
}

/** The worker's answer: the text's words, spread evenly over `seconds`, punctuation dropped as Qwen does. */
const evenly = (seconds: number) => (body: any) => {
  const tokens = String(body.text).split(/\s+/).map((t) => t.replace(/[.,;:!?]/g, ""));
  const step = seconds / tokens.length;
  return { status: 200, body: { words: tokens.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })), model: "mlx-community/Qwen3-ForcedAligner-0.6B-8bit", language: "English" } };
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "take-align-"));
  specEpisode(dir(), REF, { audio });
  workerAnswers = [];
  workerCalls.length = 0;
  worker = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      workerCalls.push({ path: req.url, ...body });
      const answer = (workerAnswers.shift() ?? evenly(2.6))(body);
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
  workerUrl = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  worker.closeAllConnections();
  await new Promise<void>((resolve) => worker.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

describe("alignTake with the local aligner", () => {
  it("writes the take's WordTiming and points takes.json at it, changing nothing else", async () => {
    const before = takes();
    const result = await alignTake(dir(), { take: "light", language: "en", workerUrl });
    expect(workerCalls).toEqual([{ path: "/align", audio_path: at("assets/takes/light.wav"), text: "Light falls across the quiet room.", language: "en" }]);
    expect(result.path).toBe("artifacts/timing/light.json");
    const timing = JSON.parse(readFileSync(at(result.path), "utf-8"));
    expect(timing).toEqual(result.timing);
    expect(validateWordTiming(timing, { audioHash: before.takes[0].audio.hash })).toEqual([]);
    expect(timing.words.map((w: { text: string }) => w.text)).toEqual(["Light", "falls", "across", "the", "quiet", "room."]);
    expect(timing.alignment).toMatchObject({ provider: "qwen-local", model: "mlx-community/Qwen3-ForcedAligner-0.6B-8bit", method: "forced" });
    expect(timing.language).toBe("en");
    expect(timing.speech).toHaveLength(2);
    // No word runs into the 0.6 s pause in the middle.
    const [pauseStart, pauseEnd] = [timing.speech[0][1], timing.speech[1][0]];
    for (const w of timing.words) expect(w.end <= pauseStart + 0.001 || w.start >= pauseEnd - 0.001).toBe(true);
    expect(result.pauses).toHaveLength(1);
    expect(result.pauses[0]).toBeGreaterThan(0.5);
    // The voice's energy, 30 samples a second, for the actor's mouth: loud in the tones, nothing in the pause.
    expect(timing.energy.rate).toBe(30);
    expect(timing.energy.values).toHaveLength(Math.round(timing.audio.durationSeconds * 30));
    expect(Math.max(...timing.energy.values)).toBe(1);
    const sample = (t: number) => timing.energy.values[Math.floor(t * 30)];
    expect(sample(0.5)).toBeGreaterThan(0.5);
    expect(sample((pauseStart + pauseEnd) / 2)).toBe(0);
    expect(sample(2.2)).toBeGreaterThan(0.5);

    const after = takes();
    expect(after.takes[0].timing).toEqual({ path: "artifacts/timing/light.json", hash: sha256(readFileSync(at(result.path))) });
    expect({ ...after, takes: after.takes.slice(1) }).toEqual({ ...before, takes: before.takes.slice(1) });
    expect({ ...after.takes[0], timing: null }).toEqual({ ...before.takes[0], timing: null });
  });

  it("keeps what another alignment wrote to takes.json meanwhile", async () => {
    // While "light" is being aligned, "cup" finishes and takes.json names its new timing.
    workerAnswers.push((body) => {
      const doc = takes();
      doc.takes[1].timing = { path: "artifacts/timing/cup.json", hash: `sha256:${"c".repeat(64)}` };
      writeFileSync(at("artifacts/narration/takes.json"), `${JSON.stringify(doc, null, 2)}\n`);
      return evenly(2.6)(body);
    });
    await alignTake(dir(), { take: "light", language: "en", workerUrl });
    const after = takes();
    expect(after.takes[0].timing.path).toBe("artifacts/timing/light.json");
    expect(after.takes[1].timing).toEqual({ path: "artifacts/timing/cup.json", hash: `sha256:${"c".repeat(64)}` });
  });

  it("refuses a take's audio that is a link out of the episode", async () => {
    const outside = join(root, "elsewhere.wav");
    copyFileSync(at("assets/takes/light.wav"), outside);
    unlinkSync(at("assets/takes/light.wav"));
    symlinkSync(outside, at("assets/takes/light.wav"));
    await expect(alignTake(dir(), { take: "light", language: "en", workerUrl })).rejects.toMatchObject({ code: "no-such-take" });
    expect(workerCalls).toEqual([]);
  });

  it("tells a worker that failed from one that is not there", async () => {
    const code = (p: Promise<unknown>) => p.then(() => "none", (e) => (e instanceof AlignError ? e.code : String(e)));
    workerAnswers.push(() => ({ status: 503, body: { error: "HTTP error", detail: [{ msg: "could not download the model", type: "model-unavailable" }] } }));
    expect(await code(alignTake(dir(), { take: "light", language: "en", workerUrl }))).toBe("model-unavailable");
    workerAnswers.push(() => ({ status: 500, body: "Internal Server Error" }));
    expect(await code(alignTake(dir(), { take: "light", language: "en", workerUrl }))).toBe("aligner-failed");
  });

  it("says which words it could not place", async () => {
    workerAnswers.push(() => ({ status: 200, body: { words: [
      { text: "Light", start: 0, end: 0.3 }, { text: "falls", start: 0.3, end: 0.6 }, { text: "across", start: 0.6, end: 0.9 },
      { text: "the", start: 0.9, end: 1 }, { text: "quiet", start: 1.6, end: 2 }, { text: "room", start: 2, end: 2.5 },
    ], model: "m", language: "English" } }));
    // One of six would be over the limit: a text with an extra word nobody said.
    const take = takes();
    take.takes[0].text = "Light falls across the very quiet room and the bright window.";
    writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(take, null, 2));
    await expect(alignTake(dir(), { take: "light", language: "en", workerUrl })).rejects.toMatchObject({ code: "alignment-mismatch" });
  });

  it("refuses what it cannot align, writing nothing", async () => {
    const before = readFileSync(at("artifacts/narration/takes.json"), "utf-8");
    const code = (p: Promise<unknown>) => p.then(() => "none", (e) => (e instanceof AlignError ? e.code : String(e)));
    expect(await code(alignTake(dir(), { take: "nobody", language: "en", workerUrl }))).toBe("no-such-take");
    expect(await code(alignTake(dir(), { take: "light", workerUrl }))).toBe("no-language");
    workerAnswers.push(() => ({ status: 422, body: { error: "HTTP error", detail: [{ msg: "the audio lasts 301.0 s", type: "too-long" }] } }));
    expect(await code(alignTake(dir(), { take: "light", language: "en", workerUrl }))).toBe("too-long");
    expect(await code(alignTake(dir(), { take: "light", language: "en", workerUrl: "http://127.0.0.1:9" }))).toBe("worker-unreachable");
    writeFileSync(at("assets/takes/light.wav"), "edited by hand");
    expect(await code(alignTake(dir(), { take: "light", language: "en", workerUrl }))).toBe("audio-changed");
    expect(readFileSync(at("artifacts/narration/takes.json"), "utf-8")).toBe(before);
  });
});

describe("alignTake with ElevenLabs", () => {
  let api: Server;
  let baseUrl: string;
  let apiCalls = 0;
  beforeEach(async () => {
    apiCalls = 0;
    api = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        apiCalls++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ words: ["Light", "falls", "across", "the", "quiet", "room."].map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.35, loss: 0.1 })), loss: 0.1 }));
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  });
  afterEach(async () => {
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  });

  it("aligns through the caller's spend function, at the take's minutes", async () => {
    const paid: number[] = [];
    const result = await alignTake(dir(), {
      take: "light", language: "en", provider: "elevenlabs",
      elevenlabs: { apiKey: "sk_test", baseUrl, pay: async (minutes, call) => { paid.push(minutes); return call(); } },
    });
    expect(paid).toEqual([2.6 / 60]);
    expect(apiCalls).toBe(1);
    expect(result.timing.alignment).toMatchObject({ provider: "elevenlabs", model: "forced-alignment", method: "forced" });
    expect(workerCalls).toEqual([]);
  });

  it("sends nothing without a key, or when the spend function refuses", async () => {
    await expect(alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs" })).rejects.toMatchObject({ code: "no-key" });
    const refuse = async () => { throw new AlignError("budget", "the budget cannot hold $0.0003"); };
    await expect(alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay: refuse } }))
      .rejects.toMatchObject({ code: "budget" });
    expect(apiCalls).toBe(0);
  });

  describe("what it is priced by", () => {
    /** A take of `seconds` of sound, whose list says `said`, and whose file's own header says it holds `held` seconds. */
    const lyingTake = (seconds: number, said: number, held: number) => {
      const file = at("artifacts/narration/long.wav");
      mkdirSync(dirname(file), { recursive: true });
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=440:duration=${seconds}`, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", file]);
      const bytes = readFileSync(file);
      bytes.writeUInt32LE(held * 32_000, bytes.indexOf("data") + 4);
      writeFileSync(file, bytes);
      const doc = takes();
      const take = doc.takes.find((t: { id: string }) => t.id === "light");
      take.audio = { ...take.audio, path: "artifacts/narration/long.wav", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, durationSeconds: said };
      writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
    };
    const priced = async () => {
      let minutes = 0;
      const real = globalThis.fetch;
      let sent = 0;
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        if (init?.body instanceof FormData) {
          const wav = Buffer.from(await (init.body.get("file") as Blob).arrayBuffer());
          sent = (wav.length - 44) / wav.readUInt32LE(28) / 60;
        }
        return real(url, init);
      }) as typeof fetch;
      try {
        await alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay: async (given, call) => { minutes = given; return call(); } } }).catch(() => undefined);
      } finally {
        globalThis.fetch = real;
      }
      return { minutes, sent };
    };

    /** The words of the take's text, each at a time of its own, as the provider says them; `last` begins the last. */
    const answers = (last: number) => {
      const words = ["Light", "falls", "across", "the", "quiet", "room."].map((text, i, all) => (i === all.length - 1 ? { text, start: last, end: last + 0.6, loss: 0.1 } : { text, start: i * 0.4, end: i * 0.4 + 0.35, loss: 0.1 }));
      api.removeAllListeners("request");
      api.on("request", (req, res) => { req.resume(); req.on("end", () => { apiCalls++; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ words, loss: 0.1 })); }); });
    };
    const paidAlign = async (asked: number[] = []) => alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay: async (minutes, call) => { asked.push(minutes); return call(); } } });

    it.each(["a WAV recorded as 3 s of 5", "a WAV recorded 0.2 s short", "an MP3 whose rate falls, reckoned at a third of its sound"])("is refused, unpaid, where the take is recorded shorter than its sound, whose last words would all be put at its end: %s", async (which) => {
      if (which.startsWith("a WAV")) lyingTake(5, which.includes("0.2") ? 4.8 : 3, 5); else reckonedTake("160k", "32k");
      answers(3.6);
      const before = readFileSync(at("artifacts/narration/takes.json"), "utf-8");
      const asked: number[] = [];
      await expect(paidAlign(asked)).rejects.toMatchObject({ code: "audio-changed", message: expect.stringMatching(/^take "light" is recorded as [\d.]+ s, and its sound lasts [\d.]+ s.*register it again.*Nothing was reserved or sent$/) });
      expect([asked, apiCalls]).toEqual([[], 0]);
      expect(readFileSync(at("artifacts/narration/takes.json"), "utf-8")).toBe(before);
    });

    it.each([["as long as its sound", 5], ["a frame shorter than its sound", 4.936], ["longer than its sound", 9]])("keeps every word where the provider heard it, where the take is recorded %s", async (_how, said) => {
      lyingTake(5, said, 5);
      answers(3.6);
      const { timing } = await paidAlign();
      const words = timing.words as { text: string; start: number; end: number }[];
      expect(words.map(({ text, start, end }) => [text, start, end])).toEqual([["Light", 0, 0.35], ["falls", 0.4, 0.75], ["across", 0.8, 1.15], ["the", 1.2, 1.55], ["quiet", 1.6, 1.95], ["room.", 3.6, 4.2]]);
    });

    it("is the sound the engine sends, whatever longer the take's record says it lasts", async () => {
      lyingTake(6, 60, 6);
      const { minutes, sent } = await priced();
      expect(minutes).toBeCloseTo(0.1, 6);
      expect(sent).toBeCloseTo(minutes, 9);
    });

    /** A take whose file has no length of its own to say: an MP3 whose rate changes, of which FFprobe reckons a length from its first seconds, as the take's record then says. */
    const reckonedTake = (first: string, then: string) => {
      const file = at("artifacts/narration/rates.mp3");
      mkdirSync(dirname(file), { recursive: true });
      const part = (seconds: number, rate: string) => execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `sine=440:duration=${seconds}:sample_rate=44100`, "-ac", "1", "-c:a", "libmp3lame", "-b:a", rate, "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", "-"]);
      const bytes = Buffer.concat([part(1, first), part(5, then)]);
      writeFileSync(file, bytes);
      const reckoned = Math.round(1000 * Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf-8" }))) / 1000;
      const doc = takes();
      const take = doc.takes.find((t: { id: string }) => t.id === "light");
      take.audio = { ...take.audio, path: "artifacts/narration/rates.mp3", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, durationSeconds: reckoned };
      writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
      return reckoned;
    };

    it("is what the silences are measured on: the timing ends where the sound that was paid does", async () => {
      const reckoned = reckonedTake("32k", "160k");
      let seconds = 0;
      const { timing } = await alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay: async (minutes, call) => { seconds = minutes * 60; return call(); } } });
      expect(seconds).toBeGreaterThan(5.9);
      expect(seconds).toBeLessThan(6.2);
      expect(Math.abs(reckoned - seconds)).toBeGreaterThan(2);
      expect((timing.speech as [number, number][]).at(-1)![1]).toBeCloseTo(seconds, 2);
    });

    it.skipIf(process.platform === "win32")("is all measured before anything is reserved: FFmpeg is not asked again once the call is paid, and one that fails costs nothing", async () => {
      const bin = mkdtempSync(join(root, "asked-"));
      const asked = () => readFileSync(join(bin, "ran"), "utf-8").trim().split("\n").length;
      const named = (name: string, refuses: string) => {
        const real = execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf-8" }).trim();
        writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> "${bin}/ran"\ncase "$*" in ${refuses}) echo 'no more memory' >&2; exit 1 ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
        vi.stubEnv(`${name.toUpperCase()}_PATH`, join(bin, name));
      };
      named("ffmpeg", "nothing");
      named("ffprobe", "nothing");
      const temporary = mkdtempSync(join(root, "temporary-"));
      vi.stubEnv("TMPDIR", temporary);
      let before = 0;
      const align = () => alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay: async (_minutes, call) => { before = asked(); return call(); } } });
      await align();
      expect(before).toBeGreaterThan(0);
      expect(asked()).toBe(before);
      expect(readdirSync(temporary)).toEqual([]);
      for (const step of ["*silencedetect*", "*\"s16le -\""]) {
        [before, apiCalls] = [0, 0];
        named("ffmpeg", step);
        await expect(align()).rejects.toMatchObject({ code: "bad-audio", message: expect.stringContaining("light.wav") });
        expect([before, apiCalls]).toEqual([0, 0]);
        expect(readdirSync(temporary), "the sound's copy is not left there").toEqual([]);
      }
    });

    it("keeps every sample of a WAV of 16 or 24 bits, and leaves no file of it", async () => {
      const files = () => [...readdirSync(dir(), { recursive: true, encoding: "utf-8" }).filter((name) => !/timing|takes\.json/.test(name)).sort(), ...readdirSync(temporary)];
      const temporary = mkdtempSync(join(root, "temporary-"));
      vi.stubEnv("TMPDIR", temporary);
      const before = files();
      for (const [codec, bits] of [["pcm_s16le", 16], ["pcm_s24le", 24]] as const) {
        const file = join(root, `${bits}.wav`);
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:duration=1:sample_rate=44100", "-ac", "2", "-c:a", codec, "-fflags", "+bitexact", "-flags", "+bitexact", file]);
        const bytes = readFileSync(file);
        const { wav, seconds, notes } = await ownSound(file, { mostSeconds: 5 });
        expect(notes).toEqual([]);
        expect([seconds, wav.readUInt16LE(34), wav.readUInt32LE(24), wav.readUInt16LE(22)]).toEqual([1, bits, 44_100, 2]);
        expect(wav.subarray(44).equals(bytes.subarray(bytes.indexOf("data") + 8))).toBe(true);
      }
      expect((await ownSound(join(root, "16.wav"), { mostSeconds: 0.1 })).seconds).toBeGreaterThan(0.1);
      await expect(ownSound(join(root, "16.wav"), { mostSeconds: 5, mostBytes: 1000 })).rejects.toMatchObject({ code: "too-long" });
      expect(files()).toEqual(before);
    });

    it("says what of the sound was converted", async () => {
      const made = async (codec: string, ...more: string[]) => {
        const file = join(root, "other.wav");
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:duration=1:sample_rate=44100", "-c:a", codec, ...more, file]);
        const { wav, notes } = await ownSound(file, { mostSeconds: 5 });
        return { channels: wav.readUInt16LE(22), rate: wav.readUInt32LE(24), bits: wav.readUInt16LE(34), notes: notes.join("; ") };
      };
      expect(await made("pcm_f32le")).toMatchObject({ bits: 24, notes: expect.stringMatching(/^its samples, floating point, were sent as 24 bits$/) });
      expect(await made("pcm_s32le")).toMatchObject({ bits: 24, notes: expect.stringMatching(/^its samples, 32 bits, were sent as 24 bits$/) });
      expect(await made("pcm_s16le", "-ac", "6")).toMatchObject({ channels: 2, notes: expect.stringMatching(/^its 6 channels were mixed into 2$/) });
      expect(await made("pcm_s16le", "-ar", "4000")).toMatchObject({ rate: 8000, notes: expect.stringMatching(/^it was sent at 8000 Hz, not at its own 4000$/) });
    });

    it("is refused before anything is reserved where it is longer than an hour", async () => {
      const file = at("artifacts/narration/hours.mp3");
      mkdirSync(dirname(file), { recursive: true });
      // Silence at 8 kHz: some 4 MB, and 58 decoded.
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono:d=3603", "-c:a", "libmp3lame", "-b:a", "8k", file]);
      const doc = takes();
      const take = doc.takes.find((t: { id: string }) => t.id === "light");
      take.audio = { ...take.audio, path: "artifacts/narration/hours.mp3", hash: `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}` };
      writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
      let asked = 0;
      const pay = async <T>(_minutes: number, call: () => Promise<T>) => { asked += 1; return call(); };
      await expect(alignTake(dir(), { take: "light", language: "en", provider: "elevenlabs", elevenlabs: { apiKey: "sk_test", baseUrl, pay } }))
        .rejects.toMatchObject({ code: "too-long", message: expect.stringContaining("60 minutes") });
      expect([asked, apiCalls]).toEqual([0, 0]);
    }, 60_000);

    it("is refused before anything is reserved where it, or its file, is larger than is taken, however small the file", async () => {
      const file = join(root, "long.mp3");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=20", "-c:a", "libmp3lame", "-b:a", "32k", file]);
      const mostBytes = 1024 * 1024;
      expect(statSync(file).size).toBeLessThan(mostBytes);
      await expect(ownSound(file, { mostSeconds: 3600, mostBytes })).rejects.toMatchObject({ code: "too-long", message: expect.stringMatching(/decoded more than 1 MB.*Nothing was reserved or sent/) });
      await expect(ownSound(file, { mostSeconds: 3600, mostBytes: 1000 })).rejects.toMatchObject({ code: "too-long", message: expect.stringMatching(/a file of more than/) });
      // The most is what a take may be: a WAV that is one is never refused for it.
      expect(MOST_SOUND_BYTES).toBe(256 * 1024 * 1024);
      expect((await ownSound(file, { mostSeconds: 3600 })).seconds).toBeGreaterThan(19);
    });

    it.skipIf(process.platform === "win32")("is read of no pipe, which is not waited on, nor of a folder", async () => {
      const pipe = join(root, "pipe.wav");
      execFileSync("mkfifo", [pipe]);
      for (const file of [pipe, root]) await expect(ownSound(file, { mostSeconds: 5 })).rejects.toMatchObject({ code: "bad-audio", message: expect.stringMatching(/a folder, a pipe or a device|EISDIR/) });
    });

    it("is never less than what is sent, where the file says it holds less than it does", async () => {
      lyingTake(6, 6, 1);
      const { minutes, sent } = await priced();
      expect(minutes).toBeGreaterThan(0);
      expect(sent).toBeCloseTo(minutes, 9);
      const { seconds, notes } = await ownSound(at("artifacts/narration/long.wav"), { mostSeconds: 60 });
      expect(seconds).toBeCloseTo(1, 1);
      expect(notes).toEqual([expect.stringMatching(/cut to what it declares.*says 1\.0 s/)]);
    });

    describe.skipIf(process.platform === "win32")("as FFmpeg is asked", () => {
      /** FFmpeg and ffprobe, each after `before`; FFmpeg then says how large what it wrote is. */
      const between = (before: string) => {
        const bin = mkdtempSync(join(root, "bin-"));
        for (const program of ["ffmpeg", "ffprobe"]) {
          const real = execFileSync("sh", ["-c", `command -v ${program}`], { encoding: "utf-8" }).trim();
          writeFileSync(join(bin, program), `#!/bin/sh\n${before}\n"${real}" "$@"\ncode=$?\nfor last; do :; done\n[ ${program} = ffmpeg ] && wc -c < "$last" >> "${bin}/wrote"\nexit $code\n`, { mode: 0o755 });
        }
        // Named by no variable: an empty one names none.
        for (const name of ["FFMPEG_PATH", "FFPROBE_PATH"]) vi.stubEnv(name, "");
        vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
        return () => Number(readFileSync(join(bin, "wrote"), "utf-8"));
      };
      const silence = (name: string, seconds: number, layout = "stereo") => {
        const file = join(root, name);
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `anullsrc=r=48000:cl=${layout}:d=${seconds}`, "-c:a", "libmp3lame", "-b:a", "32k", file]);
        return file;
      };

      it("it is the one FFMPEG_PATH and FFPROBE_PATH name, with none on the PATH", async () => {
        const file = silence("two.mp3", 2);
        const bin = mkdtempSync(join(root, "named-"));
        for (const program of ["ffmpeg", "ffprobe"]) {
          const real = execFileSync("sh", ["-c", `command -v ${program}`], { encoding: "utf-8" }).trim();
          writeFileSync(join(bin, `my-${program}`), `#!/bin/sh\necho ${program} >> "${bin}/ran"\nexec "${real}" "$@"\n`, { mode: 0o755 });
          vi.stubEnv(`${program.toUpperCase()}_PATH`, join(bin, `my-${program}`));
        }
        vi.stubEnv("PATH", bin);
        expect((await ownSound(file, { mostSeconds: 60 })).seconds).toBeCloseTo(2, 0);
        expect(readFileSync(join(bin, "ran"), "utf-8")).toBe("ffprobe\nffmpeg\n");
      });

      it("no more is written on the disk than is taken of one sound", async () => {
        const file = silence("long.mp3", 60);
        const wrote = between(":");
        const mostBytes = 1024 * 1024;
        await expect(ownSound(file, { mostSeconds: 3600, mostBytes })).rejects.toMatchObject({ code: "too-long" });
        expect(wrote()).toBeGreaterThan(mostBytes);
        expect(wrote()).toBeLessThan(mostBytes * 1.5);
      });

      it("what is measured and decoded is what was read of the file, whatever is put there meanwhile", async () => {
        const [file, other] = [silence("two.mp3", 2), silence("nine.mp3", 9, "mono")];
        between(`cp "${other}" "${file}"`);
        const { seconds, wav } = await ownSound(file, { mostSeconds: 60 });
        expect(seconds).toBeLessThan(3);
        expect(wav.readUInt16LE(22)).toBe(2);
        expect(readFileSync(file).equals(readFileSync(other))).toBe(true);
      });
    });

    it("is not said to be cut where nothing was: a chunk after the sound, or a length a recorder did not know", async () => {
      const file = join(root, "tagged.wav");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:duration=1", "-c:a", "pcm_s16le", file]);
      const bytes = readFileSync(file);
      const note = Buffer.concat([Buffer.from("note"), Buffer.from([0, 0x40, 0, 0]), Buffer.alloc(0x4000)]);
      writeFileSync(file, Buffer.concat([bytes, note]));
      expect((await ownSound(file, { mostSeconds: 5 })).notes).toEqual([]);
      bytes.writeUInt32LE(0xffffffff, bytes.indexOf("data") + 4);
      writeFileSync(file, bytes);
      expect(await ownSound(file, { mostSeconds: 5 })).toMatchObject({ seconds: 1, notes: [] });
    });
  });
});

describe("alignTake with the words a synthesis returned", () => {
  /** A synthesis record about the take's audio, with the take's words spread evenly. */
  const record = (extra: Record<string, unknown> = {}) => {
    const take = takes().takes.find((t: { id: string }) => t.id === "light");
    const tokens = String(take.text).split(/\s+/);
    const step = 2.6 / tokens.length;
    mkdirSync(at("artifacts/narration"), { recursive: true });
    writeFileSync(at("artifacts/narration/light.synthesis.json"), JSON.stringify({
      provider: "fake-tts", model: "fake-model-1",
      wavSha256: String(take.audio.hash).replace(/^sha256:/, ""),
      words: tokens.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })),
      ...extra,
    }));
    return tokens;
  };

  it("times the take from its synthesis record, calling no aligner", async () => {
    const tokens = record();
    const result = await alignTake(dir(), { take: "light", language: "en", provider: "synthesis" });
    expect(result.timing.words.map((w) => w.text)).toEqual(tokens);
    expect(result.timing.alignment).toMatchObject({ provider: "fake-tts", model: "fake-model-1", method: "forced" });
    expect(validateWordTiming(result.timing)).toEqual([]);
    expect(takes().takes.find((t: { id: string }) => t.id === "light").timing.path).toBe(result.path);
    expect(workerCalls).toEqual([]);
  });

  it("says so when no record is about this audio, or it has no words", async () => {
    await expect(alignTake(dir(), { take: "light", language: "en", provider: "synthesis" })).rejects.toMatchObject({ code: "no-synthesis" });
    record({ wavSha256: "0".repeat(64) });
    await expect(alignTake(dir(), { take: "light", language: "en", provider: "synthesis" })).rejects.toMatchObject({ code: "no-synthesis" });
    record({ words: [] });
    await expect(alignTake(dir(), { take: "light", language: "en", provider: "synthesis" })).rejects.toThrow(/no word timings/);
    expect(workerCalls).toEqual([]);
  });
});

describe("a timing that has no place in the episode", () => {
  const outside = () => join(root, "elsewhere");
  beforeEach(() => mkdirSync(outside()));

  it.each([
    ["its folder leads out", () => { rmSync(at("artifacts/timing"), { recursive: true, force: true }); symlinkSync(outside(), at("artifacts/timing"), "dir"); }],
    ["the document names one through a folder that leads out", () => {
      symlinkSync(outside(), at("artifacts/away"), "dir");
      const doc = takes();
      doc.takes[0].timing = { path: "artifacts/away/light.json", hash: `sha256:${"a".repeat(64)}` };
      writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
    }],
    ["it is itself a link to a file not there yet", () => {
      mkdirSync(at("artifacts/timing"), { recursive: true });
      rmSync(at("artifacts/timing/light.json"), { force: true });
      symlinkSync(join(outside(), "light.json"), at("artifacts/timing/light.json"));
    }],
  ])("is refused before the aligner is asked, and the document stays as it was: %s", async (_what, arrange) => {
    arrange();
    const before = readFileSync(at("artifacts/narration/takes.json"), "utf-8");
    await expect(alignTake(dir(), { take: "light", language: "en", workerUrl })).rejects.toMatchObject({ name: "AlignError", code: "no-such-take", message: expect.stringMatching(/symbolic link/) });
    expect(workerCalls).toEqual([]);
    expect(readdirSync(outside())).toEqual([]);
    expect(readFileSync(at("artifacts/narration/takes.json"), "utf-8")).toBe(before);
  });
});
