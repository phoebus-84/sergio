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

import path from "node:path";
import { byKeyAlone, whoseDecision } from "./by-key.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "./journal.mjs";
import { peopleOf } from "./people.mjs";
import { readRegularFileSync } from "./regular-file.mjs";
import { whereUnitIs } from "./unit-outputs.mjs";

/** The code of every refusal by a spec sent back. */
export const SPEC_SENT_BACK = "spec-sent-back";
/** The stage whose decision holds, and frees. */
export const SPEC_STAGE = "spec";

/**
 * The first instant no clock is at. A decision dated there or past it, or at
 * no time that can be read, is after every dated one, and those are told among
 * themselves by their lines: a rejection so dated holds, and an approval made
 * after it, dated there by `decisionTime`, ends it as any does.
 */
const NO_CLOCK = Date.UTC(9000, 0);

/** When a decision says it was made, in milliseconds; null when it says no time a clock gives. */
export function decidedAtMs(decision) {
  const ms = typeof decision?.at === "string" ? Date.parse(decision.at) : NaN;
  return Number.isFinite(ms) && ms < NO_CLOCK ? ms : null;
}

/** Each decision on the spec signed as a person's, by what was signed, with its line; requests are none. In a `shared` channel a rejection that lost its signature is one too: it holds until a person clears it. */
const personsDecisions = (events, shared = false) => events.flatMap((event, line) => {
  const data = event?.data;
  if (data?.stageId !== SPEC_STAGE || (typeof data.signature !== "string" && !(shared && data.decision === "rejected"))) return [];
  if ((data.origin ?? (event.actor === "human" ? "human" : "agent")) !== "human") return [];
  // A rejection whose line was given another type is one still; an approval's line has to say so too.
  if (data.decision !== "rejected" && !(data.decision === "approved" && event.type === "approval-granted")) return [];
  return [{ data, line, at: decidedAtMs(data) ?? NO_CLOCK }];
});
const later = (a, b) => (a.at === b.at ? a.line > b.line : a.at > b.at);
const last = (some) => some.reduce((found, one) => (!found || later(one, found) ? one : found), null);

/**
 * When a person's decision on the spec, made now, is dated: now, or just
 * after the latest one in the journal, whichever is later. Decisions are told
 * by when they were signed, so one made on a clock put back since would
 * otherwise be read as older than what it answers, and say nothing. `shared`,
 * as the channel's people say (people.mjs).
 */
export function decisionTime(events, now = Date.now(), { shared = false } = {}) {
  const latest = last(personsDecisions(events, shared));
  return new Date(latest && latest.at >= now ? Math.min(latest.at + 1, NO_CLOCK) : now).toISOString();
}

/**
 * The person's rejection of the spec that stands, as its record, or null.
 *
 * Read by when each decision was signed, not by its line's place, so that a
 * line moved or put again changes nothing. Strict of what frees and not of
 * what holds: an approval counts only for `unit` ("channel/series/episode"),
 * and only when it is of whoever decides in the channel (`people`, people.mjs;
 * or the operator's `key` alone), where the caller can tell; a rejection in this journal counts whatever name it was signed
 * for, since an episode renamed is the one that was sent back.
 */
export function personsRejection(events, { unit, key = null, people = byKeyAlone(key) }) {
  return standing(events, { unit, people })?.rejection ?? null;
}

/** That rejection, and the approval after it that does not count here, if there is one: whose name it has, or that it does not verify. */
function standing(events, { unit, people }) {
  const decisions = personsDecisions(events, people.shared);
  // Null: this reader cannot tell, and takes it at its word.
  const refused = (data) => people.standingOf(data).permits === false;
  const counts = ({ data }) => data.episode === unit && !refused(data);
  const approvals = decisions.filter(({ data }) => data.decision === "approved");
  const rejection = last(decisions.filter(({ data }) => data.decision === "rejected"));
  const approval = last(approvals.filter(counts));
  if (!rejection || (approval && later(approval, rejection))) return null;
  const lapsed = last(approvals.filter((one) => later(one, rejection)))?.data ?? null;
  const who = people.shared ? people.standingOf(rejection.data) : null;
  return {
    rejection: rejection.data, who,
    lapsed: lapsed && (refused(lapsed) ? { why: "unverified", who: people.shared ? people.standingOf(lapsed) : null } : { why: "renamed", as: String(lapsed.episode) }),
  };
}

/** The day a rejection was signed, for a sentence; empty when it says none. */
const dayOf = (rejection) => (decidedAtMs(rejection) === null ? "" : ` on ${rejection.at.slice(0, 10)}`);
const MOST_QUOTED = 300;
const shortened = (text) => (text.length > MOST_QUOTED ? `${text.slice(0, MOST_QUOTED)}…` : text);

/** What is held, why, and how a person frees it from where they are: a sentence to show. */
function messageOf(unit, { rejection, who, lapsed }) {
  const quoted = typeof rejection.note === "string" ? shortened(rejection.note.trim()) : "";
  const [channel, series, episode] = unit.split("/").map(encodeURIComponent);
  // Its spec names the episode it is of, and one that names another is not finished: a decision on it is refused.
  const isRenamed = lapsed?.why === "renamed" || (typeof rejection.episode === "string" && rejection.episode !== unit);
  return `a person sent the spec of ${unit} back${dayOf(rejection)}${quoted ? ` ("${quoted}")` : ""}, so nothing is built from it: ` +
    "its timeline, its layout sheet and its render are held until a person approves it. " +
    (lapsed?.why === "renamed" ? `It was approved since as ${shortened(lapsed.as)}: that approval is of another name, so a person has to approve it again under this one. ` : "") +
    (who && !who.permits ? `That decision is ${whoseDecision(who)}: it holds all the same until a person of this channel approves the spec. ` : "") +
    (lapsed?.why === "unverified" && lapsed.who ? `There is an approval since that is ${whoseDecision(lapsed.who)}, so it does not count here. ` : "") +
    (lapsed?.why === "unverified" && !lapsed.who ? "There is an approval since whose signature does not verify: the operator's key may have been replaced since it was given, and a person then has to approve it again. " : "") +
    "Rewriting episode-spec.json does not free them, nor does Sergio asking for its review again. " +
    (isRenamed ? `The episode was given another name since: \`episodeRef\` in episode-spec.json has to name ${unit} first, and until it does a decision on it is refused. ` : "") +
    `To approve it as it is then: \`vpr approve ${unit} ${SPEC_STAGE}\`, or, from an application, ` +
    `\`POST /api/channels/${channel}/series/${series}/episodes/${episode}/stages/${SPEC_STAGE}/approve\` with the operator's key. ` +
    "What was built before stays as it is";
}

/** The person's rejection that stands and what is said of it, or null: `personsRejection` with its sentence, and why an approval given since does not count (`lapsed`), which the sentence says too, with whose it is in a shared channel. */
export function sentBack(events, { unit, key = null, people = byKeyAlone(key) }) {
  const found = standing(events, { unit, people });
  if (!found) return null;
  const { who: _who, ...lapsed } = found.lapsed ?? {};
  return { rejection: found.rejection, ...(found.lapsed ? { lapsed } : {}), message: messageOf(unit, found) };
}

/** Refused before anything was written: a person sent the episode's spec back. */
export class SpecSentBackError extends Error {
  constructor(unit, { rejection, message }) {
    super(message);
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
    return parseJournal(readRegularFileSync(path.join(episodeDir, JOURNAL_RELATIVE_PATH)).toString("utf-8"));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/** Throws SpecSentBackError when a person's rejection of the episode's spec stands. With no key: what builds holds none, and goes by the channel's list where it is shared. */
export function requireNotSentBack(episodeDir, { channel, series, episode }) {
  const unit = `${channel}/${series}/${episode}`;
  const found = sentBack(journalLines(episodeDir), { unit, people: peopleOf(whereUnitIs(episodeDir).root, channel) });
  if (found) throw new SpecSentBackError(unit, found);
}
