// Every place that what makes an episode writes at is asked for (contracts
// doors.mjs): one where a person's settings are kept is not the agent's to
// write, and one where the engine keeps a record is nobody's. The places are
// found by letting each writer write (contracts scripts/lib/every-place.mjs).

import { describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { everyPlace } from "../../contracts/scripts/lib/every-place.mjs";
import { askedThrough, atTheDoors, inOneGo, looks } from "@studio/contracts/src/doors.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { alignTake } from "../src/take-align.js";
import { proposeReference } from "../src/references.js";
import { registerTake } from "../src/take-register.js";
import { specEpisode } from "../src/testing.js";
import { WRITERS, REF, dir, fetched, heard, library, put, series, spoken, tone, voice } from "./writers.js";
import { decidesBy } from "@studio/contracts/src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

vi.mock("@av/remotion-composer", async (importOriginal) => (await import("./fake-sheet.js")).withFakeSheet(importOriginal));

describe("each place is asked for", () => {
  it.each(Object.entries(WRITERS))("%s", async (_what, { make, run, places, only, placed }) => {
    const answers = await everyPlace({ make, project: "sample", run, ...(only ? { only } : {}) });
    const names = [...new Set(answers.map(({ file }) => file.replace("sample/series/poetry/episodes/morning/", "").replace("sample/series/poetry/", "<series>/").replace(/[0-9a-f]{64}/, "*")))];
    expect(names.sort()).toEqual([...places].sort());
    for (const { file, by, code, whole, beside } of answers) {
      expect({ file, by, code, whole, beside }).toEqual({ file, by, code: by === "agent" ? "operator" : "ENGINE_RECORD", whole: true, beside: placed ? expect.any(Array) : [] });
    }
  }, 60_000);
});

describe("what works for a while before it writes", () => {
  const as = <T>(by: "agent" | "human", root: string, work: () => T) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));
  /** A person's move, by another request of the gateway. */
  const move = (root: string, from: string, to: string, levelDir = join(root, "sample")) => async () => {
    expect(await moveFile({ root, levelDir, unit: null, origin: "human", writer: "gateway" }, { from, to })).toMatchObject({ outcome: "moved" });
  };

  it("is not refused for what is moved elsewhere meanwhile", async () => {
    const root = spoken();
    put(join(root, "sample/notes/a.md"), "x");
    await as("agent", root, () => heard(root, move(root, "notes", "aside")));
    expect(existsSync(join(dir(root), "artifacts/takes/one.verification.json"))).toBe(true);
  });

  it("is not refused either for what was moved while its tool was at work, or while it looks again", async () => {
    // Of all that writes so, by the look its tool took: something is moved after that look, and before each writes.
    for (const [what, { make, run }] of Object.entries(WRITERS).filter(([name]) => ["a take aligned", "two versions compared", "a take heard", "an archive's file", "media made here"].includes(name))) {
      const root = await make();
      put(join(root, "other/notes/a.md"), "x");
      await as("agent", root, async () => {
        await move(root, "notes", "aside", join(root, "other"))();
        await run(root);
      }).catch((error) => { throw new Error(`${what}: ${error.message}`); });
    }
  });

  it("a reference proposed as something is moved is whole, or is not there: its id is never taken by a folder of nothing", async () => {
    const root = await WRITERS["a reference's proposal"]!.make();
    const kept = join(dir(root), "reviews/references");
    /** As another process tells of a move. */
    const other = () => {
      mkdirSync(join(root, ".locks"), { recursive: true });
      appendFileSync(join(root, ".locks/moves"), ".");
    };
    const propose = (referenceId: string, moved: number) => {
      let gone = 0;
      return askedThrough({ by: "agent", entry: "a test" }, () => inOneGo(root, () => {
        if ((gone += 1) <= moved) other();
        return proposeReference(dir(root), { episodeRef: REF, referenceId });
      }));
    };
    for (let n = 1; n <= 10; n += 1) expect(await propose(`morning-v${n}`, n % 4)).toMatchObject({ ok: true });
    await expect(propose("evening", looks.most)).rejects.toMatchObject({ code: "FILE_BUSY" });
    expect(readdirSync(kept)).not.toContain("evening");
    expect(await propose("evening", 0)).toMatchObject({ ok: true });
    for (const id of readdirSync(kept)) expect(readdirSync(join(kept, id)).sort()).toEqual(["edit-timeline.json", "episode-spec.json", "proposal.json"]);
  });

  it("is told to try again when its own place was moved, and makes no other where it was", async () => {
    for (const [make, run] of [[spoken, heard], [() => { const root = library(); mkdirSync(dir(root), { recursive: true }); return root; }, fetched]] as const) {
      const root = make();
      await expect(as("agent", root, () => run(root, move(root, "episodes/morning", "episodes/evening", series(root))))).rejects.toMatchObject({ code: "FILE_BUSY", message: expect.stringMatching(/^morning was renamed.*try again; .* is kept at /) });
      expect(existsSync(dir(root))).toBe(false);
    }
  });

  it("a take's old link, on the way of a person's settings, stays for the agent, and goes for a person; the take is registered", async () => {
    for (const by of ["agent", "human"] as const) {
      const root = library();
      specEpisode(dir(root), REF, { audio: tone });
      const register = (audio: string) => registerTake(dir(root), { take: "again", audio, text: "a", voice: { provider: "a-voice" } });
      const old = join(dir(root), (await register("assets/takes/light.wav")).audioPath);
      put(join(root, "sample/notes/a.wav"), readFileSync(old));
      rmSync(old);
      symlinkSync(join(root, "sample/notes/a.wav"), old);
      mkdirSync(join(root, "sample/series/kept"), { recursive: true });
      symlinkSync(old, join(root, "sample/series/kept/settings.yaml"));
      await as(by, root, () => register("assets/takes/cup.wav"));
      const { takes } = JSON.parse(readFileSync(join(dir(root), "artifacts/narration/takes.json"), "utf-8"));
      expect(existsSync(join(dir(root), takes.find((take: { id: string }) => take.id === "again").audio.path))).toBe(true);
      expect({ by, stays: existsSync(old) }).toEqual({ by, stays: by === "agent" });
    }
  });

  it("is not lost when it may not be put in its place: kept beside the unit, and said", async () => {
    for (const [what, name, places] of [
      ["two versions compared", /report\.json is kept at (\S+?)[,;]?(\s|$)/, "reviews/compare/render-1-aaaaaaaa--render-2-bbbbbbbb/report.json"],
      ["a take heard", /one\.verification\.json is kept at (\S+?)[,;]?(\s|$)/, "artifacts/takes/one.verification.json"],
      ["an archive's file", /wave\.png is kept at (\S+?)[,;]?(\s|$)/, "assets/images/wave.png"],
      ["media made here", /made\.png is kept at (\S+?)[,;]?(\s|$)/, "assets/images/made.png"],
    ] as const) {
      const root = await WRITERS[what]!.make();
      const place = join(dir(root), places);
      const was = existsSync(place) ? readFileSync(place) : null;
      const refused: Error & { code?: string } = await as("agent", root, async () => {
        // What is moved in the library can no longer be told.
        rmSync(join(root, ".locks/moves"), { force: true });
        mkdirSync(join(root, ".locks/moves"), { recursive: true });
        await WRITERS[what]!.run(root);
      }).then(() => expect.fail(`${what}: written`), (error) => error);
      expect(refused.code, what).toBe("FILE_BUSY");
      const kept = name.exec(refused.message)?.[1];
      expect(kept, `${what}: ${refused.message}`).toBeDefined();
      expect(readFileSync(resolve(root, kept!)).length, what).toBeGreaterThan(0);
      expect(existsSync(place) ? readFileSync(place) : null, what).toEqual(was);
      if (existsSync(dirname(place))) expect(readdirSync(dirname(place)).filter((each) => each.startsWith(".")), what).toEqual([]);
    }
  });

  it("asks again where it writes: a place that became a person's meanwhile is not written; and an alignment is kept, and said", async () => {
    const root = library();
    specEpisode(dir(root), REF, { audio: tone });
    mkdirSync(join(root, "sample/aside/link"), { recursive: true });
    const timing = join(dir(root), "artifacts/timing/light.json");
    symlinkSync(timing, join(root, "sample/aside/link/settings.yaml"));
    const was = readFileSync(timing, "utf-8");
    voice.meanwhile = move(root, "aside/link", "series/link");
    try {
      const refused: Error & { code?: string } = await as("agent", root, () => alignTake(dir(root), { take: "light", language: "en", workerUrl: voice.url })).then(() => expect.fail("written"), (error) => error);
      expect(refused.code).toBe("operator");
      const kept = /light\.json is kept at (\S+)/.exec(refused.message)![1]!;
      expect(JSON.parse(readFileSync(resolve(root, kept), "utf-8"))).toMatchObject({ kind: "WordTiming", take: { id: "light" } });
    } finally {
      voice.meanwhile = () => undefined;
    }
    expect(readFileSync(timing, "utf-8")).toBe(was);
  });
});
