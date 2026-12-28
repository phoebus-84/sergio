// What a person changed of a take's file is in no take: before a selection or a
// rerun replaces or removes it, it is kept in the unit's file history, said by
// name and id, and put back as any earlier content is.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FilesBusyError, fileLocksAsked } from "@studio/contracts/src/file-locks.mjs";
import { LibraryGone, askedThrough, atTheDoors, looks } from "@studio/contracts/src/doors.mjs";
import { restoreFile, writeFiles } from "@studio/contracts/src/file-history.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { movesBeside } from "../../../../contracts/scripts/lib/moves-beside.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { digestFile, whoseInPlace, whyNotInPlace } from "../../../src/execution/takes.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const KEY = "operator-key-for-tests";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

// Before the first look at a library: what answers them is kept for all. `when` is told of each question a look asks.
let beside = "";
const moves = movesBeside(() => beside);
afterAll(() => moves.end());
afterEach(() => { moves.left = 0; moves.when = () => true; });

type Who = "operator" | "agent";
interface Ref { channel: string; series: string; episode: string }
const UNITS: [what: string, ref: Ref, dir: string][] = [
  ["an episode", { channel: "harbour", series: "boats", episode: "one" }, "harbour/series/boats/episodes/one"],
  ["a shot", { channel: "tide", series: "shore", episode: "close" }, "tide/scenes/shore/shots/close"],
];

async function studio(ref: Ref, unit: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "takes-edited-")));
  roots.push(root);
  for (const [, , dir] of UNITS) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  const dir = join(root, unit);
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots), dispatcher: { dispatch: async () => [] },
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) }, review: new JournalReviewGate(KEY), operatorKey: KEY,
  });
  const write = (path: string, says: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), says); };
  const says = (path: string) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf-8") : null);
  const claim = async (principal: Who, stage = "upstream") => {
    const claimed = await svc.claim(ref, "review-chain", { stage, principal, rerun: true });
    if (!claimed.ok) throw new Error(JSON.stringify(claimed));
    return claimed.value;
  };
  const giveBack = async (leaseId: string) => {
    expect(await svc.complete(ref, "review-chain", "upstream", { leaseId, released: true, principal: "agent" })).toMatchObject({ ok: true });
  };
  const complete = async (principal: Who, leaseId: string, files: Record<string, string>, stage = "upstream") => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    const done = await svc.complete(ref, "review-chain", stage, { leaseId, outputs: Object.keys(files), principal });
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.value;
  };
  const attempt = async (files: Record<string, string>, principal: Who = "agent") => complete(principal, (await claim(principal)).leaseId!, files);
  const select = async (attemptNumber: number, principal: Who = "operator") => {
    const done = await svc.select(ref, "review-chain", "upstream", { attemptNumber, principal });
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.value;
  };
  /** The journal's lines of files changed, each held to the contract. */
  const lines = () => parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true }).filter(({ type }) => type === "file-changed")
    .map((event) => { expect(isJournalEvent(event)).toBe(true); return event.data as { change: string; path: string; previous: string; origin: string }; });
  const back = async (path: string, id: string) => {
    expect(await restoreFile({ root, unit: ref, levelDir: dir, origin: "human" }, { path, id })).toMatchObject({ outcome: "restored" });
    return says(path);
  };
  /** Have nothing kept: a file is where the folder of what is kept would be. */
  const keepNothing = () => { rmSync(join(dir, ".revisions"), { recursive: true, force: true }); writeFileSync(join(dir, ".revisions"), "in the way"); };
  /** Every content the file has in its history, or holds. */
  const everHeld = (path: string) => [says(path), ...(existsSync(join(dir, ".revisions", path)) ? readdirSync(join(dir, ".revisions", path)) : [])
    .filter((name) => !name.endsWith(".json")).map((name) => readFileSync(join(dir, ".revisions", path, name), "utf-8"))];
  return { everHeld, giveBack, root, dir, write, says, claim, complete, attempt, select, lines, back, keepNothing };
}

describe.each(UNITS)("a file of a take of %s that a person changed since", (_what, ref, unit) => {
  it.each(["operator", "agent"] as const)("is kept when another take is chosen, replaced or removed, and can be put back: %s", async (who) => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    await s.attempt({ "script.md": "take 2", "notes.md": "notes 2" });
    s.write("script.md", "a person's words");
    s.write("notes.md", "a person's notes");
    const chosen = await s.select(1, who);
    expect([chosen.status, s.says("script.md"), s.says("notes.md")]).toEqual(["selected", "take 1", null]);
    const lines = s.lines();
    expect(lines.map(({ change, path, origin }) => [change, path, origin])).toEqual([
      ["written", "script.md", who === "operator" ? "human" : "agent"], ["deleted", "notes.md", who === "operator" ? "human" : "agent"]]);
    for (const { path, previous } of lines) expect(chosen.reason).toContain(`${path} had been changed since its take was made: what it held is kept in its history, as ${previous}`);
    expect(await s.back("script.md", lines[0]!.previous)).toBe("a person's words");
    expect(await s.back("notes.md", lines[1]!.previous)).toBe("a person's notes");
  });

  it("is kept before its stage is performed again, and the claim and the completion say so", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "notes 1" });
    s.write("script.md", "a person's words");
    s.write("notes.md", "a person's notes");
    const claimed = await s.claim("agent");
    expect(claimed.status).toBe("claimed");
    const done = await s.complete("agent", claimed.leaseId!, { "script.md": "take 2" });
    expect([done.status, s.says("script.md"), s.says("notes.md")]).toEqual(["completed", "take 2", null]);
    const lines = s.lines();
    expect(lines.map(({ change, path }) => [change, path])).toEqual([["kept", "notes.md"], ["kept", "script.md"], ["deleted", "notes.md"]]);
    for (const { path, previous } of lines) for (const { reason } of [claimed, done]) {
      expect(reason!.split(`${path} had been changed`), path).toHaveLength(2);
      expect(reason).toContain(previous);
    }
    expect(await s.back("script.md", lines[1]!.previous)).toBe("a person's words");
    expect(await s.back("notes.md", lines[2]!.previous)).toBe("a person's notes");
  });

  it("is kept when it was changed after the claim, and the attempt did not make it", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "notes 1" });
    const { leaseId } = await s.claim("agent");
    s.write("notes.md", "a person's notes");
    const done = await s.complete("agent", leaseId!, { "script.md": "take 2" });
    expect(s.says("notes.md")).toBeNull();
    const [line] = s.lines();
    expect(done.reason).toContain(line!.previous);
    expect(await s.back("notes.md", line!.previous)).toBe("a person's notes");
  });

  it("is kept where a person chose the take, and the agent performs the stage again", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "notes 1" });
    await s.select(1);
    s.write("script.md", "a person's words");
    s.write("notes.md", "a person's notes");
    const beside = await s.attempt({ "script.md": "take 2" });
    expect([s.says("script.md"), s.says("notes.md")]).toEqual(["take 1", "notes 1"]);
    for (const [path, says] of [["script.md", "a person's words"], ["notes.md", "a person's notes"]] as const) {
      const id = s.lines().find((line) => line.path === path)!.previous;
      expect(beside.reason).toContain(id);
      expect(await s.back(path, id)).toBe(says);
    }
  });

  it("is named where it was changed after the claim, and a person's chosen take is put back over it", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "notes 1" });
    await s.select(1);
    const { leaseId } = await s.claim("agent");
    s.write("notes.md", "a person's notes");
    const beside = await s.complete("agent", leaseId!, { "script.md": "take 2" });
    expect([s.says("script.md"), s.says("notes.md")]).toEqual(["take 1", "notes 1"]);
    const [line] = s.lines();
    expect(beside.reason).toContain(`notes.md had been changed since its take was made: what it held is kept in its history, as ${line!.previous}`);
    expect(await s.back("notes.md", line!.previous)).toBe("a person's notes");
  });

  it("is named by its own stage, and by no other performed beside it", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    const performed = async (stage: string, text: string) => s.complete("operator", (await s.claim("operator", stage)).leaseId!, { [`${stage}.md`]: text }, stage);
    for (const stage of ["skilled", "attended"]) await performed(stage, "1");
    s.write("attended.md", "a person's words");
    const skilled = await s.claim("operator", "skilled");
    const attended = await s.claim("operator", "attended");
    expect([skilled.reason, attended.reason?.includes("attended.md had been changed")]).toEqual([undefined, true]);
    const other = await s.complete("operator", skilled.leaseId!, { "skilled.md": "2" }, "skilled");
    expect(other.reason ?? "").not.toContain("attended.md");
    expect((await s.complete("operator", attended.leaseId!, { "attended.md": "2" }, "attended")).reason).toContain("attended.md had been changed");
  });

  it("is not touched where it cannot be kept, by a selection nor by a claim", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "script.md": "take 1" });
    await s.attempt({ "a.md": "a 2", "script.md": "take 2" });
    s.write("script.md", "a person's words");
    s.keepNothing();
    const chosen = await s.select(1);
    expect(chosen.status).toBe("blocked");
    expect(chosen.reason).toContain("script.md was changed since its take was made, and what it holds could not be kept, so it was not touched");
    const claimed = await s.claim("agent");
    expect(claimed.status).toBe("blocked");
    expect(claimed.reason).toContain("could not be kept");
    expect([s.says("a.md"), s.says("script.md")]).toEqual(["a 2", "a person's words"]);
    // Nothing is held: once it can be kept, the stage is claimed.
    rmSync(join(s.dir, ".revisions"));
    expect((await s.claim("agent")).status).toBe("claimed");
  });

  it("is named by a selection that failed halfway, once it is replaced", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "b.md": "b 1" });
    await s.attempt({ "a.md": "a 2", "b.md": "b 2" });
    s.write("a.md", "a person's words");
    beside = s.root;
    const most = looks.most;
    try {
      looks.most = 2;
      // Others move things without end once the first file is in place.
      moves.when = () => s.says("a.md") === "a 1";
      moves.left = Infinity;
      const refused = await askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(s.root, () => s.select(1, "agent")));
      expect([refused.status, s.says("a.md"), s.says("b.md")]).toEqual(["blocked", "a 1", "b 2"]);
      const [line] = s.lines();
      expect(refused.reason).toContain(`a.md had been changed since its take was made: what it held is kept in its history, as ${line!.previous}`);
      expect(await s.back("a.md", line!.previous)).toBe("a person's words");
    } finally {
      looks.most = most;
    }
  });

  it("is kept as it is when it is replaced, saved again since the selection first looked", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "b.md": "b 1" });
    await s.attempt({ "a.md": "a 2", "b.md": "b 2" });
    s.write("b.md", "first words");
    beside = s.root;
    let saved = false;
    // The new files are beside their places, and none is in its own yet.
    moves.when = () => {
      if (!saved && readdirSync(s.dir).some((name) => name.endsWith(".tmp"))) {
        saved = true;
        s.write("b.md", "second words");
      }
      return false;
    };
    moves.left = 1;
    const chosen = await s.select(1);
    expect([saved, chosen.status, s.says("b.md")]).toEqual([true, "selected", "b 1"]);
    const [line] = s.lines();
    expect(chosen.reason).toContain(line!.previous);
    expect(s.everHeld("b.md")).toEqual(expect.arrayContaining(["first words", "second words"]));
    expect(await s.back("b.md", line!.previous)).toBe("second words");
  });

  it("cannot be saved between being kept and being replaced: a save waits for the file, or is told it is busy", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "b.md": "b 1" });
    await s.attempt({ "a.md": "a 2", "b.md": "b 2" });
    beside = s.root;
    const said: string[] = [];
    const saves: Promise<void>[] = [];
    const history = { root: s.root, unit: ref, levelDir: s.dir, origin: "human" as const };
    /** Whether the lock of a file of the unit is there: its record names the file. */
    const isHeld = (path: string) => readdirSync(join(s.root, ".locks")).filter((name) => name !== "moves")
      .some((name) => { try { return readFileSync(join(s.root, ".locks", name), "utf-8").includes(`${unit}/${path}"`); } catch { return false; } });
    /** Begin a save, and wait until it is answered or its lock is asked for: held then, or in the line for it. One that is refused at once is answered. */
    const begin = async (words: string, how: { waitMs?: number } = {}) => {
      const before = fileLocksAsked();
      let isOver = false;
      const save = writeFiles({ ...history, ...how }, [{ path: "b.md", content: Buffer.from(words) }]).then(({ outcome }) => { said.push(outcome); }).finally(() => { isOver = true; });
      saves.push(save);
      while (!isOver && fileLocksAsked() === before) await new Promise((resolve) => setImmediate(resolve));
    };
    // The first file is in place, and the second is held: kept, and about to be replaced.
    // It stays there until the one save has its answer and the other is in the line.
    moves.when = () => {
      if (saves.length > 0 || s.says("a.md") !== "a 1" || !isHeld("b.md")) return false;
      return begin("told busy", { waitMs: 0 }).then(() => begin("waited")).then(() => { said.push("the selection goes on"); });
    };
    moves.left = 1;
    expect((await s.select(1)).status).toBe("selected");
    await Promise.all(saves);
    expect(said).toEqual(["busy", "the selection goes on", "written"]);
    // The save that waited is of the file as the selection left it.
    expect([s.says("b.md"), s.everHeld("b.md").includes("b 1")]).toEqual(["waited", true]);
  });

  it("is never lost, saved as the routes save it at any point of a selection", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "b.md": "b 1" });
    await s.attempt({ "a.md": "a 2", "b.md": "b 2" });
    beside = s.root;
    const lost: number[] = [];
    let n = 0;
    // A save begun at the n-th question the selection's looks ask, for each n until there are no more.
    for (let asked = Infinity; asked > n;) {
      n += 1;
      asked = 0;
      let save: Promise<unknown> | null = null;
      const words = `words ${n}`;
      moves.left = 1;
      moves.when = () => {
        asked += 1;
        if (asked === n) save = writeFiles({ root: s.root, unit: ref, levelDir: s.dir, origin: "human" }, [{ path: "b.md", content: Buffer.from(words) }]);
        return false;
      };
      expect((await s.select((n % 2) + 1)).status).toBe("selected");
      moves.left = 0;
      if (save === null) break;
      expect(await save).toMatchObject({ outcome: "written" });
      if (!s.everHeld("b.md").includes(words)) lost.push(n);
    }
    expect(n).toBeGreaterThan(5);
    expect(lost).toEqual([]);
  });

  it("is said once in the journal for one copy, however often the stage is claimed and given back", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    s.write("script.md", "a person's words");
    let leaseId = "";
    for (let n = 0; n < 4; n += 1) {
      const claimed = await s.claim("agent");
      expect(claimed.reason).toContain("script.md had been changed");
      leaseId = claimed.leaseId!;
      if (n < 3) await s.giveBack(leaseId);
    }
    // The one that performs it says what was kept by the first.
    const done = await s.complete("agent", leaseId, { "script.md": "take 2" });
    const lines = s.lines();
    expect(lines.map(({ change, path }) => [change, path])).toEqual([["kept", "script.md"]]);
    expect(done.reason).toContain(lines[0]!.previous);
    // And the next says nothing of it.
    expect(await s.attempt({ "script.md": "take 3" })).not.toHaveProperty("reason");
  });

  it("that could not be removed is said by the completion, which stands", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "notes 1", "other.md": "other 1" });
    const { leaseId } = await s.claim("agent");
    s.write("notes.md", "a person's notes");
    s.keepNothing();
    const done = await s.complete("agent", leaseId!, { "script.md": "take 2" });
    expect(done.status).toBe("completed");
    expect(done.reason).toContain("notes.md, of attempt 1, is still there: it could not be removed");
    expect([s.says("notes.md"), s.says("other.md")]).toEqual(["a person's notes", null]);
  });

  it("a take put back beside a new attempt that could not be says whose files are in place", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "text/a.md": "a 1" });
    await s.select(1);
    const { leaseId } = await s.claim("agent");
    rmSync(join(s.dir, "text"), { recursive: true });
    s.write("text", "a file where the folder goes");
    const beside = await s.complete("agent", leaseId!, { "script.md": "take 2" });
    expect(beside.reason).toContain(`its files could not be put back: a file is at "text", where the take has a folder; selecting it again answers the same until that is mended`);
    expect(beside.reason).toContain("the files in place are those of attempt 2");
    expect(beside.reason).not.toContain(s.root);
  });

  it("a file as a take has it, one made before its claim, and a link are no person's change: nothing is kept", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "linked.md": "linked 1" });
    s.write("script.md", "take 2");
    const { leaseId } = await s.claim("agent");
    const done = await s.complete("agent", leaseId!, { "script.md": "take 2", "linked.md": "linked 2" });
    expect(done).not.toHaveProperty("reason");
    const before = s.lines().length;
    for (const n of [1, 2]) expect(await s.select(n)).not.toHaveProperty("reason");
    s.write("elsewhere.md", "what a link leads to");
    rmSync(join(s.dir, "linked.md"));
    symlinkSync(join(s.dir, "elsewhere.md"), join(s.dir, "linked.md"));
    expect(await s.select(1)).not.toHaveProperty("reason");
    expect([lstatSync(join(s.dir, "linked.md")).isFile(), s.says("linked.md"), s.says("elsewhere.md")]).toEqual([true, "linked 1", "what a link leads to"]);
    expect(s.lines()).toHaveLength(before);
    expect(readdirSync(s.dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe.each(UNITS)("the cut of %s, and the takes of a stage", (_what, ref, unit) => {
  const CUT = "artifacts/cut.json";
  const cut = (says: string) => JSON.stringify({ tracks: [], says });
  const RECORD = "artifacts/cut-record.json";
  const made = async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", [CUT]: cut("1") });
    await s.attempt({ "a.md": "a 2", [CUT]: cut("2") });
    await s.attempt({ "a.md": "a 3" });
    const as = (by: "agent" | "human", n: number) => askedThrough({ by, entry: "a test" }, () => atTheDoors(s.root, () => s.select(n, by === "agent" ? "agent" : "operator")));
    return { ...s, as };
  };

  it("with no record of it, goes and comes with its take, a person's change of it kept", async () => {
    const s = await made();
    expect(s.says(CUT)).toBeNull();
    expect([(await s.as("agent", 1)).status, s.says(CUT)]).toEqual(["selected", cut("1")]);
    s.write(CUT, cut("a person's"));
    const chosen = await s.as("agent", 3);
    expect([chosen.status, s.says(CUT)]).toEqual(["selected", null]);
    expect(await s.back(CUT, s.lines().at(-1)!.previous)).toBe(cut("a person's"));
  });

  it("with a record of it, is not the agent's to replace: refused before any other file is", async () => {
    const s = await made();
    await s.as("agent", 1);
    s.write(RECORD, "{}");
    const refused = await s.as("agent", 2);
    expect(refused.status).toBe("blocked");
    expect(refused.reason).toContain(`${CUT} is a cut that the engine keeps the record of`);
    expect(refused.reason).toContain("the files in place are those of attempt 1");
    expect(refused.reason).not.toContain("select it again");
    expect([s.says("a.md"), s.says(CUT)]).toEqual(["a 1", cut("1")]);
  });

  it("with a record of it, is put back by a person's choice, what they changed kept; and stays for a take without it", async () => {
    const s = await made();
    await s.as("human", 1);
    s.write(RECORD, "{}");
    s.write(CUT, cut("a person's"));
    const without = await s.as("human", 3);
    expect([without.status, s.says("a.md"), s.says(CUT)]).toEqual(["selected", "a 3", cut("a person's")]);
    expect(without.reason).toContain(`${CUT} was left as it is: a cut that the engine keeps a record of`);
    const chosen = await s.as("human", 2);
    expect([chosen.status, s.says("a.md"), s.says(CUT), s.says(RECORD)]).toEqual(["selected", "a 2", cut("2"), "{}"]);
    const { previous } = s.lines().at(-1)!;
    expect(chosen.reason).toContain(previous);
    expect(s.everHeld(CUT)).toContain(cut("a person's"));
  });

  it("with a record of it, stays when the stage is made again without it, a change of it kept at the claim", async () => {
    const s = await made();
    await s.as("agent", 1);
    s.write(RECORD, "{}");
    s.write(CUT, cut("a person's"));
    const again = await s.attempt({ "a.md": "a 4" });
    expect(s.lines().at(-1)).toMatchObject({ change: "kept", path: CUT });
    expect([again.reason, s.says("a.md"), s.says(CUT)]).toEqual([expect.stringContaining(`${CUT} was left as it is`), "a 4", cut("a person's")]);
  });

  it("with a record of it, beside a take a person chose that has it: put back when a person makes the stage again, their change kept; not when the agent does, and it is said", async () => {
    const s = await made();
    await s.as("human", 1);
    s.write(RECORD, "{}");
    s.write(CUT, cut("a person's"));
    const by = (who: "agent" | "human", text: string) => askedThrough({ by: who, entry: "a test" }, () => atTheDoors(s.root, () => s.attempt({ "a.md": text }, who === "agent" ? "agent" : "operator")));
    const agents = await by("agent", "a 4");
    expect(agents.reason).toMatch(/its files could not be put back: \S*artifacts\/cut\.json is a cut that the engine keeps the record of/);
    expect([s.says("a.md"), s.says(CUT)]).toEqual(["a 4", cut("a person's")]);
    const persons = await by("human", "a 5");
    expect([s.says("a.md"), s.says(CUT)]).toEqual(["a 1", cut("1")]);
    expect(persons.reason).toContain(`${CUT} had been changed since`);
    expect(s.everHeld(CUT)).toContain(cut("a person's"));
  });
});

describe("why a take is not in place", () => {
  const coded = (code: string) => Object.assign(new Error(`${code}: said by the system`), { code });
  it.each([["EBUSY", true], ["EMFILE", true], ["ENOSPC", false], ["EACCES", false]])("%s: whether to select it again", (code, again) => {
    expect(whyNotInPlace("/unit", coded(code)).includes("select it again to finish")).toBe(again);
  });
  it("a file held by another change passes; a library that is gone does not, and says what to do", () => {
    expect(whyNotInPlace("/unit", new FilesBusyError())).toContain("select it again to finish");
    const gone = whyNotInPlace("/unit", new LibraryGone());
    expect(gone).not.toContain("select it again");
    expect(gone).toContain("connect the disk");
  });
  it("whose files are in place: a person's are not counted, and what is of neither is named", async () => {
    const [, , unit] = UNITS[0]!;
    const s = await studio(UNITS[0]![1], unit);
    const of = async (attemptNumber: number, files: Record<string, string>) => {
      const outputs = [];
      for (const [path, text] of Object.entries(files)) { s.write(path, text); outputs.push({ path, sha256: await digestFile(join(s.dir, path)) }); }
      return { attemptNumber, outputs };
    };
    const first = await of(1, { "a.md": "a 1", "b.md": "b 1", "reviews/t1.json": "{}" });
    const second = await of(2, { "a.md": "a 2", "b.md": "b 2", "reviews/t1.json": "[]" });
    s.write("reviews/t1.json", "a person's");
    expect(await whoseInPlace(s.dir, first, second)).toBe("the files in place are those of attempt 2");
    s.write("b.md", "somebody's");
    expect(await whoseInPlace(s.dir, first, second)).toBe("the files in place are not all of one take: of attempt 2, a.md; of neither, b.md");
    rmSync(join(s.dir, "b.md"));
    expect(await whoseInPlace(s.dir, first, second)).toContain("of neither, b.md (not there)");
  });
});
