// ---------------------------------------------------------------------------
// A spec a person sent back holds the building of its episode (ADR-0107)
// ---------------------------------------------------------------------------
// The one rule: a rejection signed by a person holds the episode until an
// approval signed by a person, later than it. Nothing else ends it: not an
// edit of the spec, a request, the agent's approval, what the unit's pipeline
// asks of a spec today, nor another name for the episode's folder.
//
// `personsRejection` is that rule, over a journal's lines. Whoever says that
// an episode is held asks it: the runtime (the status, the stages, what a
// tool answers), and the functions that build (@studio/episode), which call
// `requireNotSentBack` before they write, so that no tool or stage goes past.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import path from "node:path";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "./journal.mjs";
import { verifyReceipt } from "./receipt.mjs";

/** The code of every refusal by a spec sent back. */
export const SPEC_SENT_BACK = "spec-sent-back";
/** The stage whose decision holds, and frees. */
export const SPEC_STAGE = "spec";

/** The last year a decision's time is taken from: later than it is no clock's. */
const NO_CLOCK = Date.UTC(9000, 0);

/** When a decision says it was made, in milliseconds; null when it says no time a clock gives. */
export function decidedAtMs(decision) {
  const ms = typeof decision?.at === "string" ? Date.parse(decision.at) : NaN;
  return Number.isFinite(ms) && ms < NO_CLOCK ? ms : null;
}

const byPerson = (event) => (event.data.origin ?? (event.actor === "human" ? "human" : "agent")) === "human" && typeof event.data.signature === "string";

/**
 * The person's rejection of the spec that stands, as its record, or null.
 *
 * Read by when each decision was signed, not by its line's place, so that a
 * line moved or put again changes nothing. Strict of what frees and not of
 * what holds: an approval counts only for `unit` ("channel/series/episode"),
 * and, where the caller holds the operator's `key`, only when its signature
 * verifies; a rejection in this journal counts whatever name it was signed
 * for, since an episode renamed is the one that was sent back.
 */
export function personsRejection(events, { unit, key = null }) {
  const decisions = events.flatMap((event, line) => {
    const data = event?.data;
    if (data?.stageId !== SPEC_STAGE || !byPerson(event)) return [];
    // By what was signed: a rejection whose line was given another type is one still.
    if (data.decision === "rejected") return [{ data, line, at: decidedAtMs(data) }];
    const holds = data.decision === "approved" && event.type === "approval-granted" && data.episode === unit && decidedAtMs(data) !== null && (!key || verifyReceipt(data, key));
    return holds ? [{ data, line, at: decidedAtMs(data) }] : [];
  });
  // One made in the same instant, or that says no time, is told by its line alone.
  const later = (a, b) => (a.at === null || b.at === null || a.at === b.at ? a.line > b.line : a.at > b.at);
  const last = (some) => some.reduce((found, one) => (!found || later(one, found) ? one : found), null);
  const rejection = last(decisions.filter(({ data }) => data.decision === "rejected"));
  const approval = last(decisions.filter(({ data }) => data.decision === "approved"));
  return rejection && !(approval && later(approval, rejection)) ? rejection.data : null;
}

/** The day a rejection was signed, for a sentence; empty when it says none. */
const dayOf = (rejection) => (decidedAtMs(rejection) === null ? "" : ` on ${rejection.at.slice(0, 10)}`);
const MOST_QUOTED = 300;

/** What is held, why, and how a person frees it from where they are: a sentence to show. */
export function sentBackMessage(unit, rejection) {
  const note = typeof rejection.note === "string" ? rejection.note.trim() : "";
  const quoted = note.length > MOST_QUOTED ? `${note.slice(0, MOST_QUOTED)}…` : note;
  const [channel, series, episode] = unit.split("/").map(encodeURIComponent);
  return `a person sent the spec of ${unit} back${dayOf(rejection)}${quoted ? ` ("${quoted}")` : ""}, so nothing is built from it: ` +
    "its timeline, its layout sheet and its render are held until a person approves it. " +
    "Rewriting episode-spec.json does not free them, nor does Sergio asking for its review again. " +
    `To approve it as it is then: \`vpr approve ${unit} ${SPEC_STAGE}\`, or, from an application, ` +
    `\`POST /api/channels/${channel}/series/${series}/episodes/${episode}/stages/${SPEC_STAGE}/approve\` with the operator's key. ` +
    "What was built before stays as it is";
}

/** Refused before anything was written: a person sent the episode's spec back. */
export class SpecSentBackError extends Error {
  constructor(unit, rejection) {
    super(sentBackMessage(unit, rejection));
    this.name = "SpecSentBackError";
    this.code = SPEC_SENT_BACK;
    this.unit = unit;
    this.rejection = rejection;
  }
}

/** Whether `error` is that refusal, whichever copy of this module made it. */
export const isSpecSentBack = (error) => error instanceof Error && error.code === SPEC_SENT_BACK && typeof error.unit === "string" && Boolean(error.rejection);

/** A unit's journal, a line that cannot be read passed over: a person's refusal is not lost to a damaged line beside it. */
export function journalLines(episodeDir) {
  try {
    return parseJournal(readFileSync(path.join(episodeDir, JOURNAL_RELATIVE_PATH), "utf-8"));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/** Throws SpecSentBackError when a person's rejection of the episode's spec stands. With no key: what builds holds none. */
export function requireNotSentBack(episodeDir, { channel, series, episode }) {
  const unit = `${channel}/${series}/${episode}`;
  const rejection = personsRejection(journalLines(episodeDir), { unit });
  if (rejection) throw new SpecSentBackError(unit, rejection);
}
