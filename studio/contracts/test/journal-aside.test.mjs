// A full journal set aside by a person: what was spent, who is at work, which
// take stands and what was decided are the same after it as before (ADR-0142).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
  assert.deepEqual([would.dryRun, would.inGit, would.carried.stages], [true, false, [{ stageId: "plan", attempts: 1, claimOpen: false, takesLeft: [1, 2] }]]);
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

test("a journal merged with another copy of the one set aside is told as that, by any order of its lines, and what was spent reads no lower", async (t) => {
  const root = library(t), dir = dirOf(root, REF);
  const attempt = (n, type, data = {}) => buildJournalEvent({ type, actor: "runtime", episode: REF, data: { stageId: "plan", leaseId: `l${n}`, attemptNumber: n, ...data } });
  for (const n of [1, 2]) put(dir, attempt(n, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), attempt(n, "stage-completed", { outputs: [] }));
  await spent(dir);
  fill(dir, REF);
  put(dir, attempt(3, "stage-leased", { ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }), attempt(3, "stage-failed", { error: "x" }), buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human" } }));
  const old = readFileSync(journal(dir), "utf-8").trimEnd().split("\n");
  // On the other copy, where nothing was set aside yet, somebody goes on.
  await spent(dir);
  const theirs = readFileSync(journal(dir), "utf-8").trimEnd().split("\n").slice(old.length);
  writeFileSync(journal(dir), `${old.join("\n")}\n`);
  const { aside: { file } } = await aside(root, REF);
  await spent(dir);
  const now = readFileSync(journal(dir), "utf-8").trimEnd().split("\n"), kept = path.join(dir, file);
  const read = async (lines) => {
    writeFileSync(journal(dir), `${lines.join("\n")}\n`);
    return { why: await whyMerged(dir, eventsOf(dir)), open: (await readBudget(dir, { root })).counts.open };
  };
  assert.deepEqual(await read(now), { why: null, open: 2 });
  // Only what the other copy added, at the end: each line is in force, and is counted.
  assert.deepEqual(await read([...now, ...theirs]), { why: null, open: 3 });
  const tail = old.slice(-3);
  for (const [what, lines] of Object.entries({
    "the last lines set aside, and theirs, after ours": [...now, ...tail, ...theirs],
    "before ours": [...tail, ...theirs, ...now], "amid what was carried": [...now.slice(0, 2), ...tail, ...theirs, ...now.slice(2)],
    "the whole journal after the new one": [...now, ...old, ...theirs], "the whole journal before it": [...old, ...theirs, ...now],
    "two that were both set aside": [...now, now[0].replace(/"id":"evt_./, '"id":"evt_7')],
  })) {
    const { why, open } = await read(lines);
    assert.match(why ?? "", /^This journal took the place of one that was set aside, and has lines beside it that are not its own: two copies of the channel were merged\..*A person mends the journal: the one that was set aside is journal\/events-/, what);
    assert.ok(open >= 2 + (lines.includes(theirs[0]) ? 1 : 0), what);
    assert.equal(why.includes(root), false);
    await assert.rejects(aside(root, REF, { dryRun: true }));
  }
  // With the kept one not there, older lines may be its own: it is not taken that they are not.
  const late = [...now, tail[2]];
  assert.match((await read(late)).why, /Some are of the journal that was set aside/);
  rmSync(kept);
  assert.match((await read([...now, old.at(-5)])).why, /the journal that would tell which cannot be read/);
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
