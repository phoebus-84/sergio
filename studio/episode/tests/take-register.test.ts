import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { alignTake } from "../src/take-align.js";
import { registerTake, RegisterTakeError, takesAlongside, takesFollowing, type RegisterTakeOptions } from "../src/take-register.js";
import { sha256 } from "../src/testing.js";
import { fedPipe } from "./fed-pipe.js";

/**
 * registerTake (avg-dcf.6.6): a speech tool's file becomes a take of
 * artifacts/narration/takes.json, in its unit — and then aligns.
 */

let root: string;
/** A path with its folder resolved, whatever is at it. */
const realOf = (file: string) => (typeof file === "string" && existsSync(dirname(file)) ? join(realpathSync(dirname(file)), basename(file)) : file);
const at = (relative: string) => join(root, relative);
const takes = () => JSON.parse(readFileSync(at("artifacts/narration/takes.json"), "utf-8"));
const QWEN = { provider: "qwen3-tts-local", voiceId: "Vivian" };

/** A tone `seconds` long, at `relative`. */
function tone(relative: string, seconds: number, frequency = 300): void {
  mkdirSync(join(root, relative, ".."), { recursive: true });
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=${seconds}`, "-ac", "1", "-ar", "24000", at(relative)]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "take-register-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("registerTake", () => {
  it("makes the file a take: copied to assets/takes, hashed, measured, in a new unit", async () => {
    tone("artifacts/narration/titolo.wav", 2);
    const out = await registerTake(root, { take: "titolo", audio: "artifacts/narration/titolo.wav", text: "Il lampo, di Giovanni Pascoli.", language: "it", voice: QWEN, unit: { id: "recital" } });
    const hash = sha256(readFileSync(at("artifacts/narration/titolo.wav")));
    expect(out.audioPath).toBe(`assets/takes/titolo.${hash.slice(7, 15)}.wav`);
    expect(readFileSync(at(out.audioPath))).toEqual(readFileSync(at("artifacts/narration/titolo.wav")));
    const doc = takes();
    expect(doc.takes).toEqual([{
      id: "titolo",
      audio: { path: out.audioPath, hash, durationSeconds: expect.closeTo(2, 1) },
      text: "Il lampo, di Giovanni Pascoli.",
      language: "it",
      voice: QWEN,
      registeredFrom: "artifacts/narration/titolo.wav",
    }]);
    expect(doc.units).toEqual([{ id: "recital", sequence: [{ take: "titolo" }] }]);
  });

  it("keeps every take of registrations made at once, and the sound each names", async () => {
    tone("a.wav", 0.2, 300);
    tone("b.wav", 0.2, 500);
    const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
    await registerTake(root, { take: "again", audio: "a.wav", text: "a", voice: QWEN });
    await Promise.all([
      ...ids.map((take) => registerTake(root, { take, audio: "a.wav", text: take, voice: QWEN, unit: { id: "u", pauseBefore: 1 } })),
      ...["b", "a", "b", "a"].map((name) => registerTake(root, { take: "again", audio: `${name}.wav`, text: name, voice: QWEN })),
    ]);
    const doc = takes();
    expect(doc.takes.map((take: { id: string }) => take.id).sort()).toEqual(["again", ...ids]);
    expect(doc.units[0].sequence.map((entry: { take: string }) => entry.take).sort()).toEqual(ids);
    for (const { audio } of doc.takes) expect(sha256(readFileSync(at(audio.path)))).toBe(audio.hash);
    expect(readdirSync(at("assets/takes")).filter((name) => name.startsWith("again."))).toHaveLength(1);
  });

  /** Who asks, and what happens once the file and the document were read, before the locks. */
  const meanwhile = (what: () => void) => {
    let read = 0;
    return { get signal() { read += 1; if (read === 1) what(); return undefined; } };
  };

  it("is refused, to be asked again, when the line is spoken again meanwhile: its text was for the sound it named", async () => {
    tone("artifacts/narration/n1.wav", 0.2, 300);
    tone("next.wav", 0.4, 500);
    const ask = { take: "t1", audio: "artifacts/narration/n1.wav", text: "Line 1.", voice: QWEN };
    await registerTake(root, ask);
    const was = [readFileSync(at("artifacts/narration/takes.json"), "utf-8"), readdirSync(at("assets/takes"))];
    for (const change of [() => writeFileSync(at("artifacts/narration/n1.wav"), readFileSync(at("next.wav"))), () => rmSync(at("artifacts/narration/n1.wav"))]) {
      const refused = await registerTake(root, { ...ask, by: meanwhile(change) }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(RegisterTakeError);
      expect(refused).toMatchObject({ code: "line-changed", retryable: true, message: expect.stringMatching(/n1\.wav .*spoken again.*nothing was registered.*ask again/i) });
      expect([readFileSync(at("artifacts/narration/takes.json"), "utf-8"), readdirSync(at("assets/takes"))]).toEqual(was);
      tone("artifacts/narration/n1.wav", 0.2, 300);
    }
  });

  describe("whose file is swapped after it was checked", () => {
    const elsewhere = () => mkdtempSync(join(tmpdir(), "take-elsewhere-"));
    const ask = (read: RegisterTakeOptions["read"], audio = "artifacts/narration/n1.wav") => registerTake(root, { take: "t1", audio, text: "a", voice: QWEN, read });
    const nothingWritten = () => expect([existsSync(at("artifacts/narration/takes.json")), existsSync(at("assets"))]).toEqual([false, false]);

    // Where the system says where an open file is (Linux), and as where it does not.
    it.each([[undefined], [false]])("for a link to a file outside, the file's own or a folder's, is refused, with nothing of it registered (%s)", async (kernelPlace) => {
      const outside = elsewhere();
      try {
        tone("artifacts/narration/n1.wav", 0.2, 300);
        tone("theirs.wav", 0.4, 500);
        renameSync(at("theirs.wav"), join(outside, "n1.wav"));
        const file = () => { rmSync(at("artifacts/narration/n1.wav")); symlinkSync(join(outside, "n1.wav"), at("artifacts/narration/n1.wav")); };
        await expect(ask({ kernelPlace, beforeOpen: file })).rejects.toMatchObject({ code: "bad-audio" });
        nothingWritten();
        rmSync(at("artifacts/narration/n1.wav"));
        tone("artifacts/narration/n1.wav", 0.2, 300);
        const folder = () => { renameSync(at("artifacts/narration"), at("artifacts/before")); symlinkSync(outside, at("artifacts/narration"), "dir"); };
        await expect(ask({ kernelPlace, beforeOpen: folder })).rejects.toMatchObject({ code: "bad-audio" });
        expect([existsSync(at("artifacts/before/takes.json")), existsSync(at("assets")), readdirSync(outside)]).toEqual([false, false, ["n1.wav"]]);
      } finally {
        rmSync(outside, { recursive: true });
      }
    });

    it("for a pipe is refused, and nobody waits on it", async () => {
      tone("artifacts/narration/n1.wav", 0.2);
      await expect(ask({ beforeOpen: () => { rmSync(at("artifacts/narration/n1.wav")); execFileSync("mkfifo", [at("artifacts/narration/n1.wav")]); } })).rejects.toMatchObject({ code: "bad-audio", message: expect.stringContaining("not a regular file") });
      nothingWritten();
    });

    it("and back again before it is looked at is refused by the sound that is there, a line's or the take's own", async () => {
      tone("artifacts/narration/n1.wav", 0.2, 300);
      const { audioPath } = await registerTake(root, { take: "t1", audio: "artifacts/narration/n1.wav", text: "a", voice: QWEN });
      const doc = takes();
      renameSync(at(audioPath), at("assets/takes/t1.wav"));
      doc.takes[0].audio.path = "assets/takes/t1.wav";
      writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
      const was = readFileSync(at("artifacts/narration/takes.json"), "utf-8");
      tone("theirs.wav", 0.4, 500);
      for (const audio of ["artifacts/narration/n1.wav", "assets/takes/t1.wav"]) {
        const mine = readFileSync(at(audio));
        // What the read got is another file's; by the time the step looks, the first is back.
        const by = meanwhile(() => writeFileSync(at(audio), mine));
        await expect(registerTake(root, { take: "t1", audio, text: "b", voice: QWEN, by, read: { beforeOpen: () => writeFileSync(at(audio), readFileSync(at("theirs.wav"))) } }), audio).rejects.toMatchObject({ code: "line-changed" });
        expect([readFileSync(at("artifacts/narration/takes.json"), "utf-8"), readFileSync(at(audio))]).toEqual([was, mine]);
      }
    });
  });

  describe.skipIf(process.platform === "win32")("with a pipe where a file should be", () => {
    const LINE = "artifacts/narration/n1.wav";
    const TAKES = "artifacts/narration/takes.json";
    const ask = (more: Partial<RegisterTakeOptions> = {}) => registerTake(root, { take: "t1", audio: LINE, text: "a", voice: QWEN, ...more });
    /** The locks are free: another is made at once, waiting for none. */
    const goesThrough = async () => expect((await ask({ take: "t2", by: { waitMs: 0 } })).take.id).toBe("t2");

    it.each(["as it is opened under the locks", "before the locks"])("at its line's place, %s, is refused as a line that changed, and its locks are given back", async (when) => {
      tone(LINE, 0.2);
      const bytes = readFileSync(at(LINE));
      const open = fs.open;
      let pipe: ReturnType<typeof fedPipe> | undefined;
      const swap = () => { pipe ??= fedPipe(at(LINE), bytes); };
      // The last look opens the line by its path; the first read has by then been done.
      let isLast = false;
      const by = { get signal() { isLast = true; if (when === "before the locks") swap(); return undefined; } };
      fs.open = ((file: string, ...rest: unknown[]) => {
        if (isLast && when !== "before the locks" && realOf(file) === realOf(at(LINE))) swap();
        return (open as (...args: unknown[]) => void)(file, ...rest);
      }) as typeof fs.open;
      try {
        await expect(ask({ by })).rejects.toMatchObject({ code: "line-changed", retryable: true });
        expect(pipe).toBeDefined();
      } finally {
        fs.open = open;
        await pipe?.stop();
      }
      expect([existsSync(at(TAKES)), existsSync(at("assets/takes"))]).toEqual([false, false]);
      rmSync(at(LINE));
      writeFileSync(at(LINE), bytes);
      await goesThrough();
    });

    it("at the takes' document is refused, and so is a folder there; the document back, it is registered", async () => {
      tone(LINE, 0.2);
      await ask();
      const doc = readFileSync(at(TAKES));
      const pipe = fedPipe(at(TAKES), doc);
      try {
        await expect(ask({ take: "t2" })).rejects.toMatchObject({ code: "bad-take", retryable: false, message: expect.stringMatching(/^artifacts\/narration\/takes\.json is not read: .*not a regular file/) });
        const next = { path: LINE, replaced: readFileSync(at(LINE)), audio: Buffer.from("RIFF next"), extension: ".wav", record: { provider: "a", text: "b", durationSeconds: 1 } };
        await expect(takesFollowing(root, [next])).rejects.toMatchObject({ code: "bad-take" });
      } finally {
        await pipe.stop();
      }
      rmSync(at(TAKES));
      mkdirSync(at(TAKES));
      await expect(ask({ take: "t2" })).rejects.toMatchObject({ code: "bad-take", message: expect.not.stringContaining(root) });
      rmSync(at(TAKES), { recursive: true });
      writeFileSync(at(TAKES), doc);
      await goesThrough();
    });

    it("at a line's synthesis record is no record: it is registered with nothing of it", async () => {
      tone(LINE, 0.2);
      const binding = { role: "speech-from-text", rule: "unit", from: "a-channel/pipeline.yaml", provider: "elevenlabs", model: "elevenlabs:text-to-speech", declared: true, where: ["cloud"] };
      const record = JSON.stringify({ provider: "elevenlabs", wavSha256: sha256(readFileSync(at(LINE))).slice(7), binding });
      const file = at("artifacts/narration/n1.synthesis.json");
      writeFileSync(file, record);
      expect((await ask()).take.voice).toEqual({ ...QWEN, binding });
      const pipe = fedPipe(file, record);
      try {
        const { take, recordNotRead } = await ask();
        expect([take.voice, recordNotRead]).toEqual([QWEN, expect.stringMatching(/^artifacts\/narration\/n1\.synthesis\.json is not read: .*not a regular file/)]);
        // From its own file too: the record is the line's.
        expect((await ask({ audio: takes().takes[0].audio.path })).recordNotRead).toEqual(expect.stringContaining("n1.synthesis.json"));
      } finally {
        await pipe.stop();
      }
      // One of another sound, or none, says nothing.
      rmSync(file);
      expect(await ask()).not.toHaveProperty("recordNotRead");
      writeFileSync(file, record.replace(/"wavSha256":"."/, '"wavSha256":"x"').replace(sha256(readFileSync(at(LINE))).slice(7), "0".repeat(64)));
      expect(await ask()).not.toHaveProperty("recordNotRead");
    });

    it("a socket at the takes' document is told as a pipe is", async () => {
      tone(LINE, 0.2);
      const server = createNetServer();
      // Its address is short, whatever the temporary folder is called: it is bound from there.
      const here = process.cwd();
      process.chdir(at("artifacts/narration"));
      try {
        await new Promise<void>((resolve) => { server.listen("takes.json", resolve); });
      } finally {
        process.chdir(here);
      }
      try {
        await expect(ask()).rejects.toMatchObject({ code: "bad-take", message: expect.stringMatching(/^artifacts\/narration\/takes\.json is not read: .*not a regular file/) });
      } finally {
        await new Promise((resolve) => { server.close(resolve); });
      }
    });

    it("at the line, its result or its record, as one is chosen, leaves the takes with why", async () => {
      tone(LINE, 0.2);
      await ask();
      writeFileSync(at("to.wav"), "RIFF next");
      const RECORD = JSON.stringify({ provider: "a", text: "b", durationSeconds: 1 });
      writeFileSync(at("record.json"), RECORD);
      const asked = { dir: root, asset: "artifacts/narration/n1", file: { path: LINE, now: at(LINE), to: at("to.wav") }, record: at("record.json") };
      expect((await takesAlongside(asked))!.said).toEqual({ takes: ["t1"], left: null });
      for (const place of [LINE, "to.wav", "record.json"]) {
        const bytes = readFileSync(at(place));
        const pipe = fedPipe(at(place), bytes);
        try {
          expect((await takesAlongside(asked))!.said, place).toEqual({ takes: [], left: expect.stringContaining("could not be read") });
        } finally {
          await pipe.stop();
        }
        rmSync(at(place));
        writeFileSync(at(place), bytes);
      }
    });
  });

  it("is refused when its file is longer than a sound of a line can be", async () => {
    mkdirSync(at("artifacts/narration"), { recursive: true });
    writeFileSync(at("artifacts/narration/long.wav"), "RIFF");
    // A hole: it takes no room on the disk, and none in memory, since it is not read.
    truncateSync(at("artifacts/narration/long.wav"), 256 * 1024 * 1024 + 1);
    await expect(registerTake(root, { take: "t1", audio: "artifacts/narration/long.wav", text: "a", voice: QWEN })).rejects.toMatchObject({ code: "bad-audio", message: expect.stringContaining("over the 268435456") });
  });

  it("is registered when only the document moved meanwhile, and the other take with it", async () => {
    tone("artifacts/narration/n1.wav", 0.2, 300);
    await registerTake(root, { take: "t0", audio: "artifacts/narration/n1.wav", text: "0", voice: QWEN });
    const file = at("artifacts/narration/takes.json");
    const by = meanwhile(() => { const doc = takes(); doc.takes.push({ ...doc.takes[0], id: "t2" }); writeFileSync(file, JSON.stringify(doc)); });
    await registerTake(root, { take: "t1", audio: "artifacts/narration/n1.wav", text: "1", voice: QWEN, by });
    expect(takes().takes.map(({ id }: { id: string }) => id)).toEqual(["t0", "t2", "t1"]);
  });

  it("stays of its line when registered again from its own file", async () => {
    tone("artifacts/narration/n1.wav", 0.2);
    const { audioPath } = await registerTake(root, { take: "t1", audio: "artifacts/narration/n1.wav", text: "a", voice: QWEN });
    const { take } = await registerTake(root, { take: "t1", audio: audioPath, text: "b", voice: QWEN });
    expect([take.text, take.registeredFrom]).toEqual(["b", "artifacts/narration/n1.wav"]);
    const next = Buffer.from("RIFF next");
    const followed = await takesFollowing(root, [{ path: "artifacts/narration/n1.wav", replaced: readFileSync(at("artifacts/narration/n1.wav")), audio: next, extension: ".wav", record: { provider: "a", text: "c", durationSeconds: 1 } }]);
    expect(followed!.takes).toEqual(["t1"]);
    // One that never said its line does not begin to say its own file is it.
    const doc = takes();
    delete doc.takes[0].registeredFrom;
    writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
    expect((await registerTake(root, { take: "t1", audio: audioPath, text: "d", voice: QWEN })).take).not.toHaveProperty("registeredFrom");
  });

  it("is refused from its own file when it followed its line meanwhile", async () => {
    tone("artifacts/narration/n1.wav", 0.2);
    const { audioPath } = await registerTake(root, { take: "t1", audio: "artifacts/narration/n1.wav", text: "a", voice: QWEN });
    const by = meanwhile(() => { const doc = takes(); doc.takes[0].audio.path = "assets/takes/t1.next.wav"; doc.takes[0].text = "b"; writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc)); });
    await expect(registerTake(root, { take: "t1", audio: audioPath, text: "a, again", voice: QWEN, by })).rejects.toMatchObject({ code: "line-changed" });
    expect(takes().takes[0].text).toBe("b");
  });

  it("reads its sound where only the engine writes, which it does not", async () => {
    tone("reviews/references/r1/sound.wav", 0.2);
    const was = readFileSync(at("reviews/references/r1/sound.wav"));
    const { take } = await registerTake(root, { take: "t1", audio: "reviews/references/r1/sound.wav", text: "a", voice: QWEN });
    expect([take.registeredFrom, readFileSync(at("reviews/references/r1/sound.wav"))]).toEqual(["reviews/references/r1/sound.wav", was]);
    // Where only the engine reads too, by its name or through a link: not read.
    tone(".requests/sound.wav", 0.2);
    mkdirSync(at("linked"));
    symlinkSync(at(".requests/sound.wav"), at("linked/sound.wav"));
    for (const audio of [".requests/sound.wav", "linked/sound.wav"]) await expect(registerTake(root, { take: "t2", audio, text: "a", voice: QWEN })).rejects.toMatchObject({ code: "bad-audio", message: expect.stringContaining("only the engine reads") });
    expect(takes().takes).toHaveLength(1);
  });

  it("registers a take again from its own file, named as takes were before", async () => {
    tone("assets/takes/t1.wav", 0.2);
    await registerTake(root, { take: "t1", audio: "assets/takes/t1.wav", text: "a", voice: QWEN });
    const doc = takes();
    doc.takes[0].audio.path = "assets/takes/t1.wav";
    writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
    const again = await registerTake(root, { take: "t1", audio: "assets/takes/t1.wav", text: "a", voice: QWEN });
    expect([existsSync(at(again.audioPath)), existsSync(at("assets/takes/t1.wav"))]).toEqual([true, false]);
    expect((await registerTake(root, { take: "t1", audio: again.audioPath, text: "a", voice: QWEN })).audioPath).toBe(again.audioPath);
  });

  it("appends a second take to the unit with its pause, and keeps a take's place when registered again", async () => {
    tone("artifacts/narration/titolo.wav", 2);
    tone("artifacts/narration/recita.wav", 3);
    await registerTake(root, { take: "titolo", audio: "artifacts/narration/titolo.wav", text: "Il lampo.", voice: QWEN, unit: { id: "recital" } });
    await registerTake(root, { take: "recita", audio: "artifacts/narration/recita.wav", text: "E cielo e terra si mostrò qual era:", voice: QWEN, unit: { id: "recital", pauseBefore: 1 } });
    expect(takes().units[0].sequence).toEqual([{ take: "titolo" }, { take: "recita", pauseBefore: 1 }]);
    await registerTake(root, { take: "titolo", audio: "artifacts/narration/titolo.wav", text: "Il lampo.", voice: QWEN, unit: { id: "recital", pauseBefore: 5 } });
    expect(takes().units[0].sequence).toEqual([{ take: "titolo" }, { take: "recita", pauseBefore: 1 }]);
    expect(takes().takes.map((t: { id: string }) => t.id)).toEqual(["titolo", "recita"]);
  });

  it("gives a later take a zero pause when none is given", async () => {
    tone("a.wav", 1);
    tone("b.wav", 1);
    await registerTake(root, { take: "a", audio: "a.wav", text: "a", voice: QWEN, unit: { id: "u" } });
    await registerTake(root, { take: "b", audio: "b.wav", text: "b", voice: QWEN, unit: { id: "u" } });
    expect(takes().units[0].sequence[1]).toEqual({ take: "b", pauseBefore: 0 });
  });

  it("records what the tool was given when it differs, and the voice's provenance", async () => {
    tone("a.wav", 1);
    const voice = { provider: "qwen3-tts-local", model: "Qwen3-TTS-1.7B", voiceId: "Ryan", settings: { speed: 0.95 }, direction: "warm, unhurried legato recitation" };
    await registerTake(root, { take: "a", audio: "a.wav", text: "S'aprì.", spokenText: "Saprì.", role: "recitante", voice });
    expect(takes().takes[0]).toMatchObject({ text: "S'aprì.", spokenText: "Saprì.", role: "recitante", voice });
  });

  it("drops a timing that measured other audio or text, and keeps one that still holds", async () => {
    tone("a.wav", 1);
    await registerTake(root, { take: "a", audio: "a.wav", text: "uno", voice: QWEN });
    const timed = takes();
    timed.takes[0].timing = { path: "artifacts/timing/a.json", hash: sha256("timing") };
    writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(timed));
    expect((await registerTake(root, { take: "a", audio: "a.wav", text: "uno", voice: QWEN })).timingDropped).toBe(false);
    expect(takes().takes[0].timing).toBeDefined();
    tone("a.wav", 1, 500);
    expect((await registerTake(root, { take: "a", audio: "a.wav", text: "uno", voice: QWEN })).timingDropped).toBe(true);
    expect(takes().takes[0].timing).toBeUndefined();
  });

  it("refuses audio outside the episode, missing, or of another kind, and an invalid take, writing nothing", async () => {
    const code = (p: Promise<unknown>) => p.then(() => null, (e: RegisterTakeError) => e.code);
    const outsider = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outsider, "x.wav"), "x");
    expect(await code(registerTake(root, { take: "a", audio: join(outsider, "x.wav"), text: "a", voice: QWEN }))).toBe("bad-audio");
    expect(await code(registerTake(root, { take: "a", audio: "../x.wav", text: "a", voice: QWEN }))).toBe("bad-audio");
    expect(await code(registerTake(root, { take: "a", audio: "missing.wav", text: "a", voice: QWEN }))).toBe("bad-audio");
    writeFileSync(at("notes.txt"), "not audio");
    expect(await code(registerTake(root, { take: "a", audio: "notes.txt", text: "a", voice: QWEN }))).toBe("bad-audio");
    tone("a.wav", 1);
    tone("b.wav", 1);
    expect(await code(registerTake(root, { take: "a b", audio: "a.wav", text: "a", voice: QWEN }))).toBe("bad-take");
    await registerTake(root, { take: "a", audio: "a.wav", text: "a", voice: QWEN, unit: { id: "u" } });
    expect(await code(registerTake(root, { take: "b", audio: "b.wav", text: "b", voice: QWEN, unit: { id: "u", pauseBefore: 11 } }))).toBe("bad-take");
    expect(readdirSync(at("assets/takes"))).toEqual([readdirSync(at("assets/takes")).find((n) => n.startsWith("a."))]);
    expect(takes().takes.map((t: { id: string }) => t.id)).toEqual(["a"]);
    rmSync(outsider, { recursive: true, force: true });
  });

  it("never lets takes whose ids differ only in case share a file", async () => {
    tone("a.wav", 1, 300);
    tone("b.wav", 1, 500);
    await registerTake(root, { take: "titolo", audio: "a.wav", text: "a", voice: QWEN });
    await registerTake(root, { take: "Titolo", audio: "b.wav", text: "b", voice: QWEN });
    for (const take of takes().takes) expect(sha256(readFileSync(at(take.audio.path)))).toBe(take.audio.hash);
  });

  it("re-registered with other audio or another extension, keeps every file a take names and removes only the one nobody names", async () => {
    tone("a.wav", 1, 300);
    const first = await registerTake(root, { take: "a", audio: "a.wav", text: "a", voice: QWEN });
    tone("a.wav", 1, 500);
    const second = await registerTake(root, { take: "a", audio: "a.wav", text: "a", voice: QWEN });
    expect(second.audioPath).not.toBe(first.audioPath);
    expect(existsSync(at(first.audioPath))).toBe(false);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", at("a.wav"), at("a.mp3")]);
    const third = await registerTake(root, { take: "a", audio: "a.mp3", text: "a", voice: QWEN });
    expect(third.audioPath).toMatch(/\.mp3$/);
    expect(existsSync(at(second.audioPath))).toBe(false);
    // a file another take still names is kept
    const doc = takes();
    doc.takes.push({ ...doc.takes[0], id: "b" });
    writeFileSync(at("artifacts/narration/takes.json"), JSON.stringify(doc));
    tone("c.wav", 1, 700);
    await registerTake(root, { take: "a", audio: "c.wav", text: "a", voice: QWEN });
    expect(existsSync(at(third.audioPath))).toBe(true);
    for (const take of takes().takes) expect(sha256(readFileSync(at(take.audio.path)))).toBe(take.audio.hash);
  });

  it("places a take at a position in its unit, so a title registered after the poem still comes first", async () => {
    tone("t.wav", 1);
    tone("r.wav", 2);
    await registerTake(root, { take: "recita", audio: "r.wav", text: "poem", voice: QWEN, unit: { id: "recital" } });
    await registerTake(root, { take: "titolo", audio: "t.wav", text: "title", voice: QWEN, unit: { id: "recital", position: 0 } });
    await registerTake(root, { take: "recita", audio: "r.wav", text: "poem", voice: QWEN, unit: { id: "recital", pauseBefore: 1 } });
    expect(takes().units[0].sequence).toEqual([{ take: "titolo" }, { take: "recita", pauseBefore: 1 }]);
  });

  it("keeps the language, role and spoken text a take had when registered again without them", async () => {
    tone("a.wav", 1);
    await registerTake(root, { take: "a", audio: "a.wav", text: "S'aprì.", spokenText: "Saprì.", language: "it", role: "recitante", voice: QWEN });
    await registerTake(root, { take: "a", audio: "a.wav", text: "S'aprì.", voice: QWEN });
    expect(takes().takes[0]).toMatchObject({ language: "it", role: "recitante", spokenText: "Saprì." });
  });

  it("drops the spoken text when the audio is new: the voice was given something else (avg-dcf.2)", async () => {
    tone("a.wav", 1);
    tone("b.wav", 2);
    await registerTake(root, { take: "a", audio: "a.wav", text: "S'aprì.", spokenText: "Saprì.", voice: QWEN });
    await registerTake(root, { take: "a", audio: "b.wav", text: "S'aprì.", voice: QWEN });
    expect(takes().takes[0].spokenText).toBeUndefined();
  });

  it("refuses assets/takes leading out of the episode", async () => {
    const outsider = mkdtempSync(join(tmpdir(), "outside-"));
    mkdirSync(at("assets"), { recursive: true });
    symlinkSync(outsider, at("assets/takes"));
    tone("a.wav", 1);
    await expect(registerTake(root, { take: "a", audio: "a.wav", text: "a", voice: QWEN })).rejects.toMatchObject({ code: "bad-audio" });
    expect(readdirSync(outsider)).toEqual([]);
    rmSync(outsider, { recursive: true, force: true });
  });

  it("registers a take alignTake then aligns", async () => {
    tone("artifacts/narration/recita.wav", 2.6);
    await registerTake(root, { take: "recita", audio: "artifacts/narration/recita.wav", text: "E cielo e terra", language: "it", voice: QWEN, unit: { id: "recital" } });
    const worker: Server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const tokens = String(JSON.parse(raw).text).split(/\s+/);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ words: tokens.map((text, i) => ({ text, start: i * 0.6, end: (i + 1) * 0.6 })), model: "fake" }));
      });
    });
    await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
    try {
      const result = await alignTake(root, { take: "recita", workerUrl: `http://127.0.0.1:${(worker.address() as { port: number }).port}` });
      expect(result.timing.words.map((w) => w.text)).toEqual(["E", "cielo", "e", "terra"]);
      expect(takes().takes[0].timing.path).toBe("artifacts/timing/recita.json");
    } finally {
      worker.closeAllConnections();
      await new Promise<void>((resolve) => worker.close(() => resolve()));
    }
  });
});
