// How long a line of a journal may be, what is kept free at the end of one, and
// what of its money a unit goes on with once a person sets one aside (ADR-0139).

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readBudget, releaseSpend, reserveSpend, settleSpend } from "../src/budget.mjs";
import { moveFile, deleteFile } from "../src/file-history.mjs";
import { mostOf } from "../src/held-files.mjs";
import { carryOlder } from "../src/older-spend.mjs";
import { JOURNAL_ROOM, MOST_LINE, MOST_TEXT, appendJournalEvent, buildJournalEvent, journalFull, parseJournal, textTooLong } from "../src/journal.mjs";

const MOST = mostOf("journal");
const usd = (micros) => ({ currency: "USD", micros });
const UNITS = { "an episode": ["lessons/series/physics/episodes/one", { channel: "lessons", series: "physics", episode: "one" }], "a shot": ["tide/scenes/shore/shots/one", { channel: "tide", series: "shore", episode: "one" }] };
const library = (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "room-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({ "lessons/channel.md": "# L\n", "lessons/series/physics/episodes/one/episode.json": "{}", "tide/film.yaml": "title: T\n", "tide/scenes/shore/scene.yaml": "title: S\n", "tide/scenes/shore/shots/one/shot.yaml": "title: O\n" })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
};
const journal = (dir) => path.join(dir, "journal", "events.jsonl");
/** Lines that say nothing of money, until the journal is `to` bytes long. */
const fill = (dir, episode, to) => {
  mkdirSync(path.dirname(journal(dir)), { recursive: true });
  appendFileSync(journal(dir), "");
  const line = (pad) => `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(pad) } }))}\n`;
  const empty = line(0).length, size = statSync(journal(dir)).size;
  const left = to - size, whole = Math.floor(left / 1_000_000) - 1;
  const long = line(1_000_000 - empty);
  for (let i = 0; i < whole; i += 1) appendFileSync(journal(dir), long);
  appendFileSync(journal(dir), line(to - statSync(journal(dir)).size - empty));
  assert.equal(statSync(journal(dir)).size, to);
};
const envelope = { limitMicros: 1_000_000, currency: "USD" };
const reserve = (dir, episode, micros, more = {}) => reserveSpend(dir, { episode, capability: "image", provider: "one", estimate: usd(micros), envelope, ...more });
const person = (root, unit, levelDir) => ({ root, unit, levelDir, origin: "human" });
const JOURNAL = "journal/events.jsonl";

test("a text given for a line is taken up to its most, and the field of a longer one is named", () => {
  assert.equal(textTooLong("note", "è".repeat(MOST_TEXT / 2)), null);
  assert.match(textTooLong("note", `${"è".repeat(MOST_TEXT / 2)}a`), /^"note" is 8193 bytes, over the 8192 /);
  assert.equal(textTooLong("note", undefined), null);
});

test("no line is longer than one may be: a long text in it is cut and says so, and one of very many is not written", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  const data = { stageId: "a", leaseId: "l", attemptNumber: 1, error: "è".repeat(1_000_000) };
  assert.ok(await appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data }));
  const [line] = parseJournal(readFileSync(journal(dir), "utf-8"));
  assert.match(line.data.error, /^è{8192}… \(2000000 bytes; the rest is not kept\)$/);
  const size = statSync(journal(dir)).size;
  assert.ok(size < 20_000);
  assert.equal(await appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data: { ...data, files: Array.from({ length: 200 }, () => "x".repeat(10_000)) } }), null);
  assert.equal(statSync(journal(dir)).size, size);
  assert.ok(MOST_LINE < JOURNAL_ROOM);
});

test("a journal at its end takes the lines that close a reservation, and no other", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  const first = await reserve(dir, episode, 300_000), second = await reserve(dir, episode, 200_000);
  assert.ok(first.ok && second.ok);
  // One that would fit by itself is refused, as its settling would not be sure to.
  fill(dir, episode, MOST - JOURNAL_ROOM - 50);
  const refused = await reserve(dir, episode, 10);
  assert.equal(refused.code, "BUDGET_UNRECORDED");
  fill(dir, episode, MOST - JOURNAL_ROOM + 500);
  assert.match((await reserve(dir, episode, 10)).reason, /journal is as long as one may be \(64 MiB\).*a person sets it aside.*The call was not made/);
  assert.match(await journalFull(dir), /a person sets it aside/);
  assert.equal(await appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data: { stageId: "a", leaseId: "l", attemptNumber: 1, error: "x" } }), null);
  // A provider that answers at length has its money recorded all the same.
  assert.deepEqual(await settleSpend(dir, { episode, reserveId: first.reserveId, cost: usd(310_000), basis: "provider", detail: { said: Array.from({ length: 150 }, () => "x".repeat(9_000)) } }), { ok: true });
  assert.deepEqual(await releaseSpend(dir, { episode, reserveId: second.reserveId, reason: "stopped" }), { ok: true });
  const { committedMicros, open } = await readBudget(dir, { envelope });
  assert.deepEqual([committedMicros, open.length], [310_000, 0]);
});

for (const [unit, [at, episode]] of Object.entries(UNITS)) {
  for (const long of ["full", "longer than is read"]) {
    test(`the journal of ${unit}, ${long}, is moved aside by a person, and its money is in the one that begins`, async (t) => {
      const root = library(t), dir = path.join(root, at);
      mkdirSync(path.join(dir, "assets"), { recursive: true });
      // What was spent before there was a ledger, taken in by the first reservation.
      writeFileSync(path.join(dir, "assets", "manifest.json"), JSON.stringify({ assets: [{ attempts: [{ cost: { currency: "USD", micros: 50_000 } }] }] }));
      const [paid, free, open] = [await reserve(dir, episode, 300_000), await reserve(dir, episode, 200_000), await reserve(dir, episode, 100_000, { purpose: "a picture" })];
      await settleSpend(dir, { episode, reserveId: paid.reserveId, cost: usd(250_000), basis: "provider" });
      await releaseSpend(dir, { episode, reserveId: free.reserveId, reason: "refused" });
      fill(dir, episode, long === "full" ? MOST - JOURNAL_ROOM + 1 : MOST + 5_000_000);
      const was = readFileSync(journal(dir));
      const move = { from: JOURNAL, to: "journal/events-1.jsonl" };
      const byAgent = await moveFile({ ...person(root, episode, dir), origin: "agent" }, move);
      assert.equal(byAgent.outcome, "record");
      assert.equal((await deleteFile(person(root, episode, dir), { path: JOURNAL })).outcome, "record");
      assert.deepEqual(await moveFile(person(root, episode, dir), move), { outcome: "moved", path: JOURNAL, directory: false });
      assert.ok(was.equals(readFileSync(path.join(dir, move.to))));
      const now = await readBudget(dir, { envelope });
      assert.deepEqual([now.spentMicros, now.reservedMicros, now.legacy, now.open.map(({ purpose }) => purpose)], [300_000, 100_000, { micros: 300_000, costed: 2, uncosted: 0 }, ["a picture"]]);
      assert.equal((await reserve(dir, episode, 700_000)).code, "BUDGET_EXCEEDED");
      assert.deepEqual(await settleSpend(dir, { episode, reserveId: open.reserveId, cost: usd(90_000), basis: "provider" }), { ok: true });
      assert.equal((await readBudget(dir, { envelope })).committedMicros, 390_000);
      assert.deepEqual(readdirSync(path.join(dir, "journal")).filter((name) => name.endsWith(".jsonl") || name.includes("tmp")).sort(), ["events-1.jsonl", "events.jsonl"]);
    });
  }
}

test("a journal that a link leads to is the journal: it is not taken from under what was spent in it, and is set aside once it is full", async (t) => {
  const root = library(t), [at, episode] = UNITS["a shot"], dir = path.join(root, at);
  assert.ok((await reserve(dir, episode, 900_000)).ok);
  const kept = path.join(root, "kept.jsonl");
  writeFileSync(kept, readFileSync(journal(dir)));
  rmSync(journal(dir));
  symlinkSync(kept, journal(dir));
  const move = { from: JOURNAL, to: "aside.jsonl" };
  for (const answer of [await moveFile(person(root, episode, dir), move), await deleteFile(person(root, episode, dir), { path: JOURNAL })]) assert.equal(answer.outcome, "record");
  assert.equal((await reserve(dir, episode, 900_000)).code, "BUDGET_EXCEEDED");
  fill(dir, episode, MOST + 10);
  assert.equal((await moveFile(person(root, episode, dir), move)).outcome, "moved");
  assert.equal((await readBudget(dir, { envelope })).committedMicros, 900_000);
  assert.equal((await reserve(dir, episode, 900_000)).code, "BUDGET_EXCEEDED");
});

test("a line of money that cannot be read is counted as a cost that is not known", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  const one = await reserve(dir, episode, 300_000);
  await settleSpend(dir, { episode, reserveId: one.reserveId, cost: usd(250_000), basis: "provider" });
  appendFileSync(journal(dir), '{"type":"spend-settled","data":{"reser\n');
  fill(dir, episode, MOST + 10);
  assert.equal((await moveFile(person(root, episode, dir), { from: JOURNAL, to: "aside.jsonl" })).outcome, "moved");
  assert.deepEqual((await readBudget(dir, { envelope })).legacy, { micros: 250_000, costed: 1, uncosted: 1 });
});

test("what was spent before the ledger is not taken in where the journal or the manifest cannot be read, and it is said of the right one", async (t) => {
  for (const [make, file, says] of [
    [(at) => { rmSync(at, { force: true }); mkdirSync(at); }, JOURNAL, /^journal\/events\.jsonl cannot be read: it is not a file/],
    [(at) => truncateSync(at, MOST + 1), JOURNAL, new RegExp(`^journal/events\\.jsonl cannot be read: it is ${MOST + 1} bytes`)],
    [(at) => { rmSync(at, { force: true }); mkdirSync(at); }, "assets/manifest.json", /assets\/manifest\.json cannot be read \(it is a link, or no file\)/],
    [(at) => truncateSync(at, mostOf("assets") + 1), "assets/manifest.json", /assets\/manifest\.json cannot be read \(it is larger than any manifest\)/],
  ]) {
    const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
    for (const [name, text] of [[JOURNAL, "{}\n"], ["assets/manifest.json", JSON.stringify({ assets: [{ attempts: [{ cost: { currency: "USD", micros: 50_000 } }] }] })]]) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    make(path.join(dir, file));
    assert.throws(() => carryOlder(dir, episode), (error) => says.test(error.message), file);
    assert.equal((await reserve(dir, episode, 10)).ok, false);
  }
});
