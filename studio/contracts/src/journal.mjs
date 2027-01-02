// ---------------------------------------------------------------------------
// Episode journal
// ---------------------------------------------------------------------------
// `journal/events.jsonl` is the append-only record of what happened to an
// episode: which stages ran, which failed, what was approved and by whom.
// ADR-0028 puts the contract here, and there is a schema for it
// (schemas/v1alpha1/journal-event.schema.json), a gateway route that serves it
// and a Pi tool that reads it.
//
// Nothing ever wrote to it. The file is created empty when the workspace is
// authored and stays that way: a complete eleven-scene production with four
// review gates left zero bytes behind. `vpr approve` printed "Stage approved"
// and recorded nothing. The reader did not help either — it looked in
// `reviews/` for loose `.json` files and never opened the journal at all.
//
// This is the writer. Appending is the only mutation: a journal that can be
// rewritten is not a record of anything.
// ---------------------------------------------------------------------------

import { randomBytes } from "node:crypto";
import path from "node:path";
import { mkdir, stat } from "./disk.mjs";
import { mostOf } from "./held-files.mjs";
import { openIn } from "./journal-open.mjs";
import { putLine } from "./journal-put.mjs";
import { LedgerBusy, stillHeld, underLedgerLock } from "./ledger-lock.mjs";

/** Crockford base32 — the schema's id pattern is exactly this alphabet. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The id after `id` in Crockford base32: the same time, one more. */
function successor(id) {
  const chars = id.split("");
  for (let i = chars.length - 1; i >= 10; i--) {
    const at = CROCKFORD.indexOf(chars[i]);
    if (at < CROCKFORD.length - 1) {
      chars[i] = CROCKFORD[at + 1];
      return chars.join("");
    }
    chars[i] = "0";
  }
  return null;
}

/** The last id this process made, so the next one made in its millisecond follows it. */
let lastId = "";

/**
 * A ULID: 48 bits of timestamp then 80 bits of randomness, Crockford base32.
 *
 * Written here rather than taken as a dependency: it is twenty lines, and
 * @studio/contracts is imported at runtime by packages that carry no ajv and
 * should not grow a dependency tree for an id.
 *
 * Time-ordered, and monotonic within a process (#246): an id made in the
 * same millisecond as the last one this process made is that one's
 * successor, not a random draw, so one action that appends several events
 * gets ids in the order it appended them. Across processes (the agent and the
 * gateway append to one journal) two ids of one millisecond are still in no
 * order: there, the journal's order is its lines'.
 */
export function ulid(now = Date.now()) {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  if (lastId.startsWith(time)) {
    const next = successor(lastId);
    if (next) return (lastId = next);
  }
  const bytes = randomBytes(16);
  let random = "";
  for (let i = 0; i < 16; i++) {
    random += CROCKFORD[bytes[i] % 32];
  }
  return (lastId = time + random);
}

/** Who caused an event. Mirrors the Actor enum in the schema. */
export const JOURNAL_ACTORS = Object.freeze([
  "pi", "gateway", "runtime", "human", "system",
]);

/**
 * Event types this project writes.
 *
 * The schema's enum is broader — it also carries a dotted set kept for older
 * records, and `comment-added` and `supersession-recorded`, which were listed
 * here and never written (ADR-0070): a review's comments are its thread's
 * file, a take replaced is `take-selected`. A journal that holds one is read
 * as before. New events use the hyphenated names.
 */
export const JOURNAL_EVENTS = Object.freeze([
  "stage-leased",
  "stage-started",
  "stage-completed",
  "stage-failed",
  "stage-released",
  "stage-retry-granted",
  "attempt-recorded",
  "approval-granted",
  "approval-requested",
  "approval-rejected",
  "artifact-written",
  "staleness-marked",
  "take-selected",
  "spend-reserved",
  "spend-settled",
  "spend-released",
  // What was spent before there was a ledger, taken in once (ADR-0115).
  "spend-carried",
  "deliverable-current-changed",
  // What a person or the agent changed through the gateway (ADR-0070, #229):
  // the cut, a file of the unit, its manifest or its control.
  "cut-changed",
  "file-changed",
  "manifest-changed",
  // The unit made, the first line of its journal (ADR-0098).
  "unit-created",
  // A tool a person ran through the gateway, once it ended (ADR-0085).
  "tool-run",
  "tool-run-started",
  // A result put in place, and a step undone, each one step (ADR-0106).
  "result-chosen",
  "step-undone",
  "step-dropped",
  // A step a process was stopped in, made whole after (#430).
  "step-finished",
  // What an agent wrote by itself in a turn that could not be recorded (ADR-0090).
  "turn-unrecorded",
  // What a person freed of what the engine kept (ADR-0094).
  "space-freed",
  // A model proven in a stage by a person's approval of what it made (ADR-0102).
  "pairing-made",
  // The first line of a journal that took the place of one a person set aside, and of no other (ADR-0142).
  "journal-set-aside",
]);

/**
 * The fields each execution event's payload must carry, mirroring the
 * `required` lists in schemas/v1alpha1/execution-event.schema.json.
 *
 * This exists because nothing else enforces that schema. It is `$ref`'d from
 * nowhere, and journal-event.schema.json's EventData is
 * `additionalProperties: true` with no per-type branch — so the only things
 * ever checked against it are four hand-authored fixtures, which were written
 * from the schema and therefore always pass. That is precisely the failure
 * this package spent a branch ending: the fixtures conformed and the writer
 * never did. The gateway's `{ stageId, durationMs }` stage-started sailed
 * through every check in this file and then made replay throw for the whole
 * journal.
 *
 * Presence only, and deliberately: `@studio/contracts` carries ajv as a
 * devDependency, and the gateway imports this module at runtime without it,
 * so full schema validation cannot live here. What presence buys is the
 * property replay depends on — every execution event names its stage, its
 * lease and its attempt, so a terminal event can always be placed in the
 * history. A wrong-TYPED field still gets through; that is the boundary, and
 * execution-state.mjs says so where it trusts these payloads.
 */
const REQUIRED_EXECUTION_FIELDS = Object.freeze({
  "stage-leased": ["stageId", "leaseId", "attemptNumber", "ttlMs", "expiresAt", "holder"],
  "stage-started": ["stageId", "leaseId", "attemptNumber"],
  "stage-completed": ["stageId", "leaseId", "attemptNumber", "outputs"],
  "stage-failed": ["stageId", "leaseId", "attemptNumber", "error"],
  // A claim given back (#237): closes its attempt like a failure, and is not one.
  "stage-released": ["stageId", "leaseId", "attemptNumber"],
  "attempt-recorded": ["stageId", "leaseId", "attemptNumber", "outcome"],
  "stage-retry-granted": ["stageId", "decision", "origin", "episode", "at", "note", "binding", "signature"],
  // Not replayed by execution state, but a selection that names no attempt
  // or no hashes cannot be checked against the candidate it claims to pick
  // (avg-qr4.6) — the same reason the five above must name their lease.
  "take-selected": ["stageId", "decision", "origin", "binding"],
  // The spend ledger (avg-91o). Not about a stage at all: a reservation is
  // matched to its settlement by `reserveId`, so a line without one cannot be
  // closed, and an open reservation counts against the budget for ever.
  "spend-reserved": ["reserveId", "capability", "provider", "estimate"],
  "spend-settled": ["reserveId", "cost", "basis"],
  "spend-released": ["reserveId", "reason"],
  "spend-carried": ["byCurrency", "costed", "uncosted"],
  // Edits through the gateway (ADR-0070): not replayed, but a line that does
  // not say what changed and on whose credential says nothing a history can show.
  "cut-changed": ["change", "revision", "previousRevision", "clips", "tracks", "origin"],
  "file-changed": ["change", "path", "kind", "previous", "origin"],
  "manifest-changed": ["document", "keys", "origin"],
  "unit-created": ["kind", "title", "origin"],
  "tool-run": ["tool", "origin", "outcome", "correlationId", "params"],
  "tool-run-started": ["tool", "origin", "params"],
  "result-chosen": ["origin", "asset", "run", "result", "path", "revision"],
  "step-undone": ["origin", "step"],
  "step-dropped": ["origin", "step"],
  "step-finished": ["origin", "step"],
  "turn-unrecorded": ["scope", "reason", "origin"],
  "space-freed": ["origin", "run", "bytes", "note"],
  "pairing-made": ["origin", "stageId", "pairing", "pipeline", "role", "model", "revision"],
  "journal-set-aside": ["origin", "kept", "carried", "stages"],
});

/** Where an episode's journal lives, relative to the episode directory. */
export const JOURNAL_RELATIVE_PATH = path.join("journal", "events.jsonl");

/**
 * Shape one event, without writing it.
 *
 * Separated from the append so callers can validate or batch, and so the shape
 * is testable without a filesystem.
 */

/** The envelope every schema in this package stamps on a top-level document. */
const API_VERSION = "studio.video/v1alpha1";

export function buildJournalEvent({ type, actor, episode, stageId, data, at, correlationId }) {
  if (!JOURNAL_EVENTS.includes(type)) {
    throw new Error(`Unknown journal event type: ${type}`);
  }
  if (!JOURNAL_ACTORS.includes(actor)) {
    throw new Error(`Unknown journal actor: ${actor}`);
  }
  if (!episode?.channel || !episode?.series || !episode?.episode) {
    throw new Error("A journal event must name its channel, series and episode");
  }
  if (data !== undefined && (typeof data !== "object" || data === null || Array.isArray(data))) {
    throw new Error("A journal event's data must be an object");
  }

  if (correlationId !== undefined && (typeof correlationId !== "string" || !correlationId)) {
    throw new Error("A journal event's correlationId must be a string that says something");
  }

  // stageId used to sit at the top level, which additionalProperties: false
  // rejects. It belongs in the payload, where every reader now looks for it.
  const payload = { ...(data ?? {}) };
  if (stageId !== undefined && payload.stageId === undefined) payload.stageId = stageId;

  // Checked after the stageId fold-in, so a caller that passes stageId at the
  // top level (as most still do) satisfies the requirement the same way one
  // that puts it in `data` does.
  const required = REQUIRED_EXECUTION_FIELDS[type];
  if (required) {
    const missing = required.filter((field) => payload[field] === undefined);
    if (missing.length > 0) {
      throw new Error(
        `A ${type} event must carry ${missing.join(", ")} in its data: ` +
        `execution state is replayed by matching events to the attempt their ` +
        `leaseId names, and an event missing that cannot be placed in the history`,
      );
    }
  }

  return {
    apiVersion: API_VERSION,
    kind: "JournalEvent",
    id: `evt_${ulid()}`,
    episodeRef: {
      channel: episode.channel,
      series: episode.series,
      episode: episode.episode,
    },
    at: at ?? new Date().toISOString(),
    actor,
    type,
    data: payload,
    ...(correlationId === undefined ? {} : { correlationId }),
  };
}

// ── How long a line, and a journal, may be ──────────────────────────────────
// A journal is read up to a length (held-files.mjs). No line is long enough to
// bring it there by itself, and what is left at its end is kept for what was
// already paid for (ADR-0139).

/** The longest text that whoever asks gives for a line: a reason, an error, a note, a title. */
export const MOST_TEXT = 8 * 1024;
/** The longest of any text in a line; the engine's own, and what a program answered, are cut there. */
const MOST_IN_LINE = 16 * 1024;
/** The longest line. */
export const MOST_LINE = 1024 * 1024;
/**
 * What is kept at the end of a journal. What was put aside can always be
 * closed: at every moment there is room for a line as long as `MOST_CLOSING`
 * for each reservation still open, which only the line that closes one takes.
 * Beside that, `ROOM_TO_DECIDE` is for a person's decisions, and
 * `JOURNAL_ROOM` is the least that is left by any other work.
 */
export const JOURNAL_ROOM = 4 * 1024 * 1024;
export const ROOM_TO_DECIDE = 2 * 1024 * 1024;
export const MOST_CLOSING = 32 * 1024;
/** The most reservations that are open in one journal at a time. */
export const MOST_OPEN = 960;
/** The longest line that is added without the ledger held, far from the end: most weigh less than 1 KiB. */
const MOST_UNHELD = 4 * 1024;
/**
 * Kept from every count. Such a line is a look and a write with nothing
 * between: a process that the system stops there, for as long as the others
 * take to fill the journal, adds its one line uncounted. There is room for that
 * of 32 processes.
 */
const LATE = 32 * MOST_UNHELD;
/** How long a journal is at the most, for whatever is counted. */
export const JOURNAL_COUNTED = mostOf("journal") - LATE;
/** Up to this length a line leaves what is kept, whatever is open: none is counted. */
const UNCOUNTED = JOURNAL_COUNTED - ROOM_TO_DECIDE - MOST_OPEN * MOST_CLOSING;
/** From this length on the ledger is held for any line: shorter than that by the longest one. */
const HELD_FROM = UNCOUNTED - MOST_LINE;
/** The lines that close a reservation. */
const CLOSES = new Set(["spend-settled", "spend-released"]);
/** Whether an event is a person's yes or no: theirs by its origin, and signed. What the agent decides, and a request, is neither. */
const isPersonsDecision = ({ type, data }) => ((type === "approval-granted" && data?.decision === "approved") || (type === "approval-rejected" && data?.decision === "rejected"))
  && data.origin === "human" && typeof data.signature === "string" && data.signature !== "";

/** Why a text given for a line is not taken, naming its field; null when it is. */
export function textTooLong(field, text) {
  const bytes = typeof text === "string" ? Buffer.byteLength(text) : 0;
  return bytes > MOST_TEXT ? `"${field}" is ${bytes} bytes, over the ${MOST_TEXT} that a journal keeps of one: shorten it. Nothing was recorded` : null;
}

const cut = (value) => {
  if (typeof value === "string") {
    const bytes = value.length > MOST_IN_LINE / 4 ? Buffer.byteLength(value) : 0;
    return bytes > MOST_IN_LINE ? `${Buffer.from(value).subarray(0, MOST_IN_LINE).toString("utf-8").replace(/\uFFFD+$/, "")}… (${bytes} bytes; the rest is not kept)` : value;
  }
  if (Array.isArray(value)) return value.map(cut);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, cut(one)])) : value;
};

/** An event as its line, newline included. Throws for one longer than a line may be. */
export function journalLine(event) {
  const line = `${JSON.stringify(cut(event))}\n`;
  const bytes = Buffer.byteLength(line);
  if (bytes > MOST_LINE) throw new Error(`a ${event.type} line of ${bytes} bytes is over the ${MOST_LINE} that one may be`);
  return line;
}

/** How long a journal with `open` reservations may be after a line of any work, and after a person's decision, which leaves what is counted for each still open. */
const mostWorked = (open) => Math.min(mostOf("journal") - JOURNAL_ROOM, JOURNAL_COUNTED - ROOM_TO_DECIDE - open * MOST_CLOSING);
const mostDecided = (open) => JOURNAL_COUNTED - open * MOST_CLOSING;
/**
 * Whether a journal takes a line: each is given `event`, how long the journal
 * is `after` its line, and `open()`, which counts the reservations, and is
 * asked only near the end.
 */
export const takesLine = ({ event, after, open }) => after <= UNCOUNTED || after <= (CLOSES.has(event.type) ? mostOf("journal") : mostWorked(open()));
/** The same for a person's decision, which takes of what is kept; no other event does. */
export const takesDecision = (asked) => takesLine(asked) || (isPersonsDecision(asked.event) && asked.after <= mostDecided(asked.open()));
/** The same for the line that reserves: it leaves room for its own closing as well. */
export const takesReservation = ({ after, open }) => after <= UNCOUNTED || after <= mostWorked(open() + 1);
/** What is said of a line that waited for the unit's ledger, and did not have it. */
export const LEDGER_BUSY = "another writer holds the unit's ledger for a moment. The same request can be sent again";
/** What is said of a journal that takes no more. */
export const JOURNAL_FULL = `its journal is full: it is read up to ${mostOf("journal") / 2 ** 20} MiB, and what is left is kept for what was already paid and for what a person decides. A person sets a unit's aside, and work goes on in a new one; a channel's or a series' own cannot be yet`;

/** The first line of a journal that took the place of one a person set aside (ADR-0142, journal-aside.mjs). */
export const SET_ASIDE = "journal-set-aside";
/** Whether `name` is one that a journal set aside is given, beside the one in use: by when it was. */
export const isAsideName = (name) => /^events-\d{8}T\d{9}Z(?:-\d+)?\.jsonl$/.test(name);
/** A journal is set aside once every line added to it holds the ledger (`least`), which `most` is how long one may be (journal-aside.mjs). */
export const CARRIED_FROM = Object.freeze({ least: HELD_FROM, most: mostOf("journal") });
/** The share of its room past which a journal is said to be near its end. */
const NEAR = 0.75;
/**
 * How much of its room the journal of the unit at `dir` has taken, once that is
 * past three quarters: its length, the length at which work stops, and whether it
 * is there (`full`) or not yet (`near`). Else null, at no more than a look at its
 * length; `always` answers the two lengths of any.
 */
export async function journalRoom(dir, { always = false } = {}) {
  const file = path.join(dir, JOURNAL_RELATIVE_PATH);
  const bytes = await stat(file).then((there) => (there.isFile() ? there.size : 0), () => 0);
  const most = mostWorked(0);
  if (bytes <= UNCOUNTED) return always ? { bytes, room: most } : null;
  const room = bytes > mostOf("journal") ? most : mostWorked(openIn(file));
  if (always) return { bytes, room };
  return bytes > room * NEAR ? { bytes, room, state: bytes > room ? "full" : "near" } : null;
}

/** Why the journal of the unit at `dir` takes no more lines, or null. */
export async function journalFull(dir) {
  const file = path.join(dir, JOURNAL_RELATIVE_PATH);
  const size = await stat(file).then((there) => (there.isFile() ? there.size : 0), () => 0);
  return size > UNCOUNTED && size > mostWorked(openIn(file)) ? JOURNAL_FULL : null;
}

/** What `putLine` is asked for a line of `event`: why a journal does not take it, `"full"`, or `"held"` when it is added only while the ledger is, which it is not. */
const asked = (file, line, event, takes, isHeld) => {
  const bytes = Buffer.byteLength(line);
  return (fd, size) => {
    if (!isHeld && (bytes > MOST_UNHELD || size > HELD_FROM)) return "held";
    return takes({ event, after: size + bytes, open: () => openIn(file, fd) }) || "full";
  };
};

/**
 * Add `event`'s line to the journal of the unit at `dir`: null once it is
 * there, `"full"` when the journal does not take it (`takes`), and it throws
 * when it cannot be written.
 *
 * Far from the end of a journal a short line is added as it comes. Near it, and
 * for a long one wherever it is, the ledger is held: nothing is reserved or
 * added between what is counted and the line, whichever process does, and no
 * two long lines are written together. `held` is its lock, for who has it.
 * `last` is done at once with the line, and may throw.
 */
export async function addLine(dir, event, { takes = takesLine, held = null, last, now = Date.now } = {}) {
  const file = path.join(dir, JOURNAL_RELATIVE_PATH);
  let line = journalLine(event);
  await mkdir(path.dirname(file), { recursive: true });
  const put = (lock) => putLine(file, line, asked(file, line, event, takes, lock !== null), {
    last: () => {
      if (lock) stillHeld(lock);
      last?.();
    },
  });
  const why = put(held);
  if (why !== "held") return why;
  return underLedgerLock(dir, now, (lock) => {
    // It may have waited while the journal was set aside: its line is of the one there now, and its id says so.
    event.id = `evt_${ulid()}`;
    line = journalLine(event);
    return put(lock);
  });
}

/**
 * The same, for who cannot wait and so holds no ledger: it takes what a
 * person's decision does. For the one line a unit has of what was spent before
 * its ledger (older-spend.mjs), and no other.
 */
export function addLineNow(dir, event) {
  const file = path.join(dir, JOURNAL_RELATIVE_PATH);
  const line = journalLine(event);
  return putLine(file, line, asked(file, line, event, ({ after, open }) => after <= UNCOUNTED || after <= mostDecided(open()), true));
}

/**
 * The same, for a journal that is no ledger, a channel's or a series' own: it
 * has no reservation and no decision in it, and what is kept of any at its end
 * is more than those who add to it at one time can take.
 */
export const addApart = (file, event, flags) => {
  const line = journalLine(event);
  return putLine(file, line, asked(file, line, event, takesLine, true), { flags });
};

/**
 * Append one event to an episode's journal.
 *
 * One line by one call of the system (`addLine`): concurrent writers
 * interleave whole records rather than corrupting each other, which is the
 * property that makes JSONL worth using here.
 *
 * Two different faults, deliberately reported two different ways.
 *
 * A malformed event THROWS. The caller built something invalid — an unknown
 * type or actor, a missing episode field, an execution event without the ids
 * replay needs — and that is a code bug: deterministic, identical on retry,
 * and fixable only by changing the caller. Reporting it as a failed write
 * would dress a bug as a full disk and invite retrying it forever.
 *
 * A failed WRITE returns null. This is the promise that has always been here
 * and still holds: a stage that ran must not be reported as failed because its
 * bookkeeping could not be written. The return value says whether the record
 * landed, and every execution caller checks it. So it is null for a line that a
 * journal near its end does not take; `takes` says which, `takesLine` by default.
 * `told` is given why, before that null: `"full"`, `"busy"` when another holds
 * the unit's ledger and the same may be asked again, or `"failed"`.
 */
export async function appendJournalEvent(episodeDir, input, { told, ...options } = {}) {
  // Not wrapped: see above. A malformed event is the caller's bug to fix.
  const event = buildJournalEvent(input);
  let why;
  try {
    why = await addLine(episodeDir, event, options);
  } catch (error) {
    why = error instanceof LedgerBusy ? "busy" : "failed";
  }
  if (why === null) return event;
  told?.(why);
  return null;
}

/**
 * Read an episode's journal, newest last.
 *
 * A malformed line is skipped rather than failing the read: the journal is
 * append-only evidence, and one bad record must not hide the rest.
 */
export function parseJournal(contents, { type, limit, strict = false } = {}) {
  const events = [];
  const lines = contents.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      // Lenient by default: the journal is a narrative, and one bad record must
      // not hide the rest. Strict for callers deriving state from it, where a
      // skipped line is a silently forgotten attempt rather than a missing note.
      if (strict) {
        throw new Error(`Malformed journal record at line ${i + 1}`);
      }
      continue;
    }
    if (type && event.type !== type) continue;
    events.push(event);
  }
  return typeof limit === "number" && limit >= 0 ? events.slice(-limit) : events;
}
