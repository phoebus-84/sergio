// How long a line of a journal may be, what is kept free at the end of one, and
// that one stays where it is, whoever asks and however long it is (ADR-0139).

import assert from "node:assert/strict";
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { appendDecision, readBudget, releaseSpend, reserveSpend, settleSpend } from "../src/budget.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { mostOf } from "../src/held-files.mjs";
import { carryOlder } from "../src/older-spend.mjs";
import { signReceipt } from "../src/receipt.mjs";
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
  assert.match((await reserve(dir, episode, 10)).reason, /its journal is full: it is read up to 64 MiB.*The engine cannot set it aside yet\. The call was not made/);
  assert.match(await journalFull(dir), /is full/);
  assert.equal(await appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data: { stageId: "a", leaseId: "l", attemptNumber: 1, error: "x" } }), null);
  // A provider that answers at length has its money recorded all the same.
  assert.deepEqual(await settleSpend(dir, { episode, reserveId: first.reserveId, cost: usd(310_000), basis: "provider", detail: { said: Array.from({ length: 150 }, () => "x".repeat(9_000)) } }), { ok: true });
  assert.deepEqual(await releaseSpend(dir, { episode, reserveId: second.reserveId, reason: "stopped" }), { ok: true });
  const { committedMicros, open } = await readBudget(dir, { envelope });
  assert.deepEqual([committedMicros, open.length], [310_000, 0]);
});

test("nothing is put aside where its settling, and that of each still open, may not fit", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  const open = [];
  for (let i = 0; i < 64; i += 1) open.push((await reserve(dir, episode, 10)).reserveId);
  fill(dir, episode, MOST - JOURNAL_ROOM - 5_000);
  const refused = await reserve(dir, episode, 10);
  assert.deepEqual([refused.code, /is full/.test(refused.reason)], ["BUDGET_UNRECORDED", true]);
  assert.deepEqual(await releaseSpend(dir, { episode, reserveId: open[0], reason: "stopped" }), { ok: true });
  assert.equal((await reserve(dir, episode, 10)).ok, true);
});

test("what is kept at the end takes a person's signed yes or no, and no line that anybody else writes", async (t) => {
  const root = library(t), [at, episode] = UNITS["a shot"], dir = path.join(root, at);
  const sign = (record) => signReceipt(record, KEY);
  const record = { stageId: "plan", decision: "approved", origin: "human", at: "2026-01-01T00:00:00.000Z", binding: { planHash: "a", outputs: [] } };
  const put = (type, data) => appendDecision(dir, { type, actor: "runtime", episode, data }, { root });
  fill(dir, episode, MOST - 200_000);
  for (const [type, data] of [
    ["approval-granted", record], ["approval-granted", sign({ ...record, origin: "agent" })], ["approval-granted", { ...record, signature: "" }],
    ["approval-rejected", { ...record, decision: "rejected" }], ["approval-requested", sign({ ...record, decision: "requested" })],
    ["stage-leased", { stageId: "plan", leaseId: "l", attemptNumber: 1, ttlMs: 1, expiresAt: "2026-01-01T00:00:00.000Z", holder: "h" }],
    ["stage-released", { stageId: "plan", leaseId: "l", attemptNumber: 1 }], ["stage-completed", { stageId: "plan", leaseId: "l", attemptNumber: 1, outputs: [] }],
    ["tool-run", { tool: "t", origin: "human", outcome: "completed", correlationId: "c", params: {} }], ["take-selected", sign({ ...record, decision: "selected" })],
  ]) assert.equal(await put(type, data), null, `${type} ${JSON.stringify(data).slice(0, 80)}`);
  assert.equal(await appendJournalEvent(dir, { type: "approval-granted", actor: "runtime", episode, data: sign(record) }), null, "but by its own road, which holds the ledger");
  const size = statSync(journal(dir)).size;
  assert.equal(size, MOST - 200_000);
  assert.ok(await put("approval-granted", sign(record)));
  assert.ok(await put("approval-rejected", sign({ ...record, decision: "rejected", note: "no" })));
  // Nor past what is read of one.
  fill(dir, episode, MOST - 200);
  assert.equal(await put("approval-granted", sign(record)), null);
});

const KEY = "a-key-of-a-person-for-this-test";
/** A person's decision as long as the files it names make it. */
const decision = (files) => signReceipt({ stageId: "plan", decision: "rejected", origin: "human", at: "2026-01-01T00:00:00.000Z", binding: { planHash: "a", outputs: Array.from({ length: files }, (_, i) => ({ path: `artifacts/${"n".repeat(200)}-${i}.png`, sha256: "a".repeat(64) })) }, note: "no" }, KEY);
/** What a provider answered, as long as it may be. */
const LONG_ANSWER = { providerRequestId: "r".repeat(100_000), detail: { said: Array.from({ length: 200 }, () => "x".repeat(9_000)) }, binding: { also: "y".repeat(100_000) } };

for (const count of [3, 64, 200]) {
  test(`what was put aside can always be closed: ${count} reservations, opened early, and everything else the journal takes`, { timeout: 60_000 }, async (t) => {
    const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
    const open = [];
    for (let i = 0; i < count; i += 1) open.push((await reserve(dir, episode, 10)).reserveId);
    // The lines of any work, long ones and then short, until none is taken.
    fill(dir, episode, 50 * 2 ** 20);
    for (const files of [1_000, 10, 0]) {
      for (;;) if (!(await appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data: { stageId: "a", leaseId: "l", attemptNumber: 1, error: "x", files: Array.from({ length: files }, () => "y".repeat(900)) } }))) break;
    }
    const left = () => MOST - statSync(journal(dir)).size;
    assert.ok(left() >= count * 32 * 1024, "by any work");
    // And the decisions of a person, as long as the work makes them.
    let decided = 0;
    for (const files of [1_500, 0]) {
      for (; decided < 10_000; decided += 1) if (!(await appendDecision(dir, { type: "approval-rejected", actor: "runtime", episode, data: decision(files) }, { root }))) break;
    }
    assert.ok(decided > 0);
    assert.ok(left() >= count * 32 * 1024, "by what a person decides");
    let said;
    for (const reserveId of open.slice(0, 3)) {
      const before = statSync(journal(dir)).size;
      assert.deepEqual(await settleSpend(dir, { episode, reserveId, cost: usd(10), basis: "provider", ...LONG_ANSWER }), { ok: true });
      said = JSON.parse(readFileSync(journal(dir)).subarray(before).toString("utf-8"));
      assert.ok(statSync(journal(dir)).size - before <= 32 * 1024, "a settling is no longer than what is counted for it");
    }
    // The rest by the line that one wrote, each as long: every call reads the whole ledger, and they are many.
    for (const reserveId of open.slice(3)) assert.ok(await appendJournalEvent(dir, { type: "spend-settled", actor: "pi", episode, data: { ...said.data, reserveId } }), reserveId);
    const { open: still, committedMicros } = await readBudget(dir, { envelope });
    assert.deepEqual([still.length, committedMicros], [0, count * 10]);
  });
}

test("no more are open at a time than there is room to close", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  const { reserveId } = await reserve(dir, episode, 10);
  const line = readFileSync(journal(dir), "utf-8");
  appendFileSync(journal(dir), Array.from({ length: 959 }, (_, i) => line.replaceAll(reserveId, `${reserveId.slice(0, -4)}${String(i).padStart(4, "0")}`)).join(""));
  const refused = await reserve(dir, episode, 10);
  assert.deepEqual([refused.code, /^960 reservations are open on this ledger/.test(refused.reason)], ["BUDGET_UNRECORDED", true]);
  assert.deepEqual(await releaseSpend(dir, { episode, reserveId, reason: "stopped" }), { ok: true });
  assert.equal((await reserve(dir, episode, 10)).ok, true);
});

test("far from the end of a journal a line asks nothing of it but its length", async (t) => {
  const root = library(t), [at, episode] = UNITS["an episode"], dir = path.join(root, at);
  fill(dir, episode, 20 * 2 ** 20);
  const { openSync } = fs;
  t.after(() => { fs.openSync = openSync; syncBuiltinESMExports(); });
  let opened = 0;
  fs.openSync = (...given) => { opened += 1; return openSync(...given); };
  syncBuiltinESMExports();
  const put = () => appendJournalEvent(dir, { type: "stage-failed", actor: "runtime", episode, data: { stageId: "a", leaseId: "l", attemptNumber: 1, error: "x" } });
  assert.ok(await put());
  assert.ok(await appendDecision(dir, { type: "approval-rejected", actor: "runtime", episode, data: decision(0) }, { root }));
  assert.equal(opened, 0);
});

for (const [unit, [at, episode]] of Object.entries(UNITS)) {
  for (const kept of ["a file", "a link to one"]) {
    test(`the journal of ${unit}, ${kept}, stays where it is whoever asks and however long it is, with what was spent in it`, async (t) => {
      const root = library(t), dir = path.join(root, at);
      assert.ok((await reserve(dir, episode, 900_000)).ok);
      if (kept !== "a file") {
        writeFileSync(path.join(root, "kept.jsonl"), readFileSync(journal(dir)));
        rmSync(journal(dir));
        symlinkSync(path.join(root, "kept.jsonl"), journal(dir));
      }
      for (const size of [null, MOST - JOURNAL_ROOM + 1, MOST + 5_000_000]) {
        if (size !== null) fill(dir, episode, size);
        const was = statSync(journal(dir));
        for (const origin of ["human", "agent"]) {
          const history = { ...person(root, episode, dir), origin };
          for (const to of ["journal/events-1.jsonl", "aside.jsonl"]) assert.equal((await moveFile(history, { from: JOURNAL, to })).outcome, "record");
          assert.equal((await deleteFile(history, { path: JOURNAL })).outcome, "record");
          assert.equal((await writeFiles(history, [{ path: JOURNAL, content: Buffer.from("") }])).outcome, "record");
        }
        const now = statSync(journal(dir));
        assert.deepEqual([now.ino, now.size], [was.ino, was.size]);
        assert.equal((await reserve(dir, episode, 900_000)).ok, false);
      }
    });
  }
}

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
