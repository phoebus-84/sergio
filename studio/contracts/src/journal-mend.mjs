// ---------------------------------------------------------------------------
// One journal of two copies merged
// ---------------------------------------------------------------------------
// A journal that took the place of one, merged with another copy's, is held until
// a person sets it aside (ADR-0142). Here is what that does and the change of a
// full one does not: in which order the lines are, which stages begin again, and
// what is stale by that. The rest is journal-aside.mjs, which asks for this in
// one place, and is whole without it.
//
// A merged file does not say which copy's line came first, and two orders can be
// told of it: that of the ids, which is when each line was written, and that of the
// file, one copy's work after the other's. The new journal has the first. A stage
// of which the two do not say the same, or of which either tells no one story, begins again:
// nothing of it is accepted, and so no stage is freer than either has it.
// ---------------------------------------------------------------------------

import { CARRIED_FROM, SET_ASIDE, buildJournalEvent } from "./journal.mjs";
import { governingReview } from "./gate-review.mjs";
import { deriveTakes } from "./takes.mjs";
import { PIECE, endOf, linesOf, parsed, tell, textAt } from "./journal-held.mjs";

/** The most that is carried of one: it holds what each of its copies was paid for, and waits for nothing else. */
const MOST_OF_MERGED = (CARRIED_FROM.most / 16) * 15;

/** What is done otherwise with the merged journal open at `handle`; `first` is what its first lines say. */
export async function mendOf(handle, size, first, tick) {
  const places = await arranged(handle, size, first, tick);
  return { most: MOST_OF_MERGED, lines: () => placed(handle, places, tick), beginAgain, outrun };
}

/** Each line where it is in `places`, in their order; the file is read by pieces, of which the last few are held: the lines of two copies take turns. */
async function* placed(handle, places, tick) {
  const pieces = new Map();
  const pieceOf = async (n) => {
    const held = pieces.get(n);
    if (held) return held;
    const bytes = Buffer.allocUnsafe(PIECE), { bytesRead } = await handle.read(bytes, 0, PIECE, n * PIECE);
    if (pieces.size === 4) pieces.delete(pieces.keys().next().value);
    pieces.set(n, bytes.subarray(0, bytesRead));
    await tick();
    return pieces.get(n);
  };
  for (const place of places) {
    const n = Math.floor(place.from / PIECE), at = place.from - n * PIECE, size = place.to - place.from;
    yield { ...place, text: at + size > PIECE ? await textAt(handle, place) : (await pieceOf(n)).toString("utf-8", at, at + size) };
  }
}

/** Where each line is, in the order of their ids; one with none stays after the one it follows. `rank` is its turn in the order of the file. */
async function arranged(handle, size, first, tick) {
  const places = [];
  let after = "";
  for await (const line of linesOf(handle, size, tick)) {
    const { id, type } = parsed(line);
    if (typeof id === "string" && /^evt_[0-9A-Z]{26}$/.test(id)) after = id;
    if (type !== SET_ASIDE) places.push({ from: line.from, to: line.to, number: line.number, after, isMoney: String(type).startsWith("spend-"), isBack: first.left.has(endOf(String(id))) });
  }
  // One that a copy had left behind is of before they parted: in the file it is back after that copy's own, and its turn is where it was.
  const back = places.filter(({ isBack }) => isBack).sort(byId);
  let rank = 0, next = 0;
  for (const place of places) {
    if (place.isBack) continue;
    while (next < back.length && back[next].after < place.after) back[next++].rank = rank++;
    place.rank = rank++;
  }
  while (next < back.length) back[next++].rank = rank++;
  return asWritten(places);
}
const byId = (a, b) => (a.after < b.after ? -1 : a.after > b.after ? 1 : a.from - b.from);

/** In the order of their ids; but those of money among themselves as they stand, so that what was spent reads the same before and after. */
function asWritten(places) {
  const money = places.filter(({ isMoney }) => isMoney)[Symbol.iterator]();
  return places.sort(byId).map((place) => (place.isMoney ? money.next().value : place));
}

/** What one order of a stage's lines says of it to one judge, as a text; null where it tells no one story. */
function toldBy(held, id, now, which, by) {
  const stage = held.stages.get(id), turn = (place) => held.lines[place][by], people = held.judges[which], episode = held.unit;
  const inTurn = (some) => some.sort((a, b) => turn(a) - turn(b));
  const last = (some) => some.reduce((found, place) => Math.max(found, turn(place)), -1);
  const attempts = [...stage.attempts.values()];
  const ran = inTurn(attempts.flatMap(({ lines }) => lines)), state = tell(held, ran, id, now, which);
  if (state === null) return null;
  const places = inTurn([...ran, ...[...stage.reviews, ...stage.choices].map(({ place }) => place)]), events = places.map((place) => held.lines[place].event);
  const { selected, undecided } = deriveTakes(events, [id], { people, episode }).get(id);
  const governs = governingReview(events, id, { people, episode }).event, success = state.attempts.findLastIndex(({ outcome }) => outcome === "success"), latest = state.attempts.at(-1);
  const counts = stage.reviews.filter((one) => one.isApproved && (!one.isHuman || one.provenTo[which])), signed = counts.filter(({ isHuman }) => isHuman);
  const approved = last(counts.map(({ place }) => place)), marked = last(held.marked.filter(({ affected }) => affected.includes(id)).map(({ place }) => place));
  const done = success < 0 ? -1 : turn(stage.attempts.get(state.attempts[success].leaseId).ended);
  const isAnswered = ({ place, at, isHuman }) => (isHuman ? signed.some((one) => turn(one.place) > turn(place) && one.at > at) : approved > turn(place));
  const finished = last(attempts.flatMap(({ ends }) => ends.map(({ place }) => place)).filter((place) => held.lines[place].event.type === "stage-completed"));
  const approval = governs?.type === "approval-granted" && governs.data.decision === "approved" ? places[events.indexOf(governs)] : null;
  // Who approved for the agent may not have had what a person sent back before them, in the other copy: it does not stand over that.
  const sentBack = stage.reviews.filter((one) => one.isRejected && !isAnswered(one));
  if (approval !== null && stage.reviews.some(({ place, isHuman }) => place === approval && !isHuman) && sentBack.some(({ place, isHuman }) => isHuman && turn(place) > finished)) return null;
  return JSON.stringify([
    state.status, latest && [latest.leaseId, latest.outcome], state.attempts[success]?.leaseId,
    state.attempts.slice(success + 1).filter(({ outcome }) => outcome !== "released").map(({ leaseId }) => leaseId).sort(),
    selected && [selected.attemptNumber, selected.leaseId, selected.origin, selected.locked, selected.verified, selected.unsure], undecided && [...undecided].sort(),
    // Of two approvals each is of its own files; of two that are none, either holds the stage.
    approval ?? governs?.data.decision,
    sentBack.map(({ place }) => place),
    marked > Math.max(finished, approved),
    latest?.outcome === undefined && latest && marked > turn(stage.attempts.get(latest.leaseId).lines[0]),
    last(held.pairings.filter(({ stage: of }) => of === stage).map(({ place }) => place)) > approved,
    stage.grants.filter((place) => turn(place) > done),
  ]);
}

/**
 * The stages that begin again, with nothing accepted: those whose lines tell no one
 * story, as two copies at work at once leave them, and those of which the two
 * orders do not say the same to everyone. What was sent back stays sent
 * back, its tries since it was last done, in either order, stay tries, one after
 * another as they began, and every take is in the journal that is kept. A claim
 * that somebody is at is over, and is one of them. A stage that
 * began again in a merge before does so in each, with all its tries.
 */
function beginAgain(held, now) {
  for (const [id, stage] of held.stages) {
    // One that began again before has what it had then in no order of these lines: another copy may have brought it back.
    const isOnceMore = held.first?.stages[id]?.again === true;
    stage.isBroken ||= isOnceMore || held.judges.some((_, which) => {
      const said = toldBy(held, id, now, which, "seq");
      return said === null || said !== toldBy(held, id, now, which, "rank");
    });
    if (!stage.isBroken) continue;
    const attempts = [...stage.attempts.values()], isDone = ({ ends }) => ends.some(({ outcome }) => outcome === "success");
    const done = ["seq", "rank"].map((by) => [by, attempts.filter(isDone).reduce((last, { ends }) => Math.max(last, held.lines[ends.at(-1).place][by]), -1)]);
    const isSince = ({ lines: [leased] }) => isOnceMore || done.some(([by, last]) => held.lines[leased][by] > last);
    const tries = attempts.filter((one) => !isDone(one) && isSince(one) && (one.ends.length === 0 || one.ends.some(({ outcome }) => outcome !== "released")));
    for (const attempt of tries) {
      if (attempt.ends.length === 0 && attempt.expiresAt > now.getTime()) end(held, id, attempt, now);
      const [leased, ...more] = attempt.lines, ended = attempt.ends.find(({ outcome }) => outcome !== "released")?.place;
      const started = more.find((place) => held.lines[place].event.type === "stage-started");
      attempt.lines = [leased, ...[started, ended].filter((place) => place !== undefined)];
      attempt.lines.forEach((place, i) => { held.lines[place].seq = held.lines[leased].seq + i / 4; });
    }
    const said = tries.flatMap(({ lines }) => lines);
    if (tell(held, said, id, now) !== null) for (const attempt of tries) stage.stands.add(attempt);
    stage.said = new Set([...stage.stands].flatMap(({ lines }) => lines));
  }
}

/** End a claim that is open, as the engine does: what it would have been once it lapsed, and whoever holds it can complete it no more. */
function end(held, stageId, attempt, now) {
  const [channel, series, episode] = held.unit.split("/");
  const event = buildJournalEvent({ type: "stage-failed", actor: "runtime", episode: { channel, series, episode }, at: now.toISOString(), data: {
    stageId, leaseId: attempt.leaseId, attemptNumber: attempt.number, retryable: true, error: "Two copies that were merged were both at work on this stage, or it cannot be told which was last: it begins again, and this claim is over",
  } });
  const place = held.lines.push({ text: JSON.stringify(event), id: event.id, event }) - 1;
  attempt.lines.push(place);
  attempt.ends.push({ place, outcome: "failure" });
  attempt.outcome = "failure";
}

/**
 * Of each stage that begins again, those that were done on what it had made: they
 * are stale from then on, as they are when it gives something else, which nothing
 * would tell once it has no take. By the unit's pipeline, which `after` knows;
 * where it does not, every other that was ever done.
 */
async function outrun(held, after) {
  const again = [...held.stages].filter(([, { isRun, isBroken }]) => isRun && isBroken).map(([id]) => id);
  const done = [...held.stages].filter(([, { isRun, isBroken, attempts }]) => isRun && !isBroken && [...attempts.values()].some(({ outcome }) => outcome === "success")).map(([id]) => id);
  const found = [];
  for (const trigger of again) {
    const known = await after([trigger]);
    const stages = done.filter((id) => known === null || known.includes(id));
    if (stages.length > 0) found.push({ trigger, stages });
  }
  return found;
}
