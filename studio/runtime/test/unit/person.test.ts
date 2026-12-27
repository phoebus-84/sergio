// This copy's person, and another operator key for them (ADR-0127): what they
// decided with the key before counts with the one after, on their own copy, the
// key before is kept and never said, and a run that was stopped goes on.

import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { buildGateReview } from "@studio/contracts/src/gate-review.mjs";
import { peopleOf, personBeside, validatePeople } from "@studio/contracts/src/people.mjs";
import { personKeyOf } from "@studio/contracts/src/person-key.mjs";
import { readOperatorKey } from "@studio/contracts/src/operator-key.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { accept, listBy, putList, putVouched } from "../../../contracts/test/lib/shared-channel.mjs";
import { buildTakeSelection } from "@studio/contracts/src/takes.mjs";
import { keyReplacedSaid, namePerson, noticeKey, personHere, replaceKey, unproven } from "../../src/person.js";

/** A disk that loses what is said of a person's decisions as it is written, when a test says so. */
const disk = vi.hoisted(() => ({ loses: false }));
vi.mock("@studio/contracts/src/people.mjs", async (original) => {
  const people = await original<typeof import("@studio/contracts/src/people.mjs")>();
  return { ...people, vouching: (...asked: Parameters<typeof people.vouching>) => (disk.loses ? { ...people.vouching(...asked), write: () => {} } : people.vouching(...asked)) };
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const made = (name: string) => { const dir = mkdtempSync(join(tmpdir(), name)); dirs.push(dir); return dir; };
const newKey = () => randomBytes(32).toString("base64url");
const HASH = "a".repeat(64);
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)])).sort();

/** A library with a decision of every kind a person signs, each with `key`: five in a channel, two in a film. */
async function studio(key = newKey()) {
  const [root, keys] = [made("person-"), made("person-keys-")];
  const keyFile = join(keys, "operator-key");
  const write = (file: string, text: string, mode = 0o600) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, { mode }); };
  write(keyFile, key);
  const review = (unit: string, stageId: string, decision: "approved" | "rejected" = "approved") =>
    buildGateReview({ stageId, decision, origin: "human", actor: "runtime", episode: unit, note: "Said.", binding: { planHash: HASH, outputs: [{ path: "a.md", sha256: HASH }] } });
  const sign = (record: object, by = key) => signReceipt(record as never, by) as unknown as Record<string, unknown>;
  const say = async (dir: string, unit: string, type: string, data: object, actor = "runtime") => {
    const [channel, series, episode] = unit.split("/") as [string, string, string];
    mkdirSync(join(root, dir), { recursive: true });
    expect(await appendJournalEvent(join(root, dir), { type, actor, episode: { channel, series, episode }, data } as never)).toBeTruthy();
  };
  const ONE = "harbour/series/boats/episodes/one";
  await say(ONE, "harbour/boats/one", "approval-granted", sign(review("harbour/boats/one", "script")));
  await say(ONE, "harbour/boats/one", "take-selected", sign(buildTakeSelection({ stageId: "script", origin: "human", actor: "runtime", attemptNumber: 1, leaseId: "l1", outputs: [{ path: "a.md", sha256: HASH }], episode: "harbour/boats/one" })));
  await say(ONE, "harbour/boats/one", "stage-retry-granted", sign({ stageId: "script", decision: "retry", origin: "human", episode: "harbour/boats/one", at: new Date(0).toISOString(), note: "Again.", binding: { nextAttempt: 4 } }), "human");
  write(join(root, ONE, "artifacts/layout-sheet/review.json"), JSON.stringify(sign(review("harbour/boats/one", "layout-sheet"))));
  write(join(root, "harbour/series/boats/templates/look/references/r1.json"), JSON.stringify({ id: "r1", approval: sign(review("harbour/boats/one", "reference-review")) }));
  write(join(root, "tide/film.yaml"), "title: Tide\n");
  await say("tide", "tide/_/_", "approval-granted", sign(review("tide/_/_", "development")));
  await say("tide/scenes/shore/shots/close", "tide/shore/close", "approval-rejected", sign(review("tide/shore/close", "look", "rejected")));
  // What is nobody's decision, or nobody's that a key shows, is neither carried over nor in the way.
  await say(ONE, "harbour/boats/one", "approval-requested", buildGateReview({ stageId: "script", decision: "requested", origin: "agent", actor: "runtime", episode: "harbour/boats/one", binding: { outputs: [{ path: "a.md", sha256: HASH }] } }));
  const read = () => readFileSync(keyFile, "utf-8").trim();
  const asides = () => readdirSync(keys).filter((name) => name.includes(".replaced-")).map((name) => join(keys, name));
  /** The decisions that count with the key there is, of the seven. */
  const count = () => 7 - unproven(root, read()).decisions;
  return { root, keys, keyFile, key, sign, say, review, write, read, asides, count };
}

describe("replacing the operator key", () => {
  it("carries over every kind of decision, and keeps the key before beside the new one", async () => {
    const s = await studio();
    expect(s.count()).toBe(7);
    const journal = join(s.root, "harbour/series/boats/episodes/one/journal/events.jsonl");
    const before = readFileSync(journal, "utf-8");
    const done = replaceKey({ root: s.root, keyFile: s.keyFile });
    const now = s.read();
    expect(now).not.toBe(s.key);
    expect(done).toEqual({ replaced: true, key: personKeyOf(now), kept: s.asides()[0], carried: 7, already: 0, unverified: 0, left: [] });
    expect(readFileSync(s.asides()[0]!, "utf-8")).toBe(s.key);
    if (process.platform !== "win32") for (const file of [s.keyFile, ...s.asides()]) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(s.count()).toBe(7);
    // Each as it was written: what is new is one file a project, and says whose they are.
    expect(readFileSync(journal, "utf-8")).toBe(before);
    expect(files(s.root).filter((file) => file.includes(".people"))).toEqual(["harbour", "tide"].map((name) => join(s.root, name, ".people/vouched", `${personKeyOf(now)}.json`)));
    const [record] = parseJournal(before).map(({ data }) => data);
    expect(peopleOf(s.root, "harbour", { key: now }).standingOf(record)).toMatchObject({ standing: "vouched", permits: true, by: personKeyOf(now) });
    expect(personHere(s.keyFile, now)).toEqual({ key: personKeyOf(now), name: null, replaced: null });
    expect(JSON.stringify(done)).not.toContain(s.key);
    for (const file of files(s.root)) expect(readFileSync(file, "utf-8")).not.toContain(s.key);
  });

  it("asked again does nothing, but for what the key before signed meanwhile", async () => {
    const s = await studio();
    replaceKey({ root: s.root, keyFile: s.keyFile });
    const [key, had] = [s.read(), files(s.root).map((file) => readFileSync(file, "utf-8"))];
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toEqual({ replaced: false, key: personKeyOf(key), kept: null, carried: 0, already: 7, unverified: 0, left: [] });
    expect([s.read(), files(s.root).map((file) => readFileSync(file, "utf-8")), s.asides().length]).toEqual([key, had, 1]);
    // A gateway that was not started again goes on with the key it read.
    await s.say("tide", "tide/_/_", "approval-granted", s.sign(s.review("tide/_/_", "cut")));
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ replaced: false, carried: 1, already: 7 });
    expect(unproven(s.root, key).decisions).toBe(0);
  });

  it("once more, carries over what was carried over before too", async () => {
    const s = await studio();
    replaceKey({ root: s.root, keyFile: s.keyFile, now: new Date(1e12) });
    const second = s.read();
    await s.say("tide", "tide/_/_", "approval-granted", s.sign(s.review("tide/_/_", "cut"), second));
    expect(replaceKey({ root: s.root, keyFile: s.keyFile, again: true, now: new Date(2e12) })).toMatchObject({ replaced: true, carried: 8, unverified: 0 });
    expect(s.asides().map((file) => readFileSync(file, "utf-8"))).toEqual([s.key, second]);
    expect(unproven(s.root, s.read()).decisions).toBe(0);
  });

  it("stopped anywhere, goes on when it is asked again, with one new key", async () => {
    for (const stop of ["the key made", "one project said", "all said", "the key before kept", "the new one in its place", "half a key written"]) {
      const s = await studio();
      const next = `${s.keyFile}.next`;
      const key = newKey();
      writeFileSync(next, stop === "half a key written" ? key.slice(0, 20) : key, { mode: 0o600 });
      if (!["the key made", "half a key written"].includes(stop)) {
        // What was said by then, as the run that was stopped said it.
        const [other, otherFile] = [made("person-other-"), "operator-key"];
        writeFileSync(join(other, otherFile), key, { mode: 0o600 });
        writeFileSync(join(other, "before"), s.key, { mode: 0o600 });
        replaceKey({ root: s.root, keyFile: join(other, otherFile), oldKeyFile: join(other, "before") });
        if (stop === "one project said") rmSync(join(s.root, "tide/.people"), { recursive: true });
      }
      const kept = `${s.keyFile}.replaced-before`;
      if (stop === "the key before kept" || stop === "the new one in its place") writeFileSync(kept, s.key, { mode: 0o600 });
      if (stop === "the new one in its place") { writeFileSync(s.keyFile, key); rmSync(next); }
      const done = replaceKey({ root: s.root, keyFile: s.keyFile });
      expect(done.carried + done.already, stop).toBe(7);
      if (stop === "half a key written") expect(s.read()).not.toBe(s.key);
      else expect(s.read(), stop).toBe(key);
      expect(done.key).toBe(personKeyOf(s.read()));
      expect([s.count(), existsSync(next), s.asides().map((file) => readFileSync(file, "utf-8"))], stop).toEqual([7, false, [s.key]]);
    }
  });

  it("with a key somebody replaced otherwise, carries over what the one before shows, and replaces none", async () => {
    const s = await studio("a short key of somebody's");
    const [now, before] = [newKey(), join(s.keys, "before")];
    s.write(before, s.key);
    s.write(s.keyFile, now);
    expect(s.count()).toBe(0);
    await s.say("tide", "tide/_/_", "approval-granted", s.sign(s.review("tide/_/_", "cut"), newKey()));
    expect(replaceKey({ root: s.root, keyFile: s.keyFile, oldKeyFile: before, dryRun: true })).toMatchObject({ replaced: false, carried: 7 });
    expect(files(s.root).some((file) => file.includes(".people"))).toBe(false);
    expect(replaceKey({ root: s.root, keyFile: s.keyFile, oldKeyFile: before })).toEqual({ replaced: false, key: personKeyOf(now), kept: null, carried: 7, already: 0, unverified: 1, left: [] });
    expect([s.read(), readFileSync(before, "utf-8"), s.count()]).toEqual([now, s.key, 6]);
    expect(() => replaceKey({ root: s.root, keyFile: s.keyFile, oldKeyFile: join(s.keys, "none") })).toThrow(/no key at/);
  });

  it("a dry run writes nothing, and says how many", async () => {
    const s = await studio();
    const had = [...files(s.root), ...files(s.keys)];
    expect(replaceKey({ root: s.root, keyFile: s.keyFile, dryRun: true })).toMatchObject({ replaced: false, carried: 7, kept: null });
    expect([...files(s.root), ...files(s.keys)]).toEqual(had);
    expect(s.read()).toBe(s.key);
  });

  it("stops before the key is another when what is to be said cannot be", async () => {
    const s = await studio();
    symlinkSync(made("person-elsewhere-"), join(s.root, "tide/.people"));
    expect(() => replaceKey({ root: s.root, keyFile: s.keyFile })).toThrow();
    expect([s.read(), s.count()]).toEqual([s.key, 7]);
  });
});

describe("what cannot be carried over", () => {
  const ONE = "harbour/series/boats/episodes/one/journal/events.jsonl";
  const add = (s: { root: string }, line: string, file = ONE) => writeFileSync(join(s.root, file), `${line}\n`, { flag: "a" });
  /** Every decision that was carried counts with the new key, and what is said of it can be read and added to. */
  const holds = (s: Awaited<ReturnType<typeof studio>>, carried: number) => {
    const { decisions } = unproven(s.root, s.read());
    expect(decisions).toBe(0);
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ replaced: false, carried: 0, already: carried });
  };

  it("a line with no id, or one that is no id, is told by its place and spoils nothing beside it", async () => {
    const s = await studio();
    const line = (id: unknown, stage: string) => JSON.stringify({ type: "approval-granted", at: new Date(0).toISOString(), ...(id === undefined ? {} : { id }), data: s.sign(s.review("harbour/boats/one", stage)) });
    [undefined, "", 7, null, "x".repeat(2000), {}].forEach((id, i) => add(s, line(id, `stage-${i}`)));
    const done = replaceKey({ root: s.root, keyFile: s.keyFile });
    expect(done).toMatchObject({ replaced: true, carried: 13, unverified: 0, left: [] });
    holds(s, 13);
  });

  it("a line that is no event is passed over, and said by its file and line", async () => {
    const s = await studio();
    for (const line of ["null", "7", "[]", "\"x\"", "{ half"]) add(s, line);
    const done = replaceKey({ root: s.root, keyFile: s.keyFile });
    expect(done).toMatchObject({ replaced: true, carried: 7 });
    expect(done.left).toEqual([5, 6, 7, 8, 9].map((line) => ({ file: ONE, line, why: expect.any(String) })));
    s.write(s.keyFile, newKey());
    expect(noticeKey({ root: s.root, keyFile: s.keyFile, key: s.read(), made: true })).toMatchObject({ decisions: 7, more: true });
  });

  it("a decision of no unit is left, and said", async () => {
    const s = await studio();
    add(s, JSON.stringify({ id: "e", type: "approval-granted", at: "", data: s.sign({ ...s.review("harbour/boats/one", "script"), episode: "harbour//one" }) }));
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ carried: 7, unverified: 1, left: [{ file: ONE, line: 5, why: expect.stringMatching(/no unit/) }] });
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ carried: 0, already: 7, unverified: 1 });
  });

  it("a file that cannot be read is said, with those that could carried over; and is carried when it can be", async () => {
    const s = await studio();
    const journal = join(s.root, ONE);
    const review = join(s.root, "harbour/series/boats/episodes/one/artifacts/layout-sheet/review.json");
    const [was, sheet] = [readFileSync(journal, "utf-8"), readFileSync(review, "utf-8")];
    rmSync(journal);
    mkdirSync(journal);
    writeFileSync(review, "{ half");
    const done = replaceKey({ root: s.root, keyFile: s.keyFile });
    expect(done).toMatchObject({ replaced: true, carried: 3 });
    expect(done.left).toEqual([{ file: ONE, why: expect.stringMatching(/cannot be read/) }, { file: ONE.replace("journal/events.jsonl", "artifacts/layout-sheet/review.json"), why: expect.any(String) }]);
    rmSync(journal, { recursive: true });
    writeFileSync(journal, was);
    writeFileSync(review, sheet);
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ replaced: false, carried: 4, already: 3, left: [] });
  });

  it("more than one file may say is refused, with the key as it was and nothing written", async () => {
    const s = await studio();
    const lines = Array.from({ length: 10_001 }, (_, i) => JSON.stringify({ id: `e${i}`, type: "approval-granted", at: "", data: s.sign(s.review("harbour/boats/one", `stage-${i}`)) }));
    add(s, lines.join("\n"));
    const had = files(s.root);
    expect(() => replaceKey({ root: s.root, keyFile: s.keyFile })).toThrow(/harbour .*10000/);
    expect([s.read(), files(s.root), files(s.keys)]).toEqual([s.key, had, [s.keyFile]]);
  });

  it("ids of any length and any letters are told by their place, and all is carried over", async () => {
    const s = await studio();
    add(s, Array.from({ length: 2500 }, (_, i) => JSON.stringify({ id: `${"決".repeat(1000)}${i}`, type: "approval-granted", at: "", data: s.sign(s.review("harbour/boats/one", `stage-${i}`)) })).join("\n"));
    expect(replaceKey({ root: s.root, keyFile: s.keyFile })).toMatchObject({ replaced: true, carried: 2507, unverified: 0 });
    holds(s, 2507);
  });

  it("the key stays when what was written is not there to be read again", async () => {
    const s = await studio();
    // Whatever it is that takes it away between the writing and the reading.
    disk.loses = true;
    try {
      expect(() => replaceKey({ root: s.root, keyFile: s.keyFile })).toThrow(/would not count with the other key/);
    } finally {
      disk.loses = false;
    }
    expect([s.read(), s.asides()]).toEqual([s.key, []]);
  });

  it("what a person before vouched for is theirs, and what anybody else did is not", async () => {
    const s = await studio();
    const [ada, eve] = [newKey(), newKey()];
    const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: s.key, name: "Me" }]);
    putList(s.root, "harbour", list);
    s.write(join(s.keys, "read"), s.key);
    accept(s.root, readOperatorKey(join(s.keys, "read"))!, [["harbour", list]]);
    const theirs = s.sign(s.review("harbour/boats/one", "theirs"), eve);
    putVouched(s.root, "harbour", ada, list, [theirs]);
    add(s, JSON.stringify({ id: "e", type: "approval-granted", at: "", data: theirs }));
    expect(peopleOf(s.root, "harbour", { key: s.key }).standingOf(theirs)).toMatchObject({ standing: "vouched", name: "Ada" });
    expect(replaceKey({ root: s.root, keyFile: join(s.keys, "read") })).toMatchObject({ carried: 7 });
    expect(peopleOf(s.root, "tide", { key: readFileSync(join(s.keys, "read"), "utf-8") }).standingOf(theirs).permits).toBe(false);
  });

  it("a key set aside that is empty is said, and stops none of the others", async () => {
    const s = await studio();
    replaceKey({ root: s.root, keyFile: s.keyFile });
    s.write(`${s.keyFile}.replaced-0`, "");
    await s.say("tide", "tide/_/_", "approval-granted", s.sign(s.review("tide/_/_", "cut")));
    const done = replaceKey({ root: s.root, keyFile: s.keyFile });
    expect(done).toMatchObject({ replaced: false, carried: 1, already: 7 });
    expect(done.left).toEqual([{ file: `${s.keyFile}.replaced-0`, why: expect.stringMatching(/empty.+move it away/) }]);
  });
});

describe("a studio that starts", () => {
  const start = (s: { root: string; keyFile: string; read(): string }, more = {}) => noticeKey({ root: s.root, keyFile: s.keyFile, key: s.read(), made: false, now: new Date(0), ...more });

  it("says nothing of a key that is the one it had, and keeps whose it is", async () => {
    const s = await studio();
    expect(start(s)).toBeNull();
    expect(validatePeople("PersonRecord", personBeside(s.keyFile))).toEqual([]);
    expect(personBeside(s.keyFile)).toMatchObject({ key: personKeyOf(s.key), name: null, replaced: null });
    expect(files(s.root).some((file) => file.includes(".people"))).toBe(false);
    expect(start(s)).toBeNull();
  });

  it("says how many decisions another key leaves out, until they count again", async () => {
    for (const how of ["made", "changed"] as const) {
      const s = await studio();
      if (how === "changed") start(s);
      s.write(join(s.keys, "before"), s.key);
      s.write(s.keyFile, newKey());
      const said = { at: new Date(0).toISOString(), decisions: 7, more: false };
      expect(start(s, { made: how === "made" })).toEqual(said);
      expect(start(s, { now: new Date(5) })).toEqual(said);
      expect(personHere(s.keyFile, s.read()).replaced).toEqual(said);
      expect(keyReplacedSaid(said)).toMatch(/7 decisions .+ replace-key --old-key-file/);
      replaceKey({ root: s.root, keyFile: s.keyFile, oldKeyFile: join(s.keys, "before") });
      expect(personHere(s.keyFile, s.read()).replaced).toBeNull();
      expect(start(s)).toBeNull();
    }
  });

  it("in an empty library says nothing of a key it has just made", async () => {
    const s = await studio();
    expect(noticeKey({ root: made("person-empty-"), keyFile: s.keyFile, key: s.read(), made: true })).toBeNull();
  });

  it("reads no more of a large library than it may, and says that there may be more", async () => {
    const s = await studio();
    s.write(s.keyFile, newKey());
    const some = start(s, { made: true, most: { units: 1, bytes: 1e9 } })!;
    expect(some.more).toBe(true);
    expect(some.decisions).toBeLessThan(7);
    expect(start(s, { made: true, most: { units: 100, bytes: 0 } })).toBeNull();
  });

  it("with a short key says why there is no person's, and leaves no trace of it", async () => {
    const s = await studio("short");
    expect(start(s)).toBeNull();
    expect(personHere(s.keyFile, "short")).toEqual({ key: null, why: expect.stringMatching(/43 characters/), name: null, replaced: null });
    expect(readFileSync(`${s.keyFile}.person.json`, "utf-8")).not.toContain("short");
    expect(personBeside(s.keyFile)!.key).toBeNull();
  });
});

it("a name is kept as it can be shown, and nothing else is", async () => {
  const s = await studio();
  expect(namePerson(s.keyFile, s.key, "  Ada\u0300 ")).toMatchObject({ name: "Adà", key: personKeyOf(s.key) });
  for (const wrong of ["", "  ", "a\nb", "\u202eadA", "x".repeat(81)]) expect(() => namePerson(s.keyFile, s.key, wrong)).toThrow(/no name/);
  expect(personHere(s.keyFile, s.key).name).toBe("Adà");
  expect(namePerson(s.keyFile, s.key, null).name).toBeNull();
});

describe("vpr person", () => {
  const CLI = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
  const vpr = (s: { root: string; keyFile: string }, args: string[], env: Record<string, string> = {}, more: string[] = []) => {
    const run = spawnSync(process.execPath, [...more, CLI, "person", ...args, "--json"], { encoding: "utf-8", env: { ...process.env, AVG_HEADLESS: "", AVG_OPERATOR_KEY_FILE: s.keyFile, AVG_LIBRARY_ROOT: s.root, ...env } });
    return { status: run.status, text: run.stdout + run.stderr, body: JSON.parse(run.stdout || "{}") };
  };

  it("says who it is, names them and replaces the key, and never says a key", async () => {
    const s = await studio();
    expect(vpr(s, []).body).toMatchObject({ key: personKeyOf(s.key), name: null });
    expect(vpr(s, ["name", "Ada", "Lovelace"]).body).toMatchObject({ name: "Ada Lovelace" });
    const done = vpr(s, ["replace-key"]);
    expect(done.body, done.text).toMatchObject({ replaced: true, carried: 7, key: personKeyOf(s.read()), message: expect.stringMatching(/7 decisions .+ are carried over/), warning: expect.stringMatching(/if somebody else had that key/) });
    const again = vpr(s, ["replace-key"]);
    expect(again.body).toMatchObject({ replaced: false, carried: 0, already: 7 });
    for (const { text } of [done, again]) for (const key of [s.key, s.read()]) expect(text).not.toContain(key);
    expect(vpr(s, []).body).toMatchObject({ key: personKeyOf(s.read()), name: "Ada Lovelace", replaced: null });
  });

  it("is the operator's alone, and refuses what it does not know", async () => {
    const s = await studio();
    for (const args of [[], ["name", "Ada"], ["replace-key"]]) expect(vpr(s, args, { AVG_HEADLESS: "1" })).toMatchObject({ status: 2, body: { error: expect.stringMatching(/only the operator/) } });
    for (const args of [["name"], ["other"], ["replace-key", "more"], ["replace-key", "--again", "--old-key-file", "x"]]) expect(vpr(s, args), args.join(" ")).toMatchObject({ status: 1, body: { error: expect.stringMatching(/^Usage/) } });
    expect(s.read()).toBe(s.key);
    expect(files(s.keys)).toEqual([s.keyFile]);
  });

  it("on a runtime that cannot make a person's key says so, and replaces none", async () => {
    const s = await studio();
    const wrong = `data:text/javascript,${encodeURIComponent("import crypto from 'node:crypto'; delete crypto.hkdfSync;")}`;
    const here = vpr(s, [], {}, ["--import", wrong]);
    expect(here.body, here.text).toMatchObject({ key: null, why: expect.stringMatching(/cannot be used for persons' keys/) });
    expect(vpr(s, ["replace-key"], {}, ["--import", wrong])).toMatchObject({ status: 2, body: { error: expect.stringMatching(/cannot be used for persons' keys/) } });
    expect([s.read(), files(s.keys)]).toEqual([s.key, [s.keyFile]]);
  });
});
