// ---------------------------------------------------------------------------
// What a journal holds, read a line at a time
// ---------------------------------------------------------------------------
// For a journal that is set aside (journal-aside.mjs), which may be far longer
// than one is read to: its lines, each once, and of every stage its attempts, its
// reviews and its choices, by the place of their lines. What is carried, and what
// is made of copies merged (journal-mend.mjs), is said elsewhere.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { deriveExecutionState } from "./execution-state.mjs";
import { SET_ASIDE } from "./journal.mjs";

/** The longest line that is read: twice what the engine writes. */
const MOST_ONE = 2 * 1024 ** 2;
export const PIECE = 1024 ** 2;
export const REVIEWS = new Set(["approval-granted", "approval-requested", "approval-rejected"]);
/** The lines that a stage's state, its takes or its reviews are told by. */
export const BEARS = /^(stage-|approval-|attempt-recorded$|take-selected$|staleness-marked$|pairing-made$)/;
export const ENDS = new Map([["stage-completed", "success"], ["stage-failed", "failure"], ["stage-released", "released"], ["attempt-recorded", null]]);

/** Why it is not done: `code`, and `message`, which says what a person does about it. */
export class NotSetAside extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "NotSetAside";
    this.code = code;
    this.details = details;
  }
}

/** Each line of the first `size` bytes of an open journal: `{ text, from, to }`, its newline in neither; what is empty is passed over. `tick` is done between two pieces. */
export async function* linesOf(handle, size, tick) {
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

/**
 * Each line of an open journal once, of those that `lines` reads, in its order.
 * First lines are none of them. A line that is there twice is taken the first
 * time; two with one id that say two things are two.
 */
export async function* inForce(handle, lines) {
  const seen = new Map();
  let seq = 0;
  for await (const line of lines) {
    const event = parsed(line), before = typeof event.id === "string" ? seen.get(event.id) : undefined;
    if (event.type === SET_ASIDE) continue;
    if (before && (await Promise.all(before.map(async (place) => (await textAt(handle, place)).trim() === line.text.trim()))).includes(true)) continue;
    if (typeof event.id === "string") seen.set(event.id, [...(before ?? []), { from: line.from, to: line.to }]);
    yield { ...line, seq: (seq += 1), event };
  }
}
export async function textAt(handle, { from, to }) {
  const text = Buffer.allocUnsafe(to - from);
  await handle.read(text, 0, text.length, from);
  return text.toString("utf-8");
}

export const unread = (number, why) => new NotSetAside("JOURNAL_LINE_UNREADABLE", `Line ${number} of the journal ${why}, so what it says would be lost: a person mends that line in the file, or takes it out, first. Nothing was changed`, { line: number });

export const parsed = ({ text, number }) => {
  let event = null;
  try {
    event = JSON.parse(text);
  } catch { /* said below */ }
  if (event === null || typeof event !== "object" || Array.isArray(event)) throw unread(number, "is no event that can be read");
  return event;
};

export const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const msOf = (at) => { const ms = typeof at === "string" ? Date.parse(at) : NaN; return Number.isNaN(ms) ? Infinity : ms; };
/** What an event says, with none of the files it names: what the whole journal is held by. */
export const shortOf = ({ type, at, actor, data }) => ({
  type, at, actor,
  data: type === "stage-leased" ? data : {
    stageId: data.stageId, leaseId: data.leaseId, attemptNumber: data.attemptNumber, origin: data.origin, decision: data.decision, episode: data.episode, at: data.at, outcome: data.outcome,
    ...(data.selected === false ? { selected: false } : {}), ...(Array.isArray(data.digests) ? { digests: [] } : {}), ...(data.outputs !== undefined ? { outputs: [] } : {}),
    ...(data.binding ? { binding: { attemptNumber: data.binding.attemptNumber, leaseId: data.binding.leaseId, outputs: [] } } : {}),
  },
});

/** The last characters of an id, which are its own. */
const END = 12;
export const NAMES = new RegExp(`.{${END}}`, "g");
export const endOf = (id) => (/^evt_[0-9A-Z]{26}$/.test(id) ? id.slice(-END) : hashOf([String(id)]).slice(0, END));

export const hashOf = (ids) => createHash("sha256").update(ids.map((id) => `${id}\n`).join("")).digest("hex");

/**
 * What a journal holds, read once: of each stage its attempts, its reviews and
 * its choices, where each line is, and where every line of money is.
 */
export class Held {
  stages = new Map();
  /** Of each line that may be carried, by its place among them: where it is, its id, its turn (`seq`, and `rank` in the order of the merged file) and, where something is told by it, what it says. */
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
    const keep = (more = {}) => { this.lines.push({ from: line.from, to: line.to, seq: line.seq, rank: line.rank, id: event.id, ...more }); return place; };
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
        // A line of no claim that is there tells no story; but one that was left behind, back alone, nothing.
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

/** Whether the lines of a stage's attempts tell one story, by their turn in `by`. */
export function replays(held, id, now, by = "seq") {
  const stage = held.stages.get(id);
  if (stage.isBroken) return false;
  const places = [...stage.attempts.values()].flatMap(({ lines }) => lines).sort((a, b) => held.lines[a][by] - held.lines[b][by]);
  return tell(held, places, id, now) !== null;
}
/** A stage's state by the lines at `places`, in that order, to one judge; null where they tell none. */
export function tell(held, places, id, now, which = 0) {
  try {
    return deriveExecutionState(places.map((place) => held.lines[place].event), [id], now, { people: held.judges[which], episode: held.unit }).get(id);
  } catch {
    return null;
  }
}
