// What a person changed of a take's file is in no take: before a selection or a
// rerun replaces or removes it, it is kept in the unit's file history, said by
// name and id, and put back as any earlier content is.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { LibraryGone } from "@studio/contracts/src/doors.mjs";
import { restoreFile } from "@studio/contracts/src/file-history.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { isJournalEvent } from "@studio/contracts/src/journal-answers.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { digestFile, whoseInPlace, whyNotInPlace } from "../../../src/execution/takes.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const KEY = "operator-key-for-tests";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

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
  const claim = async (principal: Who) => {
    const claimed = await svc.claim(ref, "review-chain", { stage: "upstream", principal, rerun: true });
    if (!claimed.ok) throw new Error(JSON.stringify(claimed));
    return claimed.value;
  };
  const complete = async (principal: Who, leaseId: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    const done = await svc.complete(ref, "review-chain", "upstream", { leaseId, outputs: Object.keys(files), principal });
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
  return { root, dir, write, says, claim, complete, attempt, select, lines, back, keepNothing };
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
