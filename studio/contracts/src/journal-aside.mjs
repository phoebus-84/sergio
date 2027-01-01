// ---------------------------------------------------------------------------
// A full journal set aside by a person, and the one that takes its place
// ---------------------------------------------------------------------------
// A journal takes no more lines once it is full (journal.mjs, ADR-0139). A
// person then gives it another name beside it, and the unit goes on with a new
// one (ADR-0142). What is still in force goes with it: whole lines, copied as
// they are and in their order, so that whoever signed one is still shown by it.
// What they are is `keepInForce`'s to say, and that they say the same is asked of the
// very functions that answer by them, before anything is written.
//
// The first line of the new one is `journal-set-aside`, which nothing else
// writes: what was set aside and where it is kept, every one before it too,
// which lines follow as carried, and, of each stage, what is in the old ones
// alone. An attempt is numbered past those as well.
//
// It is done while the unit's ledger is held, and only on a journal so long that
// whoever adds a line to it holds that too: no line lands between what is read
// and the change. A journal is at its place at every moment: the old one is given
// its second name first, and the new one then takes the first.
//
// The old one is read a line at a time, whatever its length.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { constants, copyFileSync, linkSync, renameSync, statSync } from "node:fs";
import { lstat, open, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { deriveExecutionState } from "./execution-state.mjs";
import { governingReview } from "./gate-review.mjs";
import { CARRIED_FROM, JOURNAL_RELATIVE_PATH, LEDGER_BUSY, SET_ASIDE, buildJournalEvent, isAsideName, journalRoom } from "./journal.mjs";
import { LedgerBusy, stillHeld, underLedgerLock } from "./ledger-lock.mjs";
import { renewLock } from "./lock-file.mjs";
import { peopleOf } from "./people.mjs";
import { unitsWithTurns } from "./turn-files.mjs";
import { LOCKS_DIR } from "./engine-records.mjs";
import { readSteps } from "./step-record.mjs";
import { deriveTakes } from "./takes.mjs";
import { isTemporaryOf, temporaryFor } from "./write-temporary.mjs";

/** The longest journal that is read to be set aside. */
const MOST_READ = 1024 ** 3;
/** The most that is carried: half of what a journal is read to. More would be full again at once. */
export const MOST_CARRIED = CARRIED_FROM.most / 2;
/** The longest line that is read: twice what the engine writes. */
const MOST_ONE = 2 * 1024 ** 2;
const PIECE = 1024 ** 2;
const RENEW_MS = 5_000;
const REVIEWS = new Set(["approval-granted", "approval-requested", "approval-rejected"]);
const ENDS = new Map([["stage-completed", "success"], ["stage-failed", "failure"], ["stage-released", "released"], ["attempt-recorded", null]]);

/** Why it is not done: `code`, and `message`, which says what a person does about it. */
export class NotSetAside extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "NotSetAside";
    this.code = code;
    this.details = details;
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Each line of the first `size` bytes of an open journal: `{ text, from, to }`, its newline in neither; what is empty is passed over. `tick` is done between two pieces. */
async function* linesOf(handle, size, tick) {
  const piece = Buffer.allocUnsafe(PIECE);
  let begun = [], held = 0, start = 0, number = 0;
  for (let at = 0; at < size;) {
    const { bytesRead } = await handle.read(piece, 0, Math.min(PIECE, size - at), at);
    if (bytesRead === 0) break;
    let from = 0;
    for (let end = piece.indexOf(0x0a); end >= 0 && end < bytesRead; end = piece.indexOf(0x0a, from)) {
      const rest = piece.subarray(from, end);
      const text = (begun.length === 0 ? rest : Buffer.concat([...begun, rest])).toString("utf-8");
      number += 1;
      if (text.trim() !== "") yield { text, number, from: start, to: at + end };
      begun = [];
      held = 0;
      from = end + 1;
      start = at + from;
    }
    if (from < bytesRead) {
      begun.push(Buffer.from(piece.subarray(from, bytesRead)));
      held += bytesRead - from;
      if (held > MOST_ONE) throw unread(number + 1, `is over the ${MOST_ONE} bytes that one may be`);
    }
    at += bytesRead;
    await tick();
  }
  const text = Buffer.concat(begun).toString("utf-8");
  if (text.trim() !== "") yield { text, number: number + 1, from: start, to: size };
}

const unread = (number, why) => new NotSetAside("JOURNAL_LINE_UNREADABLE", `Line ${number} of the journal ${why}, so what it says would be lost: a person mends that line in the file, or takes it out, first. Nothing was changed`, { line: number });

const parsed = ({ text, number }) => {
  let event = null;
  try {
    event = JSON.parse(text);
  } catch { /* said below */ }
  if (event === null || typeof event !== "object" || Array.isArray(event)) throw unread(number, "is no event that can be read");
  return event;
};

// ── What is carried ─────────────────────────────────────────────────────────

const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const msOf = (at) => { const ms = typeof at === "string" ? Date.parse(at) : NaN; return Number.isNaN(ms) ? Infinity : ms; };
/** What an event says, with none of the files it names: what the whole journal is held by. */
const shortOf = ({ type, at, actor, data }) => ({
  type, at, actor,
  data: type === "stage-leased" ? data : {
    stageId: data.stageId, leaseId: data.leaseId, attemptNumber: data.attemptNumber, origin: data.origin, decision: data.decision, episode: data.episode, at: data.at, outcome: data.outcome,
    ...(data.selected === false ? { selected: false } : {}), ...(Array.isArray(data.digests) ? { digests: [] } : {}), ...(data.outputs !== undefined ? { outputs: [] } : {}),
    ...(data.binding ? { binding: { attemptNumber: data.binding.attemptNumber, leaseId: data.binding.leaseId, outputs: [] } } : {}),
  },
});

/**
 * What a journal holds, read once: of each stage its attempts, its reviews and
 * its choices, where each line is, and where every line of money is.
 */
class Held {
  stages = new Map();
  /** Of each line that may be carried, by its place among them: where it is, its id and, where something is told by it, what it says. */
  lines = [];
  first = null;
  spends = [];
  spendBytes = 0;
  marked = [];
  edits = [];
  pairings = [];
  freed = [];
  /** The last change of the unit's pipeline.yaml. */
  pipeline = null;
  /** Runs that began and have no end, by their step. */
  running = new Set();
  count = 0;

  /**
   * `judges`: whoever sets it aside, who holds a key, and a reader that holds
   * none, as the agent's tools are (people.mjs): what is in force to either goes.
   */
  constructor(judges, unit) {
    this.unit = unit;
    this.standing = new WeakMap();
    this.asked = judges;
    /** The same, of the short of a decision: each was asked of the whole one. */
    this.judges = judges.map((people, i) => ({ shared: people.shared, standingOf: (data) => this.standing.get(data)?.[i].is ?? people.standingOf(data), mayHold: (data) => this.standing.get(data)?.[i].mayHold ?? false }));
  }

  stage(id) {
    if (!this.stages.has(id)) this.stages.set(id, { attempts: new Map(), stands: new Set(), isRun: false, reviews: [], choices: [], grants: [] });
    return this.stages.get(id);
  }

  add(line, event) {
    const place = this.lines.length;
    const { type, data } = event;
    const said = () => {
      const short = shortOf(event);
      if (short.data.origin === "human" || event.actor === "human") this.standing.set(short.data, this.asked.map((people) => ({ is: people.standingOf(data), mayHold: people.mayHold?.(data) ?? false })));
      return short;
    };
    const keep = (more = {}) => { this.lines.push({ from: line.from, to: line.to, id: event.id, ...more }); return place; };
    this.count += 1;
    if (!data || typeof data !== "object") return;
    if (type === SET_ASIDE) {
      if (this.first || this.count > 1) throw new NotSetAside("JOURNAL_MERGED", `${MERGED} A person mends it first. Nothing was changed`);
      this.first = data;
      return;
    }
    if (type.startsWith("spend-")) {
      this.spends.push(keep());
      this.spendBytes += line.to - line.from + 1;
      return;
    }
    const run = event.correlationId ?? data.correlationId;
    if (type === "tool-run-started" && typeof run === "string") this.running.add(run);
    if (type === "tool-run") this.running.delete(run);
    if (type === "space-freed" && typeof data.run === "string") this.freed.push({ place: keep(), run: data.run });
    if (type === "staleness-marked") this.marked.push({ place: keep(), affected: (data.affected ?? []).map((one) => one?.stageId) });
    if (type === "file-changed" && data.change === "kept" && event.correlationId === undefined && data.previous) this.edits.push({ place: keep(), path: data.path });
    // Who chose the unit's models is told by who wrote this file last.
    if (type === "file-changed" && (data.to ?? data.path) === "pipeline.yaml") this.pipeline = keep();
    if (typeof data.stageId !== "string") return;
    const stage = this.stage(data.stageId);
    if (type === "stage-leased") {
      stage.isRun = true;
      stage.attempts.set(data.leaseId, { leaseId: data.leaseId, number: whole(data.attemptNumber) || stage.attempts.size + 1, lines: [keep({ event: said() })], outcome: undefined, isTake: false });
    } else if (type === "stage-started" || ENDS.has(type)) {
      stage.isRun = true;
      const attempt = stage.attempts.get(data.leaseId);
      if (!attempt) throw new NotSetAside("JOURNAL_MERGED", `A line of the stage ${data.stageId} is of a claim the journal does not have, so what it says cannot be carried. A person mends it first. Nothing was changed`);
      attempt.lines.push(keep({ event: said() }));
      if (!ENDS.has(type)) return;
      attempt.outcome = ENDS.get(type) ?? data.outcome;
      attempt.ended = place;
      attempt.choseItself ||= type === "stage-completed" && data.selected !== false;
      attempt.isTake ||= type === "stage-completed" && Array.isArray(data.digests);
    } else if (type === "take-selected") stage.choices.push({ place: keep({ event: said() }), number: whole(data.binding?.attemptNumber), leaseId: data.binding?.leaseId });
    else if (type === "stage-retry-granted") stage.grants.push(keep());
    else if (type === "pairing-made") this.pairings.push({ place: keep(), stage });
    else if (REVIEWS.has(type) || (data.decision === "rejected" && typeof data.signature === "string")) {
      const event2 = said();
      const isHuman = (data.origin ?? (event.actor === "human" ? "human" : "agent")) === "human";
      const isRejected = type === "approval-rejected" || data.decision === "rejected";
      const isApproved = type === "approval-granted" && data.decision === "approved";
      const provenTo = this.judges.map((judge) => isHuman && judge.standingOf(event2.data).permits === true && data.episode === this.unit);
      stage.reviews.push({ place: keep({ event: event2 }), at: msOf(data.at), type, isHuman, isRejected, isApproved, provenTo, isSigned: typeof data.signature === "string" });
    }
  }
}

/** Of some, the last by their line, and the last by when they were signed. */
const lastOf = (some) => some.length === 0 ? [] : [some.at(-1), some.reduce((found, one) => (one.at >= found.at ? one : found))];

/** Add to `kept`, by its places, what of `held` is in force to one judge. */
function keepInForce(held, kept, which, now) {
  const people = held.judges[which], episode = held.unit;
  const ids = [...held.stages.keys()];
  const short = held.lines.filter((line) => line.event).map((line) => line.event);
  let state;
  try {
    state = deriveExecutionState(short, ids.filter((id) => held.stages.get(id).isRun), now, { people, episode });
  } catch (error) {
    throw new NotSetAside("JOURNAL_MERGED", `The journal does not replay, so what is in force cannot be told (${error.message}). A person mends it first. Nothing was changed`);
  }
  const takes = deriveTakes(short, ids, { people, episode });
  for (const [id, stage] of held.stages) {
    const attempts = [...stage.attempts.values()], { stands, reviews } = stage;
    const taken = takes.get(id);
    // The last success and all since, which the retry limit counts; a claim given back is none of them, but for the last of all.
    const success = attempts.findLastIndex(({ outcome }) => outcome === "success");
    attempts.forEach((attempt, i) => { if (i === attempts.length - 1 || i === success || (i > success && attempt.outcome !== "released")) stands.add(attempt); });
    if (stage.attempts.has(taken.selected?.leaseId)) stands.add(stage.attempts.get(taken.selected.leaseId));
    // Where which choice counts cannot be told, all of them go, and every take.
    if (taken.undecided) for (const attempt of attempts) if (attempt.isTake) stands.add(attempt);
    // In a shared channel another's key may show what this one does not: every choice goes, with its take and the last that chose itself, and everything a person decided.
    if (people.shared) {
      for (const { leaseId } of stage.choices) if (stage.attempts.has(leaseId)) stands.add(stage.attempts.get(leaseId));
      const chose = attempts.findLast((attempt) => attempt.choseItself);
      if (chose) stands.add(chose);
      for (const one of reviews) if (one.isHuman) kept.add(one.place);
    }
    const choice = taken.undecided || people.shared ? 0 : stage.choices.findLastIndex(({ leaseId }) => leaseId === taken.selected?.leaseId);
    for (const { place } of choice < 0 ? [] : stage.choices.slice(choice)) kept.add(place);

    const approvals = reviews.filter((one) => one.isApproved), rejections = reviews.filter((one) => one.isRejected), proven = reviews.filter((one) => one.provenTo[which]);
    const isAnswered = (rejection) => approvals.some((one) => one.place > rejection.place && (rejection.isHuman ? one.provenTo[which] && one.at > rejection.at : !one.isHuman || one.provenTo[which]));
    const governs = governingReview(short, id, { people, episode });
    for (const one of [
      ...lastOf(approvals), ...lastOf(approvals.filter((one) => one.provenTo[which])), ...lastOf(rejections), ...rejections.filter((one) => !isAnswered(one)),
      ...lastOf(reviews.filter(({ type }) => type === "approval-requested")), ...lastOf(reviews.filter((one) => one.isHuman && one.isSigned)), ...lastOf(proven),
      ...reviews.filter(({ place }) => [governs.event, governs.passed?.event].includes(held.lines[place].event)),
    ]) kept.add(one.place);

    const ended = success < 0 ? -1 : attempts[success].ended;
    for (const place of stage.grants) if (place > ended) kept.add(place);
    const open = attempts.find(({ outcome }) => outcome === undefined);
    // What came over a stage since it was last done and approved, and over a claim since it was taken: the first and the last say it.
    const approved = (approvals.filter((one) => !one.isHuman || one.provenTo[which]).at(-1) ?? { place: -1 }).place;
    for (const since of [Math.max(ended, approvals.at(-1)?.place ?? -1), Math.max(ended, approved), ended, ...(open ? [open.lines[0]] : [])]) {
      const marks = held.marked.filter(({ place, affected }) => place > since && affected.includes(id));
      for (const one of [marks[0], marks.at(-1)]) if (one) kept.add(one.place);
    }
    for (const { place, stage: of } of held.pairings) if (of === stage && place > (approvals.at(-1)?.place ?? Infinity)) kept.add(place);
    stage.cleared = Math.max(ended, stage.choices.at(-1)?.place ?? -1);
  }
  return { state, takes, short };
}

/** What of each stage is in the journals set aside alone, once `kept` is carried. */
function leftOf(held) {
  const stages = new Map(Object.entries(held.first?.stages ?? {}));
  for (const [id, { isRun, attempts, stands }] of held.stages) {
    if (!isRun) continue;
    const before = held.first?.stages?.[id] ?? {}, all = [...attempts.values()], gone = all.filter((one) => !stands.has(one));
    stages.set(id, {
      attempts: whole(before.attempts) + gone.length,
      tries: whole(before.tries) + gone.filter(({ outcome }) => outcome !== "released").length,
      highest: all.reduce((highest, { number }) => Math.max(highest, number), whole(before.highest)),
      takes: whole(before.takes) + gone.filter(({ isTake }) => isTake).length,
    });
  }
  return stages;
}

/** That what is carried says of every stage what the whole journal does, to one judge: who is at it, which take it stands on and which review governs. */
function holdsTheSame(held, kept, which, { state, takes, short }, now) {
  const people = held.judges[which], episode = held.unit;
  const carried = held.lines.filter((line, place) => line.event && kept.has(place)).map((line) => line.event);
  const again = deriveExecutionState(carried, [...state.keys()], now, { people, episode });
  const chosen = deriveTakes(carried, [...held.stages.keys()], { people, episode });
  const openOf = (instance) => instance.attempts.find(({ outcome }) => outcome === undefined)?.leaseId;
  const take = ({ selected, undecided }) => JSON.stringify([selected && [selected.attemptNumber, selected.leaseId, selected.origin, selected.locked, selected.verified, selected.unsure], undecided && [...undecided].sort()]);
  for (const id of held.stages.keys()) {
    const [was, is] = [state.get(id), again.get(id)];
    const same = (!was || (was.status === is.status && openOf(was) === openOf(is) && was.attempts.at(-1)?.leaseId === is.attempts.at(-1)?.leaseId))
      && take(takes.get(id)) === take(chosen.get(id))
      && governingReview(short, id, { people, episode }).event === governingReview(carried, id, { people, episode }).event;
    if (!same) throw new NotSetAside("JOURNAL_MERGED", `What is carried would not say the same of the stage ${id} as the journal does. Nothing was changed`, { stageId: id });
  }
}

// ── The change ──────────────────────────────────────────────────────────────

const stamp = (now) => now.toISOString().replace(/[-:.]/g, "");
const folderOf = async (unitDir) => {
  try {
    return await realpath(path.join(unitDir, path.dirname(JOURNAL_RELATIVE_PATH)));
  } catch (error) {
    throw error.code === "ENOENT" ? new NotSetAside("JOURNAL_HAS_ROOM", "The unit has no journal yet. Nothing was changed") : error;
  }
};
const hashOf = (ids) => createHash("sha256").update(ids.map((id) => `${id}\n`).join("")).digest("hex");

/** Whether `folder` is in a git work tree, by its own `.git` or one above it: looked for, and git never asked. */
async function isInGit(folder) {
  for (let at = await realpath(folder); ; at = path.dirname(at)) {
    if (await lstat(path.join(at, ".git")).then(() => true, () => false)) return true;
    if (path.dirname(at) === at) return false;
  }
}

/** What a journal set aside by a process that was ended before the new one had its name has left: a second name of the journal, and a new one half made. */
async function clearUnfinished(folder) {
  const now = statSync(path.join(folder, "events.jsonl"));
  for (const name of await readdir(folder)) {
    const at = path.join(folder, name);
    if (isTemporaryOf(name, "events.jsonl", false)) await rm(at, { force: true });
    else if (isAsideName(name)) {
      const kept = await lstat(at);
      if (kept.isFile() && kept.dev === now.dev && kept.ino === now.ino) await rm(at, { force: true });
    }
  }
}

/**
 * Set aside the journal of the unit at `dir`, which `ref` names; with `dryRun`,
 * say what would be and change nothing. Answers what was carried and where the
 * old one is kept; throws NotSetAside. `people` says whose each decision is
 * (people.mjs). Who may ask it is the caller's to hold: it is a person's.
 */
export async function setJournalAside(root, dir, ref, { people, dryRun = false, now = () => new Date() }) {
  const folder = await folderOf(dir);
  const file = path.join(folder, path.basename(JOURNAL_RELATIVE_PATH));
  const there = await lstat(file).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (there === null) throw new NotSetAside("JOURNAL_HAS_ROOM", "The unit has no journal yet. Nothing was changed");
  if (!there.isFile()) throw new NotSetAside("JOURNAL_NOT_A_FILE", "What is at the journal's place is a link, or no file: a person puts the journal itself there first. Nothing was changed");
  if (there.size <= CARRIED_FROM.least) throw new NotSetAside("JOURNAL_HAS_ROOM", `The journal is ${there.size} bytes: it has room, and is set aside once it is over ${CARRIED_FROM.least}. Nothing was changed`, { bytes: there.size });
  if (there.size > MOST_READ) throw new NotSetAside("JOURNAL_TOO_LONG", `The journal is ${there.size} bytes, over the ${MOST_READ} that are read to set one aside. Nothing was changed`, { bytes: there.size });
  const turn = (await unitsWithTurns(root)).find((unit) => isBeside(unit, ref));
  if (turn) throw new NotSetAside("TURN_UNDER_WAY", `The agent is at work in ${turn.channel}/${turn.series}/${turn.episode}, and what it changed is told by this journal: wait until its turn ends, or stop it. A turn that a gateway left is ended when one starts. Nothing was changed`, { unit: `${turn.channel}/${turn.series}/${turn.episode}` });
  const work = (lock) => make({ root, dir, folder, file, ref, people, dryRun, now, lock });
  if (dryRun) return work(null);
  try {
    return await underLedgerLock(dir, Date.now, work);
  } catch (error) {
    throw error instanceof LedgerBusy ? new NotSetAside("FILE_BUSY", `The journal was not set aside: ${LEDGER_BUSY}. Nothing was changed`) : error;
  }
}

/** Whether a turn on `unit` goes by the journal of `ref` too: of the same unit, or, in a film, of a level above or below it. */
const isBeside = (unit, ref) => unit.channel === ref.channel
  && (unit.series === ref.series || unit.series === "_" || ref.series === "_") && (unit.episode === ref.episode || unit.episode === "_" || ref.episode === "_");

async function make({ root, dir, folder, file, ref, people, dryRun, now, lock }) {
  let renewed = Date.now();
  const tick = async () => {
    if (!lock || Date.now() - renewed < RENEW_MS) return;
    if (!(await renewLock(lock))) throw new LedgerBusy("the ledger's lock lapsed");
    renewed = Date.now();
  };
  if (!dryRun) await clearUnfinished(folder);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let made = null;
  try {
    const was = await handle.stat();
    const unit = `${ref.channel}/${ref.series}/${ref.episode}`;
    const held = new Held([people, peopleOf(root, ref.channel, { warn: () => {} })], unit);
    for await (const line of linesOf(handle, was.size, tick)) held.add(line, parsed(line));
    const at = now();
    const kept = new Set(held.spends);
    const toldBy = held.judges.map((_, which) => keepInForce(held, kept, which, at));
    for (const { stands } of held.stages.values()) for (const { lines } of stands) for (const place of lines) kept.add(place);
    toldBy.forEach((told, which) => holdsTheSame(held, kept, which, told, at));
    await keepEdits(handle, held, kept);
    if (held.pipeline !== null) kept.add(held.pipeline);
    // A freeing that is not known to be said yet is told to be by its line (unit-space.mjs).
    for (const { place, run } of held.freed) if (await lstat(path.join(root, LOCKS_DIR, "space", `${run}.json`)).then(() => true, () => false)) kept.add(place);
    const found = [...kept].map((place) => held.lines[place]);
    const runs = [...held.running, ...(await readSteps(dir)).steps.map(({ step }) => step)];
    if (runs.length > 0) {
      // Whole runs, which end in the new journal, one that nobody is at any more as well; and the steps a process was stopped in, which are finished by their lines.
      const places = new Set(found.map(({ from }) => from));
      for await (const line of linesOf(handle, was.size, tick)) {
        if (!runs.some((run) => line.text.includes(run))) continue;
        const event = parsed(line);
        if (runs.includes(event.correlationId ?? event.data?.correlationId) && !places.has(line.from)) found.push({ from: line.from, to: line.to, id: event.id });
      }
    }
    // A line that is there twice, of copies merged before, goes once.
    const once = new Set();
    const ranges = found.sort((a, b) => a.from - b.from).filter(({ id }) => id === undefined || (!once.has(id) && once.add(id)));
    const bytes = ranges.reduce((sum, { from, to }) => sum + to - from + 1, 0);
    if (bytes > MOST_CARRIED) {
      const money = held.spendBytes;
      throw new NotSetAside("JOURNAL_TOO_MUCH_TO_CARRY", `${bytes} bytes of the journal are still in force, over the ${MOST_CARRIED} that a new one begins with: ${money} of what was spent, and ${bytes - money} of stages and runs. ${
        money > MOST_CARRIED ? "What was spent is always carried whole, and the engine has no way yet to set such a journal aside" : "Close the claims that are open, and answer what was rejected, first"}. Nothing was changed`, { bytes, money });
    }
    const name = await freeName(folder, at);
    const keptFile = { file: path.posix.join("journal", name), bytes: was.size, lines: held.count };
    const earlier = (Array.isArray(held.first?.kept) ? held.first.kept : []).filter((one) => typeof one?.file === "string");
    const ids = ranges.map(({ id }) => String(id));
    const line = `${JSON.stringify(buildJournalEvent({ type: SET_ASIDE, actor: "human", episode: ref, at: at.toISOString(), data: {
      origin: "human", kept: [...earlier, keptFile], carried: { lines: ranges.length, ids: hashOf(ids) }, stages: Object.fromEntries(leftOf(held)),
    } }))}\n`;
    const answer = {
      unit, dryRun, aside: keptFile,
      carried: {
        lines: ranges.length, bytes, spentBytes: held.spendBytes, runs: held.running.size,
        stages: [...held.stages].filter(([, { isRun }]) => isRun).map(([stageId, stage]) => ({
          stageId, attempts: stage.stands.size, claimOpen: [...stage.attempts.values()].some(({ outcome }) => outcome === undefined),
          takesLeft: [...stage.attempts.values()].filter((one) => one.isTake && !stage.stands.has(one)).map(({ number }) => number),
        })),
      },
      inGit: await isInGit(folder),
    };
    if (dryRun) return answer;

    made = temporaryFor(file);
    await writeNew(made, line, handle, ranges, tick, was.mode);
    // The last look, and the change, with nothing between: what can add a line without the ledger is seen here.
    const last = statSync(file);
    if (last.ino !== was.ino || last.dev !== was.dev || last.size !== was.size) throw new NotSetAside("FILE_BUSY", "A line was added to the journal meanwhile, and it was not set aside. The same can be asked again. Nothing was changed");
    stillHeld(lock);
    secondName(file, path.join(folder, name));
    renameSync(made, file);
    made = null;
    // What is added next has a later id than this line, by whoever adds it.
    await new Promise((resolve) => setTimeout(resolve, 2));
    return { ...answer, journal: await journalRoom(dir, { always: true }) };
  } finally {
    await handle.close();
    if (made !== null) await rm(made, { force: true });
  }
}

/** Give the old journal its second name: a link, or where the disk has none a copy. */
function secondName(file, to) {
  try {
    linkSync(file, to);
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"].includes(error.code)) throw error;
    copyFileSync(file, to, constants.COPYFILE_EXCL);
  }
}

async function freeName(folder, at) {
  const names = new Set(await readdir(folder));
  for (let n = 1; ; n += 1) {
    const name = `events-${stamp(at)}${n === 1 ? "" : `-${n}`}.jsonl`;
    if (!names.has(name)) return name;
  }
}

/** Carry what somebody had changed of the files of the take a stage stands on, and was kept for them since. */
async function keepEdits(handle, held, kept) {
  if (held.edits.length === 0) return;
  for (const stage of held.stages.values()) {
    const later = held.edits.filter(({ place }) => place > stage.cleared);
    if (later.length === 0) continue;
    const paths = new Set();
    for (const attempt of stage.stands) {
      if (!attempt.isTake) continue;
      const { from, to } = held.lines[attempt.ended];
      const text = Buffer.alloc(to - from);
      await handle.read(text, 0, text.length, from);
      for (const one of JSON.parse(text.toString("utf-8")).data.digests) paths.add(one?.path);
    }
    for (const { place, path: of } of later) if (paths.has(of)) kept.add(place);
  }
}

async function writeNew(to, line, from, ranges, tick, mode) {
  const handle = await open(to, "wx", mode & 0o777);
  try {
    let waiting = [Buffer.from(line)], weight = 0;
    const flush = async () => { await handle.appendFile(Buffer.concat(waiting)); waiting = []; weight = 0; await tick(); };
    for (const { from: start, to: end } of ranges) {
      const bytes = Buffer.allocUnsafe(end - start + 1);
      const { bytesRead } = await from.read(bytes, 0, end - start, start);
      if (bytesRead !== end - start) throw new Error("the journal was cut short as it was read");
      bytes[end - start] = 0x0a;
      waiting.push(bytes);
      weight += bytes.length;
      if (weight >= PIECE || waiting.length >= 512) await flush();
    }
    await flush();
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// ── A journal that took the place of one ────────────────────────────────────

export const MERGED = "This journal took the place of one that was set aside, and has lines beside it that are not its own: two copies of the channel were merged.";

/**
 * What is wrong with a journal that took the place of one set aside, by its
 * events alone; null when nothing is, or none was. Its first line is the one
 * that says so, and there is one; the lines carried follow it, as they were; and
 * no line is there twice. `late` is then the ids, if any, of lines older than the
 * change that stand after it: a copy merged by hand or by git has them.
 */
export function mergedIn(events) {
  const firsts = events.filter(({ type }) => type === SET_ASIDE);
  if (firsts.length === 0) return null;
  const [first] = firsts;
  const { carried } = first.data ?? {};
  const ids = events.map(({ id }) => String(id));
  const named = ids.filter((id) => id.startsWith("evt_"));
  const lines = whole(carried?.lines);
  if (firsts.length > 1 || events[0] !== first || hashOf(ids.slice(1, 1 + lines)) !== carried?.ids || new Set(named).size !== named.length) return { merged: true, late: [] };
  const late = ids.slice(1 + lines).filter((id) => id.startsWith("evt_") && id < first.id);
  return late.length > 0 ? { merged: false, late } : null;
}

const asked = new Map();
/** The same of the unit at `dir`, and, where it has older lines than the change, whether they are of a journal kept beside it: null, or why in a sentence. */
export async function whyMerged(dir, events) {
  const found = mergedIn(events);
  if (found === null) return null;
  const why = (more) => `${MERGED} ${more} What was spent is counted whole. A person mends the journal: the one that was set aside is ${keptIn(events)}`;
  if (found.merged) return why("Which lines are in force cannot be told.");
  const { file } = events[0].data.kept?.at(-1) ?? {};
  const key = `${events[0].id} ${hashOf(found.late)}`;
  if (!asked.has(key)) asked.set(key, await hasOneOf(path.join(dir, "journal", path.basename(String(file))), new Set(found.late)).catch(() => null));
  const answer = asked.get(key);
  if (answer === null) asked.delete(key); // it may be back
  return answer === false ? null : why(answer === null ? "Some are older than the change, and the journal that would tell which cannot be read." : "Some are of the journal that was set aside.");
}
const keptIn = (events) => events.flatMap(({ type, data }) => (type === SET_ASIDE ? data?.kept ?? [] : [])).map(({ file }) => file).filter((one, i, all) => all.indexOf(one) === i).join(", ") || "not named";

async function hasOneOf(file, ids) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("no file");
    for await (const { text } of linesOf(handle, stat.size, async () => {})) {
      const id = /"id":"(evt_[0-9A-Z]{26})"/.exec(text)?.[1];
      if (id && ids.has(id)) return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/**
 * The journals of a unit that were set aside, oldest first, by what the first
 * line of its journal says and by what is in its folder: `state` is `kept` when
 * both say the same, `changed` when what is there has another length, `gone` when
 * nothing is, and `unnamed` for one that is there and the line does not name.
 */
export async function journalsAside(unitDir, first) {
  const folder = path.join(unitDir, path.dirname(JOURNAL_RELATIVE_PATH));
  const named = first?.type === SET_ASIDE && Array.isArray(first.data?.kept) ? first.data.kept : [];
  const names = (await readdir(folder).catch(() => [])).filter((name) => isAsideName(name));
  const found = [];
  for (const { file, bytes } of named) {
    const name = path.posix.basename(String(file));
    if (!isAsideName(name) || found.some((one) => one.file === `journal/${name}`)) continue;
    const stat = await lstat(path.join(folder, name)).catch(() => null);
    found.push({ file: `journal/${name}`, bytes: stat?.isFile() ? stat.size : null, state: !stat?.isFile() ? "gone" : stat.size === bytes ? "kept" : "changed" });
  }
  const now = await lstat(path.join(folder, "events.jsonl")).catch(() => null);
  for (const name of names.sort()) {
    if (found.some((one) => one.file === `journal/${name}`)) continue;
    const stat = await lstat(path.join(folder, name)).catch(() => null);
    if (stat?.isFile() && !(stat.ino === now?.ino && stat.dev === now?.dev)) found.push({ file: `journal/${name}`, bytes: stat.size, state: "unnamed" });
  }
  return found;
}
