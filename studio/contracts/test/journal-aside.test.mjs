// A full journal set aside by a person: what was spent, who is at work, which
// take stands and what was decided are the same after it as before (ADR-0142).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { readBudget, releaseSpend, reserveSpend, resolveBudgetEnvelope, settleSpend } from "../src/budget.mjs";
import { NotSetAside, journalsAside, setJournalAside, whyMerged } from "../src/journal-aside.mjs";
import { deriveExecutionState, nextAttempt } from "../src/execution-state.mjs";
import { buildJournalEvent, parseJournal } from "../src/journal.mjs";
import { episodePath } from "../src/layout.mjs";
import { keptPointers } from "../src/kept-pointers.mjs";
import { peopleOf } from "../src/people.mjs";
import { reconcileTurn, takeBaseline } from "../src/turn-files.mjs";

const MiB = 2 ** 20, KEY = "a-key-of-a-person-for-this-test";
const usd = (micros) => ({ currency: "USD", micros });
const UNITS = {
  "an episode": { channel: "lessons", series: "physics", episode: "one" }, "a film": { channel: "tide", series: "_", episode: "_" },
  "a scene": { channel: "tide", series: "shore", episode: "_" }, "a shot": { channel: "tide", series: "shore", episode: "one" },
};
const FOLDERS = { "an episode": "lessons/series/physics/episodes/one", "a film": "tide", "a scene": "tide/scenes/shore", "a shot": "tide/scenes/shore/shots/one" };
const library = (t, more = {}) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "aside-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({ "lessons/channel.md": "# L\n", "lessons/series/physics/episodes/one/episode.json": "{}", "tide/film.yaml": "title: T\n", "tide/scenes/shore/scene.yaml": "title: S\n", "tide/scenes/shore/shots/one/shot.yaml": "title: O\n", ...more })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
};
const dirOf = (root, ref) => episodePath(root, ref.channel, ref.series, ref.episode);
const journal = (dir) => path.join(dir, "journal", "events.jsonl");
const put = (dir, ...events) => {
  mkdirSync(path.dirname(journal(dir)), { recursive: true });
  appendFileSync(journal(dir), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
};
/** Lines that are in force for nothing, until the journal is `to` bytes long. */
const fill = (dir, ref, to = 31 * MiB) => {
  put(dir);
  for (let left = to - statSync(journal(dir)).size; left > 0; left -= 1_000_000) {
    put(dir, buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(Math.max(1, Math.min(1_000_000, left)) ) } }));
  }
};
const aside = (root, ref, more = {}) => setJournalAside(root, dirOf(root, ref), ref, { people: peopleOf(root, ref.channel, { key: KEY }), ...more });
const eventsOf = (dir) => parseJournal(readFileSync(journal(dir), "utf-8"), { strict: true });

const BUDGET = "budget: { limitMicros: 9000000, currency: USD, warnAtMicros: 100 }\n";
for (const [what, settings, ledger, payers] of [
  ["an episode, under its own budget", { "lessons/series/physics/episodes/one/settings.yaml": BUDGET }, "an episode", ["an episode"]],
  ["an episode, under its series' budget", { "lessons/series/physics/settings.yaml": BUDGET }, "an episode", ["an episode"]],
  ["an episode, under its channel's budget", { "lessons/settings.yaml": BUDGET }, "an episode", ["an episode"]],
  ["an episode, under no budget", {}, "an episode", ["an episode"]],
  ["a film, which its scene and its shot pay from", { "tide/settings.yaml": BUDGET }, "a film", ["a film", "a scene", "a shot"]],
  ["a scene with a budget of its own", { "tide/scenes/shore/settings.yaml": BUDGET }, "a scene", ["a scene", "a shot"]],
  ["a shot with a budget of its own", { "tide/scenes/shore/shots/one/settings.yaml": BUDGET }, "a shot", ["a shot"]],
]) {
  test(`what was spent reads the same after the journal of ${what} is set aside, and what is open is settled in the new one`, async (t) => {
    const root = library(t, { ...settings, [`${FOLDERS[ledger]}/assets/manifest.json`]: JSON.stringify({ assets: [{ attempts: [{ cost: { currency: "USD", micros: 50_000 } }, {}] }] }) });
    const budgets = () => Promise.all(payers.map(async (one) => {
      const { envelope, from, ledgerDir } = await resolveBudgetEnvelope(root, UNITS[one], parseYaml);
      assert.equal(ledgerDir, dirOf(root, UNITS[ledger]));
      return [from, await readBudget(ledgerDir, { envelope, root })];
    }));
    const dir = dirOf(root, UNITS[ledger]), open = [];
    for (const [i, one] of [...payers, ...payers, ...payers].entries()) {
      const spend = (more) => reserveSpend(dir, { root, episode: UNITS[one], capability: "image.generate", provider: "fal", estimate: usd(1_000 + i), correlationId: `run_${i}`, ...more });
      const [settled, released, rented, kept] = [await spend(), await spend(), await spend({ capability: "machine.rent", detail: { machine: "gpu", seconds: 3 } }), await spend({ priced: false })];
      await settleSpend(dir, { root, episode: UNITS[one], reserveId: settled.reserveId, cost: usd(900), basis: i % 2 ? "provider" : "estimate" });
      await releaseSpend(dir, { root, episode: UNITS[one], reserveId: released.reserveId, reason: "stopped" });
      await settleSpend(dir, { root, episode: UNITS[one], reserveId: rented.reserveId, cost: { currency: "EUR", micros: 70 }, basis: "provider", detail: { job: "blender" } });
      open.push(kept.reserveId);
    }
    fill(dir, UNITS[ledger]);
    const before = await budgets();
    assert.equal(before[0][1].counts.open, open.length);
    for (let round = 0; round < 2; round += 1) {
      const answer = await aside(root, UNITS[ledger]);
      assert.deepEqual(await budgets(), before);
      assert.equal(statSync(path.join(dir, answer.aside.file)).size, answer.aside.bytes);
      assert.ok(statSync(journal(dir)).size < MiB);
      fill(dir, UNITS[ledger]);
    }
    for (const reserveId of open) assert.deepEqual(await settleSpend(dir, { root, episode: UNITS[ledger], reserveId, cost: usd(1), basis: "provider" }), { ok: true });
    assert.equal((await budgets())[0][1].counts.open, 0);
  });
}

// ── While others write, and when it is stopped ──────────────────────────────

const LIB = (name) => fileURLToPath(new URL(`../scripts/lib/${name}`, import.meta.url));
const REF = UNITS["an episode"], UNIT = "lessons/physics/one";
const spent = (dir) => reserveSpend(dir, { episode: REF, capability: "image.generate", provider: "fal", estimate: usd(5) });
const childOf = (t, script, ...args) => {
  const child = spawn(process.execPath, [LIB(script), ...args], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  return { child, said: createInterface({ input: child.stdout })[Symbol.asyncIterator](), ended: new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal))) };
};

test("what others add meanwhile is in the old journal or in the new one, once, and what was spent in both readings", { timeout: 120_000 }, async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  for (let i = 0; i < 20; i += 1) await spent(dir);
  fill(dir, REF, 34 * MiB);
  // Each from a process of its own, a line as soon as the one before is there, until it is told to stop.
  const writers = Array.from({ length: 4 }, () => childOf(t, "keep-spending.mjs", dir));
  for (const { said } of writers) assert.equal((await said.next()).value, "ready");
  const answers = [];
  for (let round = 0; round < 3; round += 1) {
    // Some of them first: a line of theirs is some 400 bytes.
    for (const { size } = statSync(journal(dir)); statSync(journal(dir)).size < size + 1_500;) await new Promise((resolve) => setTimeout(resolve, 10));
    answers.push(await aside(root, REF));
    fill(dir, REF, 32 * MiB);
  }
  for (const { child } of writers) child.stdin.end("stop\n");
  const added = (await Promise.all(writers.map(async ({ said }) => JSON.parse((await said.next()).value)))).flat();
  assert.ok(added.length >= 3 * answers.length, `${added.length}`);
  const files = [...answers.map(({ aside: { file } }) => path.join(dir, file)), journal(dir)];
  const last = eventsOf(dir).filter(({ type }) => type === "spend-reserved").map(({ data }) => data.reserveId);
  assert.equal(new Set(last).size, last.length);
  assert.deepEqual(added.filter((id) => !last.includes(id)), []);
  assert.equal((await readBudget(dir, { root })).counts.open, 20 + added.length);
  // And every line is whole in each of them.
  for (const file of files) parseJournal(readFileSync(file, "utf-8"), { strict: true });
});

for (const step of ["made", "named"]) {
  test(`ended as soon as ${step === "made" ? "the new journal is written" : "the old one has its second name"}: the journal is the one it was, and the next time is whole`, { timeout: 60_000 }, async (t) => {
    const root = library(t), dir = dirOf(root, REF);
    await spent(dir);
    fill(dir, REF);
    const was = readFileSync(journal(dir));
    const { ended } = childOf(t, "aside-and-stop.mjs", root, UNIT, step);
    assert.equal(await ended, "SIGKILL");
    assert.ok(readFileSync(journal(dir)).equals(was));
    assert.deepEqual(await journalsAside(dir, eventsOf(dir)[0]), []);
    // Its lock is another's until it lapses: as if it had.
    rmSync(path.join(dir, ".locks"), { recursive: true });
    const { aside: { file } } = await aside(root, REF);
    assert.deepEqual(readdirSync(path.join(dir, "journal")).sort(), [path.basename(file), "events.jsonl"]);
    assert.ok(readFileSync(path.join(dir, file)).equals(was));
    assert.deepEqual(await journalsAside(dir, eventsOf(dir)[0]), [{ file, bytes: was.length, state: "kept" }]);
  });
}

// ── What is refused ─────────────────────────────────────────────────────────

test("it is refused where it could not be whole, each time with what a person does, and nothing is changed", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  const refused = async (code, says) => {
    const there = () => readdirSync(path.join(dir, "journal")).map((name) => [name, lstatSync(path.join(dir, "journal", name)).size]);
    const was = there();
    for (const dryRun of [true, false]) await assert.rejects(aside(root, REF, { dryRun }), (error) => error instanceof NotSetAside && error.code === code && says.test(error.message) && /Nothing was changed$/.test(error.message) && !error.message.includes(root));
    assert.deepEqual(there(), was);
  };
  mkdirSync(path.dirname(journal(dir)), { recursive: true });
  await refused("JOURNAL_HAS_ROOM", /has no journal yet/);
  put(dir);
  await refused("JOURNAL_HAS_ROOM", /it has room, and is set aside once it is over/);
  fill(dir, REF);
  const whole = readFileSync(journal(dir));
  appendFileSync(journal(dir), '{"type":"spend-reserved","da\n');
  await refused("JOURNAL_LINE_UNREADABLE", new RegExp(`^Line ${whole.toString("utf-8").trimEnd().split("\n").length + 1} of the journal is no event that can be read, .*a person mends that line in the file`));
  // One that nobody set aside before, whose lines of a stage are not in an order that can be: with a claim that is not there, and with two at once.
  const [first, second] = [doneOf(1), doneOf(2)];
  for (const lines of [first.slice(1), [first[0], first[1], ...second, first[2]]]) {
    writeFileSync(journal(dir), whole);
    put(dir, ...lines);
    await refused("JOURNAL_STAGE_UNTOLD", /of the stage plan tell no one story, .*a person mends them in the file first/);
  }
  writeFileSync(journal(dir), whole);
  const mark = await takeBaseline(root, REF, "turn_1");
  await refused("TURN_UNDER_WAY", /wait until its turn ends, or stop it/);
  await reconcileTurn(root, REF, "turn_1", { last: true });
  assert.ok(mark);
  rmSync(journal(dir));
  symlinkSync(path.join(root, "elsewhere.jsonl"), journal(dir));
  await refused("JOURNAL_NOT_A_FILE", /is a link, or no file/);
});

test("more than half a journal still in force is not carried: it says how much of it is money", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  await spent(dir);
  const [line] = eventsOf(dir);
  const many = Array.from({ length: 40_000 }, (_, i) => JSON.stringify({ ...line, id: `${line.id.slice(0, -5)}${String(i).padStart(5, "0")}`, data: { ...line.data, reserveId: `${line.data.reserveId.slice(0, -5)}${String(i).padStart(5, "0")}`, purpose: "p".repeat(600) } }));
  appendFileSync(journal(dir), `${many.join("\n")}\n`);
  await assert.rejects(aside(root, REF), (error) => error.code === "JOURNAL_TOO_MUCH_TO_CARRY" && /What was spent is always carried whole, and the engine has no way yet/.test(error.message) && error.details.money > 32 * MiB);
});

test("a dry run says what would be and changes nothing; the answer says the takes that can be chosen no more, and a folder of git", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  const attempt = (n, type, data = {}) => buildJournalEvent({ type, actor: "runtime", episode: REF, data: { stageId: "plan", leaseId: `l${n}`, attemptNumber: n, ...data } });
  for (const n of [1, 2, 3]) put(dir, attempt(n, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), attempt(n, "stage-started"), attempt(n, "stage-completed", { outputs: ["a.md"], digests: [{ path: "a.md", sha256: "a".repeat(64) }] }));
  fill(dir, REF);
  const was = readFileSync(journal(dir));
  const would = await aside(root, REF, { dryRun: true });
  assert.ok(readFileSync(journal(dir)).equals(was));
  assert.deepEqual(readdirSync(path.join(dir, "journal")), ["events.jsonl"]);
  assert.deepEqual([would.dryRun, would.inGit, would.carried.stages], [true, false, [{ stageId: "plan", status: "completed", take: 3, decision: null, attempts: 1, claimOpen: false, takesLeft: [1, 2] }]]);
  mkdirSync(path.join(root, "lessons/.git"));
  const did = await aside(root, REF);
  assert.deepEqual([did.dryRun, did.inGit, did.carried], [false, true, would.carried]);
  assert.deepEqual(eventsOf(dir)[0].data.stages, { plan: { attempts: 2, tries: 2, highest: 3, takes: 2 } });
});

test("a second time adds to what the first left, and names every journal kept; one that is gone, changed or named by no line is said so", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  const files = [];
  for (let n = 1; n <= 3; n += 1) {
    const attempt = (type, data = {}) => buildJournalEvent({ type, actor: "runtime", episode: REF, data: { stageId: "plan", leaseId: `l${n}`, attemptNumber: n, ...data } });
    put(dir, attempt("stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), attempt("stage-released"));
    fill(dir, REF);
    files.push((await aside(root, REF)).aside);
  }
  const [first] = eventsOf(dir);
  assert.deepEqual(first.data.kept, files);
  assert.deepEqual(first.data.stages, { plan: { attempts: 2, tries: 0, highest: 3, takes: 0 } });
  const there = () => journalsAside(dir, first);
  assert.deepEqual((await there()).map(({ state }) => state), ["kept", "kept", "kept"]);
  rmSync(path.join(dir, files[0].file));
  appendFileSync(path.join(dir, files[1].file), "\n");
  writeFileSync(path.join(dir, "journal/events-20260101T000000000Z.jsonl"), "{}\n");
  assert.deepEqual((await there()).map(({ state }) => state), ["gone", "changed", "kept", "unnamed"]);
});

// ── Two copies merged ───────────────────────────────────────────────────────

const claimOf = (n, type, data = {}) => buildJournalEvent({ type, actor: "runtime", episode: REF, data: { stageId: "plan", leaseId: `l${n}`, attemptNumber: n, ...data } });
const doneOf = (n) => [claimOf(n, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), claimOf(n, "stage-started"), claimOf(n, "stage-completed", { outputs: ["a.md"], digests: [{ path: "a.md", sha256: String(n).repeat(64).slice(0, 64) }] })];
/** As git merges a journal, `merge=union` being what a channel says of one (channel-repo.ts). */
const unionOf = (root, base, ours, theirs) => {
  const files = Object.entries({ ours, base, theirs }).map(([name, text]) => { const file = path.join(root, `${name}.jsonl`); writeFileSync(file, text); return file; });
  return execFileSync("git", ["merge-file", "-p", "--union", ...files], { maxBuffer: 256 * MiB, encoding: "utf-8" });
};

for (const [what, { before, last, ours = () => [], theirs = () => [] }] of Object.entries({
  "where nothing else was done": { before: () => [1, 2, 3].flatMap(doneOf) },
  "the last line set aside being one that was left behind": { before: () => [1, 2].flatMap(doneOf), last: () => [claimOf(3, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), claimOf(3, "stage-released")] },
  "both having gone on with the stage": { before: () => [1, 2].flatMap(doneOf), ours: () => doneOf(3), theirs: () => doneOf(4) },
  "with nothing in force": { before: () => [] },
})) {
  for (const first of ["ours", "theirs"]) test(`two copies merged by git, ${what}, ${first} first: each payment is counted once, and if it is told as merged a person makes one journal of it`, async (t) => {
    const root = library(t), dir = dirOf(root, REF);
    put(dir, ...before());
    if (before().length > 0) await spent(dir);
    fill(dir, REF);
    put(dir, ...(last?.() ?? []));
    const base = readFileSync(journal(dir), "utf-8");
    // On the other copy, where nothing was set aside, somebody goes on, and pays.
    await spent(dir);
    put(dir, ...theirs());
    const other = readFileSync(journal(dir), "utf-8");
    writeFileSync(journal(dir), base);
    const { aside: { file } } = await aside(root, REF);
    await spent(dir);
    put(dir, ...ours());
    const own = readFileSync(journal(dir), "utf-8");
    writeFileSync(journal(dir), first === "ours" ? unionOf(root, base, own, other) : unionOf(root, base, other, own));
    const paid = { ...(await readBudget(dir, { root })).counts };
    assert.equal(paid.open, before().length > 0 ? 3 : 2);
    const why = whyMerged(eventsOf(dir));
    if (why !== null) {
      assert.match(why, /two copies of the channel were merged\..*`vpr journal <unit> aside`.*--dry-run/);
      rmSync(path.join(dir, file)); // whether the kept one is there or not
      const would = await aside(root, REF, { dryRun: true }), did = await aside(root, REF);
      assert.deepEqual([would.merged, would.money.open, would.carried], [true, paid.open, did.carried]);
      assert.deepEqual(eventsOf(dir)[0].data.kept.map((one) => one.file), [file, did.aside.file]);
    }
    assert.equal(whyMerged(eventsOf(dir)), null);
    assert.deepEqual({ ...(await readBudget(dir, { root })).counts }, paid);
    const state = deriveExecutionState(eventsOf(dir), ["plan"], new Date()).get("plan");
    // The older attempts are not back, and the next number is past them all.
    assert.equal(nextAttempt(state), ours().length > 0 ? 5 : before().length > 3 || last ? 3 + Number(before().length > 6 || Boolean(last)) : 1);
  });
}

test("a journal that took the place of one is told as merged by its own lines, whatever is beside it, and one that is its own is not", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  put(dir, ...[1, 2].flatMap(doneOf));
  await spent(dir);
  fill(dir, REF);
  put(dir, claimOf(3, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), claimOf(3, "stage-failed", { error: "x" }));
  const old = eventsOf(dir);
  await aside(root, REF);
  const [first] = eventsOf(dir), late = (event, n) => ({ ...event, id: `evt_0${String(n).padStart(25, "0")}` });
  await spent(dir);
  const now = eventsOf(dir);
  assert.equal(whyMerged(now), null);
  // A clock that is behind, or was put back: its lines are older than the first, and are this journal's.
  assert.equal(whyMerged([...now, ...doneOf(4).map(late)]), null);
  assert.equal(whyMerged([...now, late(buildJournalEvent({ type: "approval-rejected", actor: "human", episode: REF, data: { stageId: "plan", decision: "rejected" } }), 9)]), null);
  // What was paid on another copy before, put at the end as it is.
  assert.equal(whyMerged([...now, late(old.find(({ type }) => type === "spend-reserved"), 7)]), null);
  for (const [what, lines] of Object.entries({
    "a stage's line that was left behind": [...now, old[0]], "one that was carried, twice": [...now, now[1]], "one of its own, twice": [...now, now.at(-1)],
    "lines before the first": [old[0], ...now], "a line amid what was carried": [now[0], now[1], ...doneOf(4), ...now.slice(2)], "two first lines": [...now, { ...first, id: "evt_7ZZZZZZZZZZZZZZZZZZZZZZZZZ" }],
    "a claim that nothing opened": [...now, doneOf(5)[2]],
  })) assert.match(whyMerged(lines) ?? "", /^This journal took the place of one/, what);
  // So many were left behind that none is named: what an older line says tells it.
  const many = now.map((event) => (event === now[0] ? { ...event, data: { ...event.data, left: { ids: "", whole: false } } } : event));
  assert.equal(whyMerged([...many, ...doneOf(4).map(late)]), null);
  assert.notEqual(whyMerged([...many, old[0]]), null);
});

test("a stage that two copies were at work on at once begins again: nothing of it is accepted, what was sent back stays so, and every line is in the journal that is kept", async (t) => {
  const root = library(t), dir = dirOf(root, REF), no = buildJournalEvent({ type: "approval-rejected", actor: "human", episode: REF, data: { stageId: "plan", decision: "rejected", origin: "human", note: "no" } });
  put(dir, ...[1, 2].flatMap(doneOf), no, buildJournalEvent({ type: "approval-granted", actor: "pi", episode: REF, data: { stageId: "plan", decision: "approved", origin: "agent" } }));
  fill(dir, REF);
  await aside(root, REF);
  put(dir, ...doneOf(3).slice(0, 2), ...doneOf(4), doneOf(3)[2]);
  assert.match(whyMerged(eventsOf(dir), new Date()) ?? "", /two copies/);
  const was = readFileSync(journal(dir));
  const { aside: { file }, carried: { stages } } = await aside(root, REF);
  assert.deepEqual(stages, [{ stageId: "plan", status: "pending", take: null, decision: "rejected", again: true, attempts: 0, claimOpen: false, takesLeft: [2, 3, 4] }]);
  assert.equal(whyMerged(eventsOf(dir)), null);
  assert.deepEqual(eventsOf(dir).slice(1), [no]);
  assert.ok(readFileSync(path.join(dir, file)).equals(was));
  assert.equal(nextAttempt(deriveExecutionState(eventsOf(dir), ["plan"], new Date()).get("plan")), 5);
});

test("what was spent reads the same after copies are made one, line by line, whatever a clock said", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  await spent(dir);
  fill(dir, REF);
  const base = readFileSync(journal(dir), "utf-8");
  const copy = async () => {
    writeFileSync(journal(dir), base);
    await aside(root, REF);
    const { reserveId } = await spent(dir);
    await settleSpend(dir, { root, episode: REF, reserveId, cost: usd(7), basis: "provider" });
    // The clock was put back between the two: what closed it is older, by its id.
    const lines = readFileSync(journal(dir), "utf-8").trimEnd().split("\n"), closed = JSON.parse(lines.pop());
    return `${[...lines, JSON.stringify({ ...closed, id: `evt_0${closed.id.slice(5)}` })].join("\n")}\n`;
  };
  const [a, b] = [await copy(), await copy()];
  writeFileSync(journal(dir), unionOf(root, base, a, b));
  const before = await readBudget(dir, { root });
  assert.deepEqual([before.counts.open, before.counts.settled], [1, 2]);
  assert.equal((await aside(root, REF)).merged, true);
  assert.deepEqual(await readBudget(dir, { root }), before);
});

test("two people who set one journal aside at once: it is done once, and the other is told that there is room", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  await spent(dir);
  fill(dir, REF);
  const both = await Promise.allSettled([aside(root, REF), aside(root, REF)]);
  assert.deepEqual(both.map(({ status, reason }) => reason?.code ?? status).sort(), ["JOURNAL_HAS_ROOM", "fulfilled"]);
  assert.equal(eventsOf(dir)[0].data.kept.length, 1);
});

test("a run that has no end yet goes whole into the new journal, and ends there; one that is over does not", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  const line = (run, type, data) => ({ ...buildJournalEvent({ type, actor: "pi", episode: REF, data: { tool: "pva_edit_audio", origin: "agent", correlationId: run, params: {}, ...data } }), correlationId: run });
  const open = [line("run_open", "tool-run-started", {}), line("run_open", "file-changed", { change: "written", path: "a.md", kind: "file", previous: null })];
  const over = [line("run_over", "tool-run-started", {}), line("run_over", "file-changed", { change: "written", path: "b.md", kind: "file", previous: null }), line("run_over", "tool-run", { outcome: "completed" })];
  put(dir, open[0], ...over, open[1]);
  fill(dir, REF);
  assert.equal((await aside(root, REF)).carried.runs, 1);
  assert.deepEqual(eventsOf(dir).slice(1), open);
  put(dir, line("run_open", "tool-run", { outcome: "completed" }));
  fill(dir, REF);
  assert.equal((await aside(root, REF)).carried.runs, 0);
  assert.deepEqual(eventsOf(dir).slice(1), []);
});

test("a unit that is deleted as its journal is set aside is said to be gone", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  fill(dir, REF);
  const people = peopleOf(root, REF.channel, { key: KEY });
  await assert.rejects(setJournalAside(root, dir, REF, { people, now: () => { rmSync(dir, { recursive: true, force: true }); return new Date(); } }), { code: "UNIT_NOT_FOUND" });
});

test("the copies of older takes that may be freed are as few after as before: the kept journal still names them, until a person takes it away", async (t) => {
  const ref = UNITS["a shot"], root = library(t), dir = dirOf(root, ref), sha = (n) => createHash("sha256").update(`take ${n}`).digest("hex");
  const common = { actor: "runtime", episode: ref };
  for (let n = 1; n <= 3; n += 1) {
    const lease = { stageId: "plan", leaseId: `l${n}`, attemptNumber: n };
    put(dir, buildJournalEvent({ type: "stage-leased", ...common, data: { ...lease, ttlMs: 1_000, expiresAt: new Date(Date.now() + 1_000).toISOString(), holder: "t" } }), buildJournalEvent({ type: "stage-started", ...common, data: lease }),
      buildJournalEvent({ type: "stage-completed", ...common, data: { ...lease, outputs: ["a.md"], digests: [{ path: "a.md", sha256: sha(n) }] } }));
  }
  const why = async () => {
    const held = await keptPointers(root, ["tide"], { parseYaml });
    return [1, 2, 3].map((n) => held(sha(n).slice(0, 16), path.join(dir, `attempts/plan/${n}/a.md`)));
  };
  fill(dir, ref);
  assert.deepEqual(await why(), ["take", "take", "take"]);
  const { aside: kept, carried } = await aside(root, ref);
  assert.deepEqual(carried.stages[0].takesLeft, [1, 2]);
  assert.deepEqual(await why(), ["take", "take", "take"]);
  rmSync(path.join(dir, kept.file));
  assert.deepEqual(await why(), [null, null, "take"]);
});
