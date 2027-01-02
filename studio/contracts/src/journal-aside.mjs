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
//
// Two copies of one journal, merged, are made one by the same change. Their lines
// are taken in the order of their ids, which is when each was written, and never
// of the merged file; one that is there twice is taken once. So what is in force is
// what one journal would say with both copies' lines and nobody having set one
// aside: what either left behind was answered by a line that is there.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { constants, copyFileSync, linkSync, renameSync, statSync } from "node:fs";
import { lstat, open, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { deriveExecutionState } from "./execution-state.mjs";
import { governingReview } from "./gate-review.mjs";
import { readBudget } from "./budget.mjs";
import { CARRIED_FROM, JOURNAL_RELATIVE_PATH, LEDGER_BUSY, SET_ASIDE, addLine, buildJournalEvent, isAsideName, journalRoom } from "./journal.mjs";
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
/** The same of a journal that is not one: it holds what each of its copies was paid for, and waits for nothing else. */
const MOST_OF_MERGED = (CARRIED_FROM.most / 16) * 15;
/** How many lines left behind are named, one by one. */
const MOST_LEFT = 5_000;
/** The longest line that is read: twice what the engine writes. */
const MOST_ONE = 2 * 1024 ** 2;
const PIECE = 1024 ** 2;
const RENEW_MS = 5_000;
const REVIEWS = new Set(["approval-granted", "approval-requested", "approval-rejected"]);
/** The lines that a stage's state, its takes or its reviews are told by. */
const BEARS = /^(stage-|approval-|attempt-recorded$|take-selected$|staleness-marked$|pairing-made$)/;
/** Those of an attempt: each names its claim, and its number. */
const ATTEMPTS = /^(stage-(leased|started|completed|failed|released)|attempt-recorded)$/;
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

const NAMED = Buffer.from(`"${SET_ASIDE}"`);
/** Whether the first `size` bytes of an open journal name a journal set aside anywhere: one that does not took the place of none. */
async function namesAside(handle, size) {
  const piece = Buffer.allocUnsafe(Math.min(PIECE, size) + NAMED.length);
  for (let at = 0; at < size; at += PIECE) {
    const { bytesRead } = await handle.read(piece, 0, Math.min(piece.length, size - at), at);
    if (piece.subarray(0, bytesRead).includes(NAMED)) return true;
    if (bytesRead === 0) break;
  }
  return false;
}

/**
 * Each line of an open journal once, in the order it is in force: as they stand,
 * or as `places` says, of copies merged. First lines are none of them. A line that
 * is there twice is taken the first time; two with one id that say two things are
 * two.
 */
async function* inForce(handle, size, places, tick) {
  const seen = new Map();
  let seq = 0;
  for await (const line of places ? placed(handle, places, tick) : linesOf(handle, size, tick)) {
    const event = parsed(line), before = typeof event.id === "string" ? seen.get(event.id) : undefined;
    if (event.type === SET_ASIDE) continue;
    if (before && (await Promise.all(before.map(async (place) => (await textAt(handle, place)).trim() === line.text.trim()))).includes(true)) continue;
    if (typeof event.id === "string") seen.set(event.id, [...(before ?? []), { from: line.from, to: line.to }]);
    yield { ...line, seq: (seq += 1), event };
  }
}
async function* placed(handle, places, tick) {
  for (const place of places) {
    yield { ...place, text: await textAt(handle, place) };
    await tick();
  }
}
async function textAt(handle, { from, to }) {
  const text = Buffer.allocUnsafe(to - from);
  await handle.read(text, 0, text.length, from);
  return text.toString("utf-8");
}

/** In the order of their ids; but those of money among themselves as they stand, so that what was spent reads the same before and after. */
function asWritten(places) {
  const money = places.filter(({ isMoney }) => isMoney)[Symbol.iterator]();
  return places.sort((a, b) => (a.after < b.after ? -1 : a.after > b.after ? 1 : a.from - b.from)).map((place) => (place.isMoney ? money.next().value : place));
}

/** Of a journal that took the place of one: what its first lines say, and, when it is that of copies merged, each line's place in the order of their ids. One with no such id stays after the one it follows. */
async function arranged(handle, size, tick) {
  const events = [], places = [];
  let after = "";
  for await (const line of linesOf(handle, size, tick)) {
    const event = parsed(line), { id, type } = event;
    events.push({ id, ...(event.data && typeof event.data === "object" && type !== SET_ASIDE ? shortOf(event) : { type, data: event.data ?? {} }) });
    if (typeof id === "string" && /^evt_[0-9A-Z]{26}$/.test(id)) after = id;
    places.push({ from: line.from, to: line.to, number: line.number, after, isMoney: String(type).startsWith("spend-") });
  }
  const firsts = events.filter(({ type }) => type === SET_ASIDE);
  const stages = {};
  for (const { data } of firsts) for (const [id, left] of Object.entries(data?.stages ?? {})) {
    stages[id] = Object.fromEntries(["attempts", "tries", "highest", "takes"].map((key) => [key, Math.max(whole(left?.[key]), stages[id]?.[key] ?? 0)]));
  }
  const kept = firsts.flatMap(({ data }) => (Array.isArray(data?.kept) ? data.kept : [])).filter((one, i, all) => typeof one?.file === "string" && all.findIndex(({ file }) => file === one.file) === i);
  const isMerged = whyMerged(events) !== null;
  // Of what was left behind, by its name, a line may be back without its claim: nothing is told by it.
  const left = new Set(firsts.flatMap(({ data }) => String(data?.left?.ids ?? "").match(NAMES) ?? []));
  return { first: { stages, kept, left }, isMerged, places: isMerged ? asWritten(places) : null };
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
  /** What the journals before this one were set aside with, when they were. */
  first = null;
  /** The lines that bear on a stage: the id of each, and its place where it may be carried. */
  bearing = [];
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
    const keep = (more = {}) => { this.lines.push({ from: line.from, to: line.to, seq: line.seq, id: event.id, ...more }); return place; };
    if (!data || typeof data !== "object") return;
    if (BEARS.test(type)) this.bearing.push({ id: event.id, place });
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
      stage.attempts.set(data.leaseId, { leaseId: data.leaseId, number: whole(data.attemptNumber) || stage.attempts.size + 1, lines: [keep({ event: said() })], ends: [], outcome: undefined, isTake: false, expiresAt: Date.parse(data.expiresAt), isCounted: this.first?.left.has(endOf(String(event.id))) ?? false });
    } else if (type === "stage-started" || ENDS.has(type)) {
      stage.isRun = true;
      const attempt = stage.attempts.get(data.leaseId);
      if (!attempt) {
        if (!this.first?.left.has(endOf(String(event.id)))) stage.isBroken = true;
        return;
      }
      attempt.lines.push(keep({ event: said() }));
      if (!ENDS.has(type)) return;
      attempt.outcome = ENDS.get(type) ?? data.outcome;
      attempt.ended = place;
      attempt.ends.push({ place, outcome: attempt.outcome });
      if (type === "stage-completed") stage.completed = place;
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

/**
 * The stages whose lines tell no one story, as two copies at work at once leave
 * them: each begins again, with nothing accepted. What was sent back stays sent
 * back, its tries since it was last done stay tries, one after another as they
 * began, and every take is in the journal that is kept.
 */
function beginAgain(held, now) {
  for (const [id, stage] of held.stages) {
    if (!stage.isRun) continue;
    const replays = (events) => {
      try {
        deriveExecutionState(events, [id], now, { people: held.judges[0], episode: held.unit });
        return true;
      } catch {
        return false;
      }
    };
    stage.isBroken ||= !replays(held.lines.filter(({ event }) => event?.data.stageId === id && !REVIEWS.has(event.type)).map(({ event }) => event));
    if (!stage.isBroken) continue;
    const attempts = [...stage.attempts.values()], isDone = ({ ends }) => ends.some(({ outcome }) => outcome === "success");
    const done = Math.max(-1, ...attempts.filter(isDone).map(({ ends }) => ends.at(-1).place));
    const tries = attempts.filter((one) => one.lines[0] > done && !isDone(one) && (one.ends.some(({ outcome }) => outcome !== "released") || (one.ends.length === 0 && !(one.expiresAt > now.getTime()))));
    for (const attempt of tries) {
      const [leased, ...more] = attempt.lines, end = attempt.ends.find(({ outcome }) => outcome !== "released")?.place;
      const started = more.find((place) => held.lines[place].event.type === "stage-started");
      attempt.lines = [leased, ...[started, end].filter((place) => place !== undefined)];
      attempt.lines.forEach((place, i) => { held.lines[place].seq = held.lines[leased].seq + i / 4; });
    }
    const said = tries.flatMap(({ lines }) => lines);
    if (replays(said.map((place) => held.lines[place].event))) for (const attempt of tries) stage.stands.add(attempt);
    stage.said = new Set([...stage.stands].flatMap(({ lines }) => lines));
  }
}
const inOrder = (some) => some.sort((a, b) => a.seq - b.seq);
/** What `held` says, line by line: of a stage that begins again, its tries and what was sent back alone. */
const saidBy = (held) => inOrder(held.lines.filter(({ event }, place) => {
  const stage = event && held.stages.get(event.data.stageId);
  return event && (!stage?.isBroken || stage.said.has(place) || event.type === "approval-rejected" || event.data.decision === "rejected");
}));

/** Add to `kept`, by its places, what of `held` is in force to one judge. */
function keepInForce(held, kept, which, now) {
  const people = held.judges[which], episode = held.unit;
  const ids = [...held.stages.keys()];
  const short = saidBy(held).map((line) => line.event);
  const state = deriveExecutionState(short, ids.filter((id) => held.stages.get(id).isRun), now, { people, episode });
  const takes = deriveTakes(short, ids, { people, episode });
  for (const [id, stage] of held.stages) {
    const attempts = [...stage.attempts.values()], { stands, reviews } = stage;
    if (stage.isBroken) {
      for (const one of reviews) if (one.isRejected) kept.add(one.place);
      stage.cleared = Infinity;
      continue;
    }
    const taken = takes.get(id);
    // The last success and all since, which the retry limit counts; a claim given back is none of them, but for the last of all.
    const success = attempts.findLastIndex(({ outcome }) => outcome === "success");
    attempts.forEach((attempt, i) => { if (i === attempts.length - 1 || i === success || (i > success && attempt.outcome !== "released")) stands.add(attempt); });
    if (stage.attempts.has(taken.selected?.leaseId)) stands.add(stage.attempts.get(taken.selected.leaseId));
    // Where which choice counts cannot be told, all of them go, and every take.
    if (taken.undecided) for (const attempt of attempts) if (attempt.isTake) stands.add(attempt);
    // Another reader may tell another thing of a person's line than this one does: one with another key, before a key was replaced or after, or in a channel that several decide in; or of an
    // episode by the name it had. So every choice goes, with its take and the last that chose itself, and everything a person decided.
    for (const { place, leaseId } of stage.choices) {
      kept.add(place);
      if (stage.attempts.has(leaseId)) stands.add(stage.attempts.get(leaseId));
    }
    const chose = attempts.findLast((attempt) => attempt.choseItself);
    if (chose) stands.add(chose);
    for (const one of reviews) if (one.isHuman) kept.add(one.place);

    const approvals = reviews.filter((one) => one.isApproved), rejections = reviews.filter((one) => one.isRejected), proven = reviews.filter((one) => one.provenTo[which]);
    // An agent's is answered by the last approval that counts, a person's by any later one proven to be a person's: of those after a line, the latest signed says it.
    const counts = approvals.filter((one) => !one.isHuman || one.provenTo[which]).at(-1)?.place ?? -1;
    const signed = approvals.filter((one) => one.provenTo[which]);
    for (let i = signed.length - 2; i >= 0; i -= 1) signed[i] = { place: signed[i].place, at: Math.max(signed[i].at, signed[i + 1].at) };
    const latestAfter = (place) => {
      let [low, high] = [0, signed.length];
      while (low < high) { const mid = (low + high) >> 1; if (signed[mid].place > place) high = mid; else low = mid + 1; }
      return signed[low]?.at ?? -Infinity;
    };
    const isAnswered = (rejection) => (rejection.isHuman ? latestAfter(rejection.place) > rejection.at : counts > rejection.place);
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
    const before = held.first?.stages?.[id] ?? {}, all = [...attempts.values()], gone = all.filter((one) => !stands.has(one) && !one.isCounted);
    stages.set(id, {
      attempts: whole(before.attempts) + gone.length,
      tries: whole(before.tries) + gone.filter(({ outcome }) => outcome !== "released").length,
      highest: all.reduce((highest, { number }) => Math.max(highest, number), whole(before.highest)),
      takes: whole(before.takes) + gone.filter(({ isTake }) => isTake).length,
    });
  }
  return stages;
}

/** The ids of the lines that bear on a stage and are left behind, by which one that comes back, of a copy merged, is told; too many to be named, none is. */
function leftIds(held, kept) {
  const left = held.bearing.filter(({ place }) => !kept.has(place));
  return left.length > MOST_LEFT ? { ids: "", whole: false } : { ids: left.map(({ id }) => endOf(id)).join(""), whole: true };
}
/** The last characters of an id, which are its own. */
const END = 12;
const NAMES = new RegExp(`.{${END}}`, "g");
const endOf = (id) => (/^evt_[0-9A-Z]{26}$/.test(id) ? id.slice(-END) : hashOf([String(id)]).slice(0, END));

/**
 * The stages of which what is carried does not say what the whole journal does,
 * to one judge: who is at it, which take it stands on and which review governs.
 */
function notTheSame(held, kept, which, { state, takes, short }, now) {
  const people = held.judges[which], episode = held.unit;
  const carried = inOrder(held.lines.filter((line, place) => line.event && kept.has(place))).map((line) => line.event);
  const isStale = (id, among) => {
    const last = (some) => some.filter(among).at(-1) ?? -1;
    const stage = held.stages.get(id);
    return !stage.isBroken && last(held.marked.filter(({ affected }) => affected.includes(id)).map(({ place }) => place)) > Math.max(stage.completed !== undefined && among(stage.completed) ? stage.completed : -1, last(stage.reviews.filter((one) => one.isApproved && (!one.isHuman || one.provenTo[which])).map(({ place }) => place)));
  };
  const differ = [];
  const again = deriveExecutionState(carried, [...state.keys()], now, { people, episode });
  const chosen = deriveTakes(carried, [...held.stages.keys()], { people, episode });
  const openOf = (instance) => instance.attempts.find(({ outcome }) => outcome === undefined)?.leaseId;
  const take = ({ selected, undecided }) => JSON.stringify([selected && [selected.attemptNumber, selected.leaseId, selected.origin, selected.locked, selected.verified, selected.unsure], undecided && [...undecided].sort()]);
  for (const id of held.stages.keys()) {
    const [was, is] = [state.get(id), again.get(id)];
    const same = (!was || (was.status === is.status && openOf(was) === openOf(is) && was.attempts.at(-1)?.leaseId === is.attempts.at(-1)?.leaseId))
      && take(takes.get(id)) === take(chosen.get(id))
      && governingReview(short, id, { people, episode }).event === governingReview(carried, id, { people, episode }).event
      && isStale(id, () => true) === isStale(id, (place) => kept.has(place));
    if (!same) differ.push(id);
  }
  return differ;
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
export async function setJournalAside(root, dir, ref, { people, dryRun = false, now = () => new Date(), after = async () => null }) {
  const folder = await folderOf(dir);
  const file = path.join(folder, path.basename(JOURNAL_RELATIVE_PATH));
  const there = await lstat(file).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (there === null) throw new NotSetAside("JOURNAL_HAS_ROOM", "The unit has no journal yet. Nothing was changed");
  if (!there.isFile()) throw new NotSetAside("JOURNAL_NOT_A_FILE", "What is at the journal's place is a link, or no file: a person puts the journal itself there first. Nothing was changed");
  if (there.size <= CARRIED_FROM.least && !(await readingIt(file, (handle, size) => namesAside(handle, size)))) throw hasRoom(there.size);
  if (there.size > MOST_READ) throw new NotSetAside("JOURNAL_TOO_LONG", `The journal is ${there.size} bytes, over the ${MOST_READ} that are read to set one aside. Nothing was changed`, { bytes: there.size });
  const turn = (await unitsWithTurns(root)).find((unit) => isBeside(unit, ref));
  if (turn) throw new NotSetAside("TURN_UNDER_WAY", `The agent is at work in ${turn.channel}/${turn.series}/${turn.episode}, and what it changed is told by this journal: wait until its turn ends, or stop it. A turn that a gateway left is ended when one starts. Nothing was changed`, { unit: `${turn.channel}/${turn.series}/${turn.episode}` });
  const work = (lock) => make({ root, dir, folder, file, ref, people, dryRun, now, after, lock });
  if (dryRun) return work(null);
  try {
    return await underLedgerLock(dir, Date.now, work);
  } catch (error) {
    if (error instanceof LedgerBusy) throw new NotSetAside("FILE_BUSY", `The journal was not set aside: ${LEDGER_BUSY}. Nothing was changed`);
    if (error?.code === "ENOENT" && !(await lstat(dir).then(() => true, () => false))) throw new NotSetAside("UNIT_NOT_FOUND", "The unit was moved or deleted meanwhile, and its journal was not set aside");
    throw error;
  }
}

const hasRoom = (bytes) => new NotSetAside("JOURNAL_HAS_ROOM", `The journal is ${bytes} bytes: it has room, and is set aside once it is over ${CARRIED_FROM.least}. Nothing was changed`, { bytes });
async function readingIt(file, work) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    return await work(handle, (await handle.stat()).size);
  } finally {
    await handle.close();
  }
}

/** Whether a turn on `unit` goes by the journal of `ref` too: of the same unit, or, in a film, of a level above or below it. */
const isBeside = (unit, ref) => unit.channel === ref.channel
  && (unit.series === ref.series || unit.series === "_" || ref.series === "_") && (unit.episode === ref.episode || unit.episode === "_" || ref.episode === "_");

async function make({ root, dir, folder, file, ref, people, dryRun, now, after, lock }) {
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
    const at = now();
    const { places: order, first, isMerged } = (await namesAside(handle, was.size)) ? await arranged(handle, was.size, tick) : { places: null, first: null, isMerged: false };
    // Asked again here, where nobody else sets it aside.
    if (!isMerged && was.size <= CARRIED_FROM.least) throw hasRoom(was.size);
    held.first = first;
    const lines = () => inForce(handle, was.size, order, tick);
    let count = 0;
    for await (const { event, ...line } of lines()) {
      count += 1;
      held.add(line, event);
    }
    beginAgain(held, at);
    const kept = new Set(held.spends);
    // The last of what came over each stage goes, of one that was never run too: an older way of ending a stage does not answer it.
    const lastOver = new Map(held.marked.flatMap(({ place, affected }) => affected.map((id) => [id, place])));
    for (const place of lastOver.values()) kept.add(place);
    const toldBy = held.judges.map((_, which) => keepInForce(held, kept, which, at));
    const take = () => { for (const { stands } of held.stages.values()) for (const { lines: own } of stands) for (const place of own) kept.add(place); };
    take();
    const differ = () => toldBy.flatMap((told, which) => notTheSame(held, kept, which, told, at));
    // Where a part of a stage's lines would say another thing than all of them, all of them go.
    for (const id of differ()) {
      const stage = held.stages.get(id);
      for (const attempt of stage.attempts.values()) stage.stands.add(attempt);
      held.lines.forEach((line, place) => { if (line.event?.data.stageId === id || stage.grants.includes(place)) kept.add(place); });
      for (const { place, affected } of held.marked) if (affected.includes(id)) kept.add(place);
    }
    take();
    const [other] = differ();
    if (other !== undefined) throw new NotSetAside("JOURNAL_CARRIED_DIFFERS", `The lines that would be carried say another thing of the stage ${other} than the journal does, and nothing was set aside. Choose its take again, or decide on it again, and ask once more. Nothing was changed`, { stageId: other });
    await keepEdits(handle, held, kept);
    if (held.pipeline !== null) kept.add(held.pipeline);
    // A freeing that is not known to be said yet is told to be by its line (unit-space.mjs).
    for (const { place, run } of held.freed) if (await lstat(path.join(root, LOCKS_DIR, "space", `${run}.json`)).then(() => true, () => false)) kept.add(place);
    const found = [...kept].map((place) => held.lines[place]);
    const runs = [...held.running, ...(await readSteps(dir)).steps.map(({ step }) => step)];
    if (runs.length > 0) {
      const asked = new Set(runs);
      // Whole runs, which end in the new journal, one that nobody is at any more as well; and the steps a process was stopped in, which are finished by their lines.
      const places = new Set(found.map(({ from }) => from));
      for await (const { event, ...line } of lines()) {
        if (asked.has(event.correlationId ?? event.data?.correlationId) && !places.has(line.from)) found.push({ from: line.from, to: line.to, seq: line.seq, id: event.id });
      }
    }
    const ranges = found.sort((a, b) => a.seq - b.seq);
    const bytes = ranges.reduce((sum, { from, to }) => sum + to - from + 1, 0);
    const most = isMerged ? MOST_OF_MERGED : MOST_CARRIED;
    if (bytes > most) {
      const money = held.spendBytes;
      throw new NotSetAside("JOURNAL_TOO_MUCH_TO_CARRY", `${bytes} bytes of the journal are still in force, over the ${most} that a new one begins with: ${money} of what was spent, and ${bytes - money} of stages and runs. ${
        money > most ? "What was spent is always carried whole, and the engine has no way yet to set such a journal aside" : "Close the claims that are open, and answer what was rejected, first"}. Nothing was changed`, { bytes, money });
    }
    const name = await freeName(folder, at);
    const keptFile = { file: path.posix.join("journal", name), bytes: was.size, lines: count };
    const earlier = (Array.isArray(held.first?.kept) ? held.first.kept : []).filter((one) => typeof one?.file === "string");
    const ids = ranges.map(({ id }) => String(id));
    const stale = await outrun(held, after);
    const line = `${JSON.stringify(buildJournalEvent({ type: SET_ASIDE, actor: "human", episode: ref, at: at.toISOString(), data: {
      origin: "human", kept: [...earlier, keptFile], carried: { lines: ranges.length, ids: hashOf(ids) }, left: leftIds(held, kept), stages: Object.fromEntries(leftOf(held)),
    } }))}\n`;
    const answer = {
      unit, dryRun, merged: isMerged, aside: keptFile,
      carried: {
        lines: ranges.length, bytes, spentBytes: held.spendBytes, runs: held.running.size,
        stages: [...held.stages].filter(([, { isRun }]) => isRun).map(([stageId, stage]) => ({
          stageId, ...standsOf(toldBy[0], stageId, stage, held), ...(stale.some(({ stages }) => stages.includes(stageId)) ? { stale: true } : {}), attempts: stage.stands.size, claimOpen: [...stage.attempts.values()].some(({ outcome }) => outcome === undefined),
          takesLeft: [...stage.attempts.values()].filter((one) => one.isTake && !stage.stands.has(one)).map(({ number }) => number),
        })),
      },
      inGit: await isInGit(folder),
      ...(isMerged ? { money: await moneyOf(dir, root) } : {}),
    };
    if (dryRun) return answer;

    made = temporaryFor(file);
    const marks = stale.map(({ trigger, stages }) => `${JSON.stringify(buildJournalEvent({ type: "staleness-marked", actor: "runtime", episode: ref, at: at.toISOString(), data: {
      stageId: trigger, trigger, affected: stages.map((stageId) => ({ stageId, path: [trigger, stageId] })),
    } }))}\n`);
    await writeNew(made, line, handle, ranges, marks, tick, was.mode);
    // The last look, and the change, with nothing between: what can add a line without the ledger is seen here.
    const last = statSync(file);
    if (last.ino !== was.ino || last.dev !== was.dev || last.size !== was.size) throw new NotSetAside("FILE_BUSY", "A line was added to the journal meanwhile, and it was not set aside. The same can be asked again. Nothing was changed");
    stillHeld(lock);
    secondName(file, path.join(folder, name));
    renameSync(made, file);
    made = null;
    // What is added next has a later id than this line, by whoever adds it. To a short journal, whoever had opened it may still add a line to the one that is kept: it is in force too.
    let end = was.size;
    for (let look = 0; look < 2; look += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const { size } = await handle.stat();
      if (size <= end) continue;
      const more = Buffer.alloc(size - end);
      await handle.read(more, 0, more.length, end);
      for (const text of more.toString("utf-8").split("\n")) if (text.trim() !== "") await addLine(dir, JSON.parse(text), { held: lock });
      end = size;
    }
    return { ...answer, journal: await journalRoom(dir, { always: true }) };
  } finally {
    await handle.close();
    if (made !== null) await rm(made, { force: true });
  }
}

/**
 * Of each stage that begins again, those that were done on what it had made: they
 * are stale from then on, as they are when it gives something else, which nothing
 * would tell once it has no take. By the unit's pipeline, which `after` knows;
 * where it does not, every other that was ever done.
 */
async function outrun(held, after) {
  const again = [...held.stages].filter(([, { isBroken }]) => isBroken).map(([id]) => id);
  const done = [...held.stages].filter(([, { isRun, isBroken, attempts }]) => isRun && !isBroken && [...attempts.values()].some(({ outcome }) => outcome === "success")).map(([id]) => id);
  const found = [];
  for (const trigger of again) {
    const known = await after([trigger]);
    const stages = done.filter((id) => known === null || known.includes(id));
    if (stages.length > 0) found.push({ trigger, stages });
  }
  return found;
}

/** What a stage stands on once it is done: of its takes, and of its reviews the last that says anything. */
function standsOf({ state, takes, short }, stageId, stage, held) {
  const review = governingReview(short, stageId, { people: held.judges[0], episode: held.unit }).event;
  return {
    status: state.get(stageId)?.status ?? "pending", take: takes.get(stageId)?.selected?.attemptNumber ?? null, decision: review?.data?.decision ?? null,
    ...(stage.isBroken ? { again: true } : {}),
  };
}
/** What the journal says was spent: the same before and after. Null where it cannot be read. */
const moneyOf = (dir, root) => readBudget(dir, { root }).then(({ counts, currency, spentMicros, reservedMicros }) => ({ currency, spentMicros, reservedMicros, open: counts.open }), () => null);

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

async function writeNew(to, line, from, ranges, more, tick, mode) {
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
    waiting.push(...more.map((text) => Buffer.from(text)));
    await flush();
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// ── A journal that took the place of one ────────────────────────────────────

const MERGED = "This journal took the place of one that was set aside, and has lines beside it that are not its own: two copies of the channel were merged. What was spent is counted whole, and no stage goes on until a person sets the journal aside, which makes one of it whatever its length: `vpr journal <unit> aside`, or the same in the application, asked with --dry-run first to see what will be in force.";

/** Whether `events` are the lines that the first line `data` says were carried. */
const isCarried = (events, data) => events.length === whole(data?.carried?.lines) && hashOf(events.map(({ id }) => String(id))) === data?.carried?.ids;

/**
 * Whether a line is one that `first` left behind, by its name there. Where they
 * were too many to be named, an older line of an attempt tells it, by a claim that
 * was not carried and a number that is not past the highest; any other line is
 * taken for what it says.
 */
function leftBy(first, carried) {
  const { ids = "", whole: isWhole = true } = first.data?.left ?? {};
  const names = new Set(String(ids).match(NAMES));
  const leases = new Set(carried.map(({ data }) => data?.leaseId));
  return ({ id, type, data }) => BEARS.test(type) && (isWhole ? names.has(endOf(String(id)))
    : String(id) < String(first.id) && ATTEMPTS.test(type) && !leases.has(data?.leaseId) && whole(data?.attemptNumber) <= whole(first.data?.stages?.[data?.stageId]?.highest));
}

/**
 * Why the events of a journal that took the place of one are not one journal's:
 * null when they are, or it took the place of none. Told by them alone, whatever
 * files are beside it. Its first line says so, and there is one; the lines carried
 * follow it, as they were; no line is there twice; none that was left behind is back; and
 * what it says of each stage can be told from its lines in their order. Lines
 * that are only older than the change are in force: a clock that was behind
 * makes them, and a copy that was paid for something meanwhile. `now` says which claims have
 * lapsed.
 */
export function whyMerged(events, now = new Date()) {
  const at = events.findIndex(({ type }) => type === SET_ASIDE);
  if (at < 0) return null;
  const first = events[at], lines = whole(first.data?.carried?.lines);
  const carried = events.slice(1, 1 + lines), after = events.slice(1 + lines);
  if (at !== 0 || !isCarried(carried, first.data)) return MERGED;
  const isLeft = leftBy(first, carried), ids = new Set(carried.map(({ id }) => id));
  for (const event of after) {
    if (event.type === SET_ASIDE || ids.has(event.id) || isLeft(event)) return MERGED;
    if (event.id !== undefined) ids.add(event.id);
  }
  try {
    deriveExecutionState(events, new Set([...Object.keys(first.data?.stages ?? {}), ...events.flatMap(({ data }) => (typeof data?.stageId === "string" ? [data.stageId] : []))]), now, { people: null }); // only whether it can be: whose a decision is changes nothing of that
  } catch {
    return MERGED;
  }
  return null;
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
