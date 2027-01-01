// ---------------------------------------------------------------------------
// The jobs of a 3D set, a film's and a place's (ADR-0137, ADR-0138)
// ---------------------------------------------------------------------------
// A step of a set is work at a provider that outlives whoever asked for it. Its
// note says who began it, on which reservation of whose ledger, and the very
// request, named (Idempotency-Key), before the request leaves. So whatever stops
// the process after, the same request is sent again under the same name and the
// same reservation, and never another. A set of a channel's or a series' place
// has one job at a time, whichever episode asks; a film's has one for each step.
//
// The note is the engine's own record (`place-jobs`, engine-records.mjs), in the
// folder of the level and out of the set. Who may take a job up is read from the
// ledgers and not from the note's word: it is whoever's ledger has the reservation.
//
// A note goes by its own mark alone (`over`), written once the job's files are
// kept or the job has ended, and after its reservation is closed; what the set's
// files say of the job is no reason.
//
// Beside it is what this machine knows of the set's jobs, which outlives each
// (`SetKnown`, and a file for each reservation a request may have left on): which names the
// provider answered with a job, how many jobs of a step ended with nothing made
// and how many times it was made. Money is given back by what is written there
// and by nothing that is missing: a ledger may come from another machine, and a
// note may be taken away by hand.
// ---------------------------------------------------------------------------

import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ownerLabel, type Owner } from "@studio/cast";
import type { AtlasEstimate, AtlasTask } from "@av/worldlabs-atlas";
import { budgetLedgerDir, readBudget, reservationIn, toMicros } from "@studio/contracts/src/budget.mjs";
import { atTheDoors, isRefusal } from "@studio/contracts/src/doors.mjs";
import { FilesBusyError, withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { realPathOf } from "@studio/contracts/src/file-place.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { placeAsked, putFile, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import { SELF, episodePath, filmSetJobPath, isSetStep, placeJobPath } from "@studio/contracts/src/layout.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { closeOver } from "./spend.js";
import { readCheckedFile } from "./trust-guards.js";

/** Who asks for a step, and pays it: an episode; or a film, as the unit it is (`_` for its series and its episode). */
export interface AskingEpisode { channel: string; series: string; episode: string }

/** A set, as far as its job goes: of a place of a channel or of a series; or a step of a film's (`step`), each of which has a job of its own. */
export interface PlaceSetAt {
  libraryRoot: string;
  /** Whose place it is, and the folder of that channel or series. */
  owner: Owner;
  levelDir: string;
  location: string;
  set: string;
  /** Level-relative, as it is shown. */
  shown: string;
  step?: string;
}

export interface PlaceJob {
  version: 1;
  step: string;
  task: AtlasTask;
  /** What was asked, as its hash: a call for something else must not collect this job as its own. */
  asked: string;
  by: AskingEpisode;
  /** Its reservation, on the ledger of the episode that began it, and what that says it is for. */
  reserveId: string;
  purpose: string;
  price: AtlasEstimate;
  /** The name of this piece of work at the provider, and the request itself, by its hash: sent again, it is sent as it was. */
  key: string;
  requestSha256: string;
  startedAt: string;
  /** The mark of the machine that noted it (`SetKnown`); none in a note of before it was said. */
  mark?: string;
  /** How many times the step had been made here when the call that noted it looked: made since, it was made without this job. */
  madeBefore: number;
  /** Null until the provider said it has the job. */
  operationId: string | null;
  /** Written when nothing is waited for any more: its files are kept, or it ended without any. `spent`: whether its money stays spent. */
  over: null | { spent: boolean; /** How it was closed, when nobody saw it end: said with its money on the ledger. */ closed?: string };
}

/** Whether two notes are of one job: one asking of it, on one reservation. */
const isSame = (a: PlaceJob, b: Pick<PlaceJob, "key" | "reserveId">): boolean => a.key === b.key && a.reserveId === b.reserveId;

const OWN = { own: "place-jobs" } as const;
const LONGEST_NOTE = 256 * 1024;
/** A request names its pictures and its frames by their ids and holds none, and has a camera for every view. */
const LONGEST_REQUEST = 32 * 1024 * 1024;
export const labelOf = ({ channel, series, episode }: AskingEpisode): string => (series === SELF ? channel : `${channel}/${series}/${episode}`);

/** Throw unless every name from the folder of a level down to `target` is itself there or not there: no link is followed below a level (ADR-0133). */
export function heldBelow(levelDir: string, target: string): string {
  let at = levelDir;
  for (const name of relative(levelDir, target).split(sep)) {
    if (name === "..") throw new Error(`${target} is not in ${levelDir}`);
    at = join(at, name);
    const entry = lstatSync(at, { throwIfNoEntry: false });
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new NotOne(`${relative(levelDir, at).split(sep).join("/")} is a symbolic link: nothing of a place's set is read or written through one`);
  }
  return target;
}

const levelOf = ([channel, series]: Owner) => ({ channel, ...(series === undefined ? {} : { series }) });
const slotOf = (at: PlaceSetAt): string => (at.step === undefined ? placeJobPath(at.libraryRoot, levelOf(at.owner), at.location, at.set) : filmSetJobPath(at.libraryRoot, at.owner[0], at.location, at.set, at.step));
const noteAt = (at: PlaceSetAt): string => heldBelow(at.levelDir, slotOf(at));
/** What is kept beside a note, by a name that no set and no step has; in a folder of such a name, what there may be many of. */
const besideAt = (at: PlaceSetAt, what: string): string => heldBelow(at.levelDir, slotOf(at).replace(/\.json$/, () => `.${what}.json`));
/** The request of a job, which whoever lists the notes does not read: it may be long. By its reservation, so that no other job's is written over it. */
const requestAt = (at: PlaceSetAt, { reserveId }: Pick<PlaceJob, "reserveId">): string => besideAt(at, `request-${sha256(reserveId).slice(0, 12)}`);
/** What this machine knows of the jobs. */
const knownAt = (at: PlaceSetAt): string => besideAt(at, "record");
/** That a request may have left on a reservation: a file of its own, made once just before one does and never written again, so that no writing of anything else loses it. */
const sentAt = (at: PlaceSetAt, reserveId: string): string => besideAt(at, `sent/${sha256(reserveId).slice(0, 32)}`);
const readAt = async (at: PlaceSetAt, file: string, maxBytes: number): Promise<string> => (await readCheckedFile(realpathSync(at.levelDir), realpathSync(file), { maxBytes })).toString("utf-8");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** What is at a name was read and is not what it should be, or is no file to read at all: no failure of the moment. A person may let it go. */
export class NotOne extends Error {}
/**
 * Whether what is at `file` is no note, or the disk only failed to give it now: no
 * regular file, one that is too long, and a text that is none are the first.
 */
function isNotOne(file: string, error: unknown, maxBytes: number): boolean {
  if (error instanceof SyntaxError) return true;
  try {
    const there = lstatSync(file);
    return !there.isFile() || there.size > maxBytes;
  } catch {
    return false;
  }
}
const notNow = (at: PlaceSetAt, said: string, error: unknown): Error =>
  new Error(`${said} of ${nameOf(at)} could not be read now: ${error instanceof Error ? error.message : String(error)}. Nothing was changed or asked for: try again`);

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The job a set has; null when it has none. Throws for a note that cannot be read: whether something was asked for is then not known. */
export async function placeJob(at: PlaceSetAt): Promise<PlaceJob | null> {
  const file = noteAt(at);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const said = relative(at.levelDir, file).split(sep).join("/");
  let job: PlaceJob;
  try {
    job = JSON.parse(await readAt(at, file, LONGEST_NOTE)) as PlaceJob;
  } catch (error) {
    if (!isNotOne(file, error, LONGEST_NOTE)) throw notNow(at, `the note of the job (${said})`, error);
    throw new NotOne(`the note of the job of ${nameOf(at)} (${said}, in ${ownerLabel(at.owner)}) cannot be read, so whether a job is under way is not known: nothing was asked for. A person looks at the provider's own list of jobs, and then lets the set go (pva_location_sets { cancel: { …, free: true } }): what was set aside for the job stays counted on the ledger of whoever asked for it, and its step may be paid a second time (${error instanceof Error ? error.message : String(error)})`);
  }
  const { by, price } = isObject(job) ? job : ({} as PlaceJob);
  const whole = isObject(job) && job.version === 1 && [job.step, job.task, job.asked, job.reserveId, job.purpose, job.key, job.requestSha256, job.startedAt].every(isText) && isObject(price) && Number.isSafeInteger(job.madeBefore)
    && isObject(by) && [by.channel, by.series, by.episode].every(isText) && (job.operationId === null || isText(job.operationId))
    && (job.over === null || (isObject(job.over) && typeof job.over.spent === "boolean"));
  if (!whole) throw new NotOne(`the note of the job of ${nameOf(at)} (${said}, in ${ownerLabel(at.owner)}) is not one this version of Sergio reads: nothing was asked for. A person lets the set go (pva_location_sets { cancel: { …, free: true } }) once they looked at the provider's own list of jobs`);
  return job;
}

/** The request a job was begun with, as it was sent; throws when it is not there as it was. */
export async function requestOf(at: PlaceSetAt, job: PlaceJob): Promise<Record<string, unknown>> {
  // One noted before each had its own was beside the note by one name.
  const text = await readAt(at, requestAt(at, job), LONGEST_REQUEST).catch(() => readAt(at, besideAt(at, "request"), LONGEST_REQUEST)).catch(() => null);
  if (text === null || sha256(text) !== job.requestSha256) {
    throw new Error(`the request of the job ${job.step} of ${nameOf(at)}, begun ${job.startedAt}, is not there as it was sent, so it cannot be sent again: nothing was asked for. Look at the project's jobs at the provider, and then give this one up`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

export const nameOf = (at: PlaceSetAt): string => (at.step === undefined ? `${at.shown} of ${ownerLabel(at.owner)}` : at.shown);

/** A set, or a step of a film's, by where its level really is in the library: one place, by whichever of a channel's names it is asked for. */
export const idOf = (at: PlaceSetAt): string => `${relative(realpathSync(at.libraryRoot), realpathSync(at.levelDir)).split(sep).join("/")}/${at.shown}${at.step === undefined ? "" : `/${at.step}`}`;

/** The note there now, read at once with what is then done: null for none; throws for one that is not read. */
function noteNow(at: PlaceSetAt): Pick<PlaceJob, "key" | "reserveId"> | null {
  const file = noteAt(at);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const { key, reserveId } = JSON.parse(readRegularFileSync(file, { maxBytes: LONGEST_NOTE }).toString("utf-8")) as PlaceJob;
  return { key, reserveId };
}

/** The writers of a set's note, for work that takes a while: only while the level is the folder it was, and the note the one it is of. */
export function notesOf(at: PlaceSetAt): {
  ask(): Promise<void>;
  /** Note a job before its request leaves; in place of `before`, the one it goes on with, and of no other. `look` is asked at the last moment, and throws for what is a reason not to. */
  begin(job: Omit<PlaceJob, "requestSha256">, request: Record<string, unknown>, before: PlaceJob | null, look: () => void): Promise<PlaceJob>;
  /** Say that the request of a job may leave, just before it does; false when the set is not held any more or the job's note is not there, and nothing is to be sent. */
  sending(job: PlaceJob, isHeld: boolean): Promise<boolean>;
  /** Write a job's own note over; false when it is not there any more: another call took it up, or away. */
  write(job: PlaceJob): Promise<boolean>;
} {
  const { isStill } = folderNow(at.levelDir, at.libraryRoot);
  const put = async <T>(work: () => T): Promise<T> => await atTheDoors(at.libraryRoot, () => {
    if (!isStill()) throw new FilesBusyError(`${ownerLabel(at.owner)} was renamed, moved or taken away meanwhile: the job's note was not written where it was`);
    return work();
  }) as T;
  return {
    ask: () => atTheDoors(at.libraryRoot, () => void placeAsked(noteAt(at), OWN)),
    begin: async (job, request, before, look) => {
      const text = JSON.stringify(request);
      const noted: PlaceJob = { ...job, requestSha256: sha256(text) };
      // Whoever moves the set's folder looks for its job under the lock of that folder (set-jobs.mjs): of the two, one is first.
      await withLibraryLocks(at.libraryRoot, [await realPathOf(join(at.levelDir, at.shown, "set.json"))], () => put(() => {
        const there = noteNow(at);
        if (before ? !there || !isSame(before, there) : there) throw new Error(`another job was noted for this set meanwhile (${nameOf(at)}). Nothing was submitted: ask again to be told whose it is`);
        look();
        // The note first, and then its request, by a name of its own: a process stopped between the two leaves one that never had a request, which is told by `sending`.
        putFile(noteAt(at), `${JSON.stringify(noted, null, 2)}\n`, { fresh: !before, ...OWN });
        putFile(requestAt(at, noted), text, OWN);
      }));
      return noted;
    },
    sending: (job, isHeld) => put(() => {
      const there = noteNow(at);
      if (there && isSame(job, there)) {
        if (isHeld && !maySent(at, job.reserveId)) putFile(sentAt(at, job.reserveId), `${JSON.stringify({ version: 1, reserveId: job.reserveId })}\n`, OWN);
        return isHeld;
      }
      // Its note was let go meanwhile, by a call that knew that nothing had left: so is its request.
      if (lstatSync(requestAt(at, job), { throwIfNoEntry: false })) takeAway(requestAt(at, job), OWN);
      return false;
    }),
    write: (job) => put(() => {
      const there = noteNow(at);
      if (!there || !isSame(job, there)) return false;
      putFile(noteAt(at), `${JSON.stringify(job, null, 2)}\n`, OWN);
      return true;
    }),
  };
}

/** A job that is over: its note goes, and its request, and no other's. False when it cannot go now, and stays. */
export async function dropPlaceJob(at: PlaceSetAt, job: PlaceJob): Promise<boolean> {
  try {
    await atTheDoors(at.libraryRoot, () => {
      const file = noteAt(at);
      const there = noteNow(at);
      if (!there || !isSame(job, there)) return;
      // The note last: whatever stops this, what is left of the job is found by it.
      for (const one of [requestAt(at, job), besideAt(at, "request"), file]) if (lstatSync(one, { throwIfNoEntry: false })) takeAway(one, OWN);
      for (let dir = dirname(file); dir !== at.levelDir; dir = dirname(dir)) {
        if (!lstatSync(dir, { throwIfNoEntry: false }) || readdirSync(dir).length > 0) return;
        takeFolder(dir, { empty: true, ...OWN });
      }
    });
    return true;
  } catch (error) {
    if (!isRefusal(error)) throw error;
    return false;
  }
}

/** What this machine knows of the jobs of a set. */
interface SetKnown {
  version: 1;
  /** By which a reservation made here is told from one of another machine: made up when the first is, and of nothing. */
  mark: string;
  /** The reservations a job was noted on, as they were written here before each had a file of its own (`sentAt`). */
  noted: string[];
  /** The names the provider answered with a job. */
  answered: string[];
  /** How many jobs of each step ended with nothing made, and how many times each was made. */
  ended: Record<string, number>;
  made: Record<string, number>;
}

/** It as it is now, read at once with what is then done; null when this machine knows nothing. Throws for one that is not read. */
function knownNow(at: PlaceSetAt): SetKnown | null {
  const file = knownAt(at);
  const there = lstatSync(file, { throwIfNoEntry: false });
  if (!there) return null;
  let doc: SetKnown | null = null;
  try {
    if (there.isFile()) doc = JSON.parse(readRegularFileSync(file, { maxBytes: LONGEST_REQUEST }).toString("utf-8")) as SetKnown;
  } catch (error) {
    if (!isNotOne(file, error, LONGEST_REQUEST)) throw notNow(at, "what is known here of the jobs", error);
  }
  const areTexts = (list: unknown): boolean => Array.isArray(list) && list.every(isText);
  if (!isObject(doc) || doc.version !== 1 || !isText(doc.mark) || !areTexts(doc.noted) || !areTexts(doc.answered) || ![doc.ended, doc.made].every((counts) => isObject(counts) && Object.values(counts).every(Number.isSafeInteger))) {
    throw new NotOne(`what is known here of the jobs of ${nameOf(at)} cannot be read (${relative(at.levelDir, file).split(sep).join("/")}): nothing was asked for. Once a person lets it go (pva_location_sets { cancel: { …, free: true } }), what earlier calls set aside for the set stays counted, and a step whose job ended may be answered with that job, and be paid again`);
  }
  return doc;
}

/** Change what is known, from the doors: made when nothing is. */
function know(at: PlaceSetAt, change: (known: SetKnown) => void): SetKnown {
  const known = knownNow(at) ?? { version: 1, mark: randomUUID(), noted: [], answered: [], ended: {}, made: {} };
  change(known);
  putFile(knownAt(at), `${JSON.stringify(known, null, 2)}\n`, OWN);
  return known;
}

/** Whether a request may have left on a reservation. */
const maySent = (at: PlaceSetAt, reserveId: string): boolean => lstatSync(sentAt(at, reserveId), { throwIfNoEntry: false }) !== undefined || (knownNow(at)?.noted.includes(reserveId) ?? false);

/** Whether nothing was ever sent for a noted job: it was noted on this machine, which writes down each reservation before a request leaves on it, and has not written this one. */
export function wasNeverSent(at: PlaceSetAt, job: PlaceJob): boolean {
  const known = knownNow(at);
  return job.operationId === null && known !== null && job.mark === known.mark && !maySent(at, job.reserveId);
}

/** A step was made by the job of this name, and its files are kept: that the provider had the job is written with it, whatever was not before. */
export const countMade = (at: PlaceSetAt, step: string, key: string): Promise<void> =>
  atTheDoors(at.libraryRoot, () => void know(at, ({ made, answered }) => {
    made[step] = (made[step] ?? 0) + 1;
    if (!answered.includes(key)) answered.push(key);
  }));

/**
 * Whether a noted job was passed by: the step was made here since the call that
 * noted it looked, and by another job, since this one's provider never said that it had it.
 * Such a call had lost the set, and left its note. Its money stays spent, unless it is known
 * that its request never left (`wasNeverSent`): a job may run for it.
 */
export function passedBy(at: PlaceSetAt, job: PlaceJob): boolean {
  const known = knownNow(at);
  return job.operationId === null && known !== null && (known.made[job.step] ?? 0) > job.madeBefore;
}

/** One more job of a step ended with nothing made. */
export const countEnded = (at: PlaceSetAt, step: string): Promise<void> =>
  atTheDoors(at.libraryRoot, () => void know(at, ({ ended }) => { ended[step] = (ended[step] ?? 0) + 1; }));

/** The provider answered this name with a job. */
export const knowAnswered = (at: PlaceSetAt, key: string): Promise<void> =>
  atTheDoors(at.libraryRoot, () => void know(at, ({ answered }) => { if (!answered.includes(key)) answered.push(key); }));

/** What a new job of a set stands on: how many of its step ended, whether the provider had one by a name, and what its reservation is told by. */
export async function knownOf(at: PlaceSetAt, step: string): Promise<{ ended: number; made: number; mark: string; hadAnswered: (key: string) => boolean; detail: Record<string, unknown> }> {
  const known = await atTheDoors(at.libraryRoot, () => knownNow(at) ?? know(at, () => undefined));
  return { ended: known.ended[step] ?? 0, made: known.made[step] ?? 0, mark: known.mark, hadAnswered: (key) => known.answered.includes(key), detail: { placeSet: idOf(at), mark: known.mark } };
}

/**
 * Give back what calls of this asker set aside for the set, on this machine,
 * and never came to use: open on its ledger, by this machine's mark, and with no
 * request that may have left on it, which is written down before one does. While the set is held. Answers what else is open for the set,
 * which stays so: whether something was sent for it is not known here.
 */
export async function releaseUnsent(at: PlaceSetAt, asker: AskingEpisode, job: PlaceJob | null): Promise<string | null> {
  const known = knownNow(at);
  const { open } = await readBudget(budgetLedgerDir(at.libraryRoot, asker), { root: at.libraryRoot });
  let left = 0;
  for (const { reserveId, detail } of open) {
    if (detail?.["placeSet"] !== idOf(at) || reserveId === job?.reserveId) continue;
    if (detail["mark"] !== known?.mark || maySent(at, reserveId)) {
      left += 1;
      continue;
    }
    const why = await closeOver({ libraryRoot: at.libraryRoot, ...asker }, reserveId, null, "the call that set it aside ended before anything was sent");
    if (why) throw new Error(`what an earlier call set aside for ${nameOf(at)} is still open on the ledger of ${labelOf(asker)}, and could not be given back: ${why}`);
  }
  return left === 0 ? null : `what ${left === 1 ? "an earlier call" : `${left} earlier calls`} set aside for this set (on another machine, or the note of the job was taken away) is open on the ledger of ${labelOf(asker)}, and stays counted: whether a job runs for it is not known here`;
}

/**
 * Let go of a job that is over: its reservation closed on the ledger that has
 * it, whoever asks, and then its note taken away. Null when both are done; else
 * what is left, which the next asking does.
 */
export async function letGo(at: PlaceSetAt, asker: AskingEpisode, job: PlaceJob & { over: NonNullable<PlaceJob["over"]> }, binding?: ModelBinding): Promise<string | null> {
  for (const episode of [asker, job.by]) {
    if (await onLedgerOf(at.libraryRoot, episode, job).catch(() => "open") !== "open") continue;
    const why = await closeOver({ libraryRoot: at.libraryRoot, ...episode }, job.reserveId, job.over.spent ? { currency: "USD", micros: toMicros(job.price.usd) } : null, "the job made nothing, and its provider charges nothing for it", { providerRequestId: job.operationId ?? undefined, binding, ...(job.over.closed ? { detail: { closed: job.over.closed } } : {}) });
    if (why) return `what was set aside for this job is still open on the ledger of ${labelOf(episode)}, and counts there: ${why}. The next asking of this set closes it`;
    break;
  }
  return await dropPlaceJob(at, job) ? null : `the note of the job ${job.step} could not be taken away now: the next asking of this set does it`;
}

/** What the ledger of an episode says of a job's reservation; null when it is not on it, or there is no such episode. */
async function onLedgerOf(root: string, episode: AskingEpisode, job: PlaceJob): Promise<"open" | "settled" | "released" | null> {
  let dir: string;
  try {
    dir = budgetLedgerDir(root, episode);
    if (!lstatSync(episodePath(root, episode.channel, episode.series, episode.episode), { throwIfNoEntry: false })) return null;
  } catch {
    return null; // no unit's name
  }
  const found = await reservationIn(dir, job.reserveId, { root });
  return found?.purpose === job.purpose ? found.state : null;
}

/**
 * Who a job is. `ours`: the asking episode began it, by its own ledger, and
 * `paid` whether money is set aside or spent for it there. `theirs`: another
 * did, and collects it. `nobodys`: no ledger has it, that of the episode it
 * names either (it was taken away, or never came to be paid): anyone goes on
 * with it, on a reservation of their own where one is still needed.
 */
export async function whoseJob(root: string, asker: AskingEpisode, job: PlaceJob): Promise<{ is: "ours"; paid: boolean } | { is: "theirs" | "nobodys" }> {
  const ours = await onLedgerOf(root, asker, job);
  if (ours !== null) return { is: "ours", paid: ours !== "released" };
  const theirs = labelOf(job.by) === labelOf(asker) ? null : await onLedgerOf(root, job.by, job);
  return { is: theirs !== null && !(theirs === "released" && job.operationId === null) ? "theirs" : "nobodys" };
}

/**
 * The job that a film's set noted in its own `jobs/`, before they were noted
 * here, and null when it has none or one is noted here. Nothing it says has
 * anything sent, and of the ledger it is believed only for a reservation of this
 * very set, at what that says. Throws in words for one that names no operation.
 */
async function oldNote(at: PlaceSetAt, payer: AskingEpisode): Promise<{ file: string; job: Omit<PlaceJob, "requestSha256">; request: Record<string, unknown> } | null> {
  if (at.step === undefined) return null;
  const file = join(at.levelDir, at.shown, "jobs", `${at.step}.json`);
  if (!lstatSync(file, { throwIfNoEntry: false }) || lstatSync(noteAt(at), { throwIfNoEntry: false })) return null;
  const named = `${at.shown}/jobs/${at.step}.json`;
  let old: Record<string, unknown> | null = null;
  try {
    const real = realpathSync(file);
    if (engineRecordAt(real.split(sep), true) === "place-set") {
      const said = JSON.parse((await readCheckedFile(realpathSync(at.levelDir), real, { maxBytes: LONGEST_REQUEST })).toString("utf-8")) as unknown;
      if (isObject(said) && [said["operationId"], said["asked"], said["task"]].every(isText)) old = said;
    }
  } catch (error) {
    // A link of the set's own may be there: what it leads to is what is looked at.
    if (existsSync(file) && !isNotOne(realpathSync(file), error, LONGEST_REQUEST)) throw notNow(at, `the note ${named}`, error);
  }
  if (!old) throw new NotOne(`${named}, a note of a job from before jobs were noted beside the places, cannot be read: whether a job is under way is not known, and nothing was asked for. A person looks at the provider's own list of jobs, and then lets it go (pva_location_sets { cancel: { …, free: true } }): what was set aside for it stays counted, and its step may be paid a second time`);
  const found = isText(old["reserveId"]) ? await reservationIn(budgetLedgerDir(at.libraryRoot, payer), old["reserveId"], { root: at.libraryRoot }) : null;
  const ours = found?.purpose?.startsWith(`location ${at.location}, set ${at.set}: `) && found.estimate ? { purpose: found.purpose, usd: found.estimate.micros / 1e6 } : null;
  const request = isObject(old["request"]) ? old["request"] : {};
  const startedAt = isText(old["submittedAt"]) ? old["submittedAt"] : new Date().toISOString();
  const job: Omit<PlaceJob, "requestSha256"> = {
    version: 1, step: at.step, task: old["task"] as AtlasTask, asked: old["asked"] as string, by: payer, reserveId: ours ? old["reserveId"] as string : "none", purpose: ours?.purpose ?? "not known",
    price: { key: old["task"] as AtlasEstimate["key"], units: 1, credits: Math.round((ours?.usd ?? 0) * 1000), usd: ours?.usd ?? 0, priced: ours !== null && ours.usd > 0, basis: "operator" },
    key: `before-${old["operationId"] as string}`, startedAt, madeBefore: 0, operationId: old["operationId"] as string, over: null,
  };
  return { file, job, request };
}

/** The job of a set as it is noted, wherever that is: to be shown, and nothing is changed. */
export const jobSeen = async (at: PlaceSetAt, payer: AskingEpisode): Promise<Omit<PlaceJob, "requestSha256"> | null> => await placeJob(at) ?? (await oldNote(at, payer))?.job ?? null;

/** Take over the job a film's set noted in its own `jobs/`, as it is, for its operation alone. */
export async function takeOldNote(at: PlaceSetAt, payer: AskingEpisode): Promise<void> {
  const old = await oldNote(at, payer);
  if (!old) return;
  const { file, job, request } = old;
  await notesOf(at).begin({ ...job, madeBefore: (await knownOf(at, job.step)).made }, request, null, () => undefined);
  await atTheDoors(at.libraryRoot, () => {
    takeAway(file, { own: "place-set" });
    if (readdirSync(dirname(file)).length === 0) takeFolder(dirname(file), { empty: true, own: "place-set" });
  });
}

/** The steps of a film's set that a job is noted for, here or as they were before; with `known`, those too of which only what is known beside a note is there. */
export function stepsNoted(at: PlaceSetAt, known = false): string[] {
  const here = dirname(heldBelow(at.levelDir, filmSetJobPath(at.libraryRoot, at.owner[0], at.location, at.set, "a")));
  const names = [here, join(at.levelDir, at.shown, "jobs")].flatMap((dir) => (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : []));
  const steps = names.map((name) => /^([^.]+)(\.record)?\.json$/.exec(name)).filter((found) => found && (known || !found[2]) && isSetStep(found[1]!)).map((found) => found![1]!);
  return [...new Set(steps)].sort();
}

/** What cannot be read of a set's jobs, each with why: the note of its job, what is known beside it, and the note a film's set has in itself from before. */
export interface Unread { note?: string; known?: string; old?: string }

const whyNot = async (read: () => unknown): Promise<string | undefined> => {
  try {
    await read();
    return undefined;
  } catch (error) {
    if (error instanceof NotOne) return error.message;
    throw error;
  }
};

/** Null when all there is can be read, or there is none. Throws when the disk does not give it now: what is there is then not known. */
export async function unreadOf(at: PlaceSetAt, payer: AskingEpisode): Promise<Unread | null> {
  const note = await whyNot(() => placeJob(at));
  const known = await whyNot(() => knownNow(at));
  const old = note === undefined ? await whyNot(() => oldNote(at, payer)) : undefined;
  return note ?? known ?? old ? { ...(note ? { note } : {}), ...(known ? { known } : {}), ...(old ? { old } : {}) } : null;
}

/** Take away what cannot be read of a set's jobs, whatever is at its name; of the note, its request with it. Nothing of a ledger is touched. */
export async function takeUnread(at: PlaceSetAt, unread: Unread): Promise<void> {
  const slot = slotOf(at);
  const take = (file: string, own: "place-jobs" | "place-set"): void => {
    const there = lstatSync(file, { throwIfNoEntry: false });
    if (there) (there.isDirectory() ? takeFolder : takeAway)(file, { own });
  };
  await atTheDoors(at.libraryRoot, () => {
    // What is at the name itself is taken, a link too; what it is in is held as ever.
    const dir = heldBelow(at.levelDir, dirname(slot));
    const name = basename(slot, ".json");
    if (unread.note) {
      const requests = readdirSync(dir).filter((one) => one === `${name}.request.json` || (one.startsWith(`${name}.request-`) && one.endsWith(".json")));
      for (const one of [...requests, `${name}.json`]) take(join(dir, one), "place-jobs");
    }
    if (unread.known) take(join(dir, `${name}.record.json`), "place-jobs");
    if (unread.old) take(join(at.levelDir, at.shown, "jobs", `${name}.json`), "place-set");
  });
}
