// ---------------------------------------------------------------------------
// The one job a 3D set of a channel's or a series' place has (ADR-0137)
// ---------------------------------------------------------------------------
// Such a set is nobody's episode's: any of them may ask for its next step, and
// one pays. So the set has one job at a time at the provider, and its note says
// which episode began it, on which reservation of that episode's ledger, and
// the very request, named (Idempotency-Key). It is written before the request
// leaves: whatever stops the process after, the same request is sent again
// under the same name and the same reservation, and never another.
//
// The note is the engine's own record (`place-jobs`, engine-records.mjs), in
// the folder of the channel or the series and out of the set, whose files are
// anyone's to write. Who may take a job up is read from the ledgers and not
// from the note's word: it is the episode whose ledger has the reservation.
//
// A note goes by its own mark alone (`over`), written once the job's files are
// kept or the job has ended, and after its reservation is closed; what the set's
// files say of the job is no reason. So a reservation of a set that is open with
// no note is of a call that sent nothing. How many jobs of a step ended with
// nothing made is counted beside the note: the next asking is another piece of
// work, by another name.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { ownerLabel, type Owner } from "@studio/cast";
import type { AtlasEstimate, AtlasTask } from "@av/worldlabs-atlas";
import { budgetLedgerDir, readBudget, reservationIn, toMicros } from "@studio/contracts/src/budget.mjs";
import { atTheDoors, isRefusal } from "@studio/contracts/src/doors.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { placeAsked, putFile, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { episodePath, placeJobPath } from "@studio/contracts/src/layout.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { closeOver } from "./spend.js";
import { readCheckedFile } from "./trust-guards.js";

/** The episode that asks for a step, and pays it. */
export interface AskingEpisode { channel: string; series: string; episode: string }

/** A set of a place of a channel or of a series, as far as its job goes. */
export interface PlaceSetAt {
  libraryRoot: string;
  /** Whose place it is, and the folder of that channel or series. */
  owner: Owner;
  levelDir: string;
  location: string;
  set: string;
  /** Level-relative, as it is shown. */
  shown: string;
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
  /** Null until the provider said it has the job. */
  operationId: string | null;
  /** Written when nothing is waited for any more: its files are kept, or it ended without any. `spent`: whether its money stays spent. */
  over: null | { spent: boolean };
}

/** Whether two notes are of one job: one asking of it, on one reservation. */
const isSame = (a: PlaceJob, b: Pick<PlaceJob, "key" | "reserveId">): boolean => a.key === b.key && a.reserveId === b.reserveId;

const OWN = { own: "place-jobs" } as const;
const LONGEST_NOTE = 256 * 1024;
/** A request names its pictures and its frames by their ids and holds none, and has a camera for every view. */
const LONGEST_REQUEST = 32 * 1024 * 1024;
export const labelOf = ({ channel, series, episode }: AskingEpisode): string => `${channel}/${series}/${episode}`;

/** Throw unless every name from the folder of a level down to `target` is itself there or not there: no link is followed below a level (ADR-0133). */
export function heldBelow(levelDir: string, target: string): string {
  let at = levelDir;
  for (const name of relative(levelDir, target).split(sep)) {
    if (name === "..") throw new Error(`${target} is not in ${levelDir}`);
    at = join(at, name);
    const entry = lstatSync(at, { throwIfNoEntry: false });
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new Error(`${relative(levelDir, at).split(sep).join("/")} is a symbolic link: nothing of a place's set is read or written through one`);
  }
  return target;
}

const levelOf = ([channel, series]: Owner) => ({ channel, ...(series === undefined ? {} : { series }) });
const noteAt = (at: PlaceSetAt): string => heldBelow(at.levelDir, placeJobPath(at.libraryRoot, levelOf(at.owner), at.location, at.set));
/** The request, beside the note, which whoever lists the sets reads: it may be long. No set is called so. */
const requestAt = (at: PlaceSetAt): string => heldBelow(at.levelDir, placeJobPath(at.libraryRoot, levelOf(at.owner), at.location, at.set).replace(/\.json$/, ".request.json"));
/** How many jobs of each step ended with nothing made. No set is called so either. */
const endedAt = (at: PlaceSetAt): string => heldBelow(at.levelDir, placeJobPath(at.libraryRoot, levelOf(at.owner), at.location, at.set).replace(/\.json$/, ".ended.json"));
const readAt = async (at: PlaceSetAt, file: string, maxBytes: number): Promise<string> => (await readCheckedFile(realpathSync(at.levelDir), realpathSync(file), { maxBytes })).toString("utf-8");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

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
    throw new Error(`the note of the job of ${nameOf(at)} (${said}, in ${ownerLabel(at.owner)}) cannot be read, so whether a job is under way is not known: nothing was asked for. A person looks at the provider's own list of jobs, and then takes the note away on the disk (${error instanceof Error ? error.message : String(error)})`);
  }
  const { by, price } = isObject(job) ? job : ({} as PlaceJob);
  const whole = isObject(job) && job.version === 1 && [job.step, job.task, job.asked, job.reserveId, job.purpose, job.key, job.requestSha256, job.startedAt].every(isText) && isObject(price)
    && isObject(by) && [by.channel, by.series, by.episode].every(isText) && (job.operationId === null || isText(job.operationId))
    && (job.over === null || (isObject(job.over) && typeof job.over.spent === "boolean"));
  if (!whole) throw new Error(`the note of the job of ${nameOf(at)} (${said}, in ${ownerLabel(at.owner)}) is not one this version of Sergio reads: nothing was asked for`);
  return job;
}

/** The request a job was begun with, as it was sent; throws when it is not there as it was. */
export async function requestOf(at: PlaceSetAt, job: PlaceJob): Promise<Record<string, unknown>> {
  const text = await readAt(at, requestAt(at), LONGEST_REQUEST).catch(() => null);
  if (text === null || sha256(text) !== job.requestSha256) {
    throw new Error(`the request of the job ${job.step} of ${nameOf(at)}, begun ${job.startedAt}, is not there as it was sent, so it cannot be sent again: nothing was asked for. Look at the project's jobs at the provider, and then give this one up`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

export const nameOf = (at: PlaceSetAt): string => `${at.shown} of ${ownerLabel(at.owner)}`;

/** A set by where its level really is in the library: one place, by whichever of a channel's names it is asked for. */
export const idOf = (at: PlaceSetAt): string => `${relative(realpathSync(at.libraryRoot), realpathSync(at.levelDir)).split(sep).join("/")}/${at.shown}`;

/** The note there now, read at once with what is then done: null for none; throws for one that is not read. */
function noteNow(at: PlaceSetAt): Pick<PlaceJob, "key" | "reserveId"> | null {
  const file = noteAt(at);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const { key, reserveId } = JSON.parse(readFileSync(file, "utf-8")) as PlaceJob;
  return { key, reserveId };
}

const ANOTHER = "another job was noted for this set meanwhile";

/** The writers of a set's note, for work that takes a while: only while the level is the folder it was, and the note the one it is of. */
export function notesOf(at: PlaceSetAt): {
  ask(): Promise<void>;
  /** Note a job before its request leaves; in place of `before`, the one it goes on with, and of no other. `look` is asked at the last moment, and throws for what is a reason not to. */
  begin(job: Omit<PlaceJob, "requestSha256">, request: Record<string, unknown>, before: PlaceJob | null, look: () => void): Promise<PlaceJob>;
  write(job: PlaceJob): Promise<void>;
} {
  const { isStill } = folderNow(at.levelDir, at.libraryRoot);
  const put = (work: () => void): Promise<void> => atTheDoors(at.libraryRoot, () => {
    if (!isStill()) throw new FilesBusyError(`${ownerLabel(at.owner)} was renamed, moved or taken away meanwhile: the job's note was not written where it was`);
    work();
  });
  return {
    ask: () => atTheDoors(at.libraryRoot, () => void placeAsked(noteAt(at), OWN)),
    begin: async (job, request, before, look) => {
      const text = JSON.stringify(request);
      const noted: PlaceJob = { ...job, requestSha256: sha256(text) };
      await put(() => {
        const there = noteNow(at);
        if (before ? !there || !isSame(before, there) : there) throw new Error(`${ANOTHER} (${nameOf(at)}). Nothing was submitted: ask again to be told whose it is`);
        look();
        // The request first: a note is of one that is there.
        putFile(requestAt(at), text, OWN);
        putFile(noteAt(at), `${JSON.stringify(noted, null, 2)}\n`, { fresh: !before, ...OWN });
      });
      return noted;
    },
    write: (job) => put(() => {
      const there = noteNow(at);
      if (!there || !isSame(job, there)) throw new Error(ANOTHER);
      putFile(noteAt(at), `${JSON.stringify(job, null, 2)}\n`, OWN);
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
      for (const one of [file, requestAt(at)]) if (lstatSync(one, { throwIfNoEntry: false })) takeAway(one, OWN);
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

/** How many jobs of a step ended with nothing made, by the engine's count; throws when that cannot be read. */
export async function endedOf(at: PlaceSetAt, step: string): Promise<number> {
  return (await readEnded(at))[step] ?? 0;
}
async function readEnded(at: PlaceSetAt): Promise<Record<string, number>> {
  const file = endedAt(at);
  if (!lstatSync(file, { throwIfNoEntry: false })) return {};
  const doc = await readAt(at, file, LONGEST_NOTE).then((text) => JSON.parse(text) as unknown, () => null);
  if (!isObject(doc) || !Object.values(doc).every(Number.isSafeInteger)) throw new Error(`how many jobs of ${nameOf(at)} ended cannot be read (${relative(at.levelDir, file).split(sep).join("/")}), so what to ask for is not known: nothing was asked for. A person takes that file away on the disk`);
  return doc as Record<string, number>;
}
/** One more job of a step ended with nothing made. */
export async function countEnded(at: PlaceSetAt, step: string): Promise<void> {
  const ended = await readEnded(at);
  await atTheDoors(at.libraryRoot, () => putFile(endedAt(at), `${JSON.stringify({ ...ended, [step]: (ended[step] ?? 0) + 1 }, null, 2)}\n`, OWN));
}

/** What a reservation of a set is told by on a ledger. */
export const reservedFor = (at: PlaceSetAt): Record<string, unknown> => ({ placeSet: idOf(at) });

/**
 * Give back what calls of this episode set aside for the set and never came to
 * use: open on its ledger, and of no job noted. A job is noted before its request leaves, and
 * its note goes after its reservation is closed, so nothing was sent for them. While the set is held.
 */
export async function releaseUnsent(at: PlaceSetAt, asker: AskingEpisode, job: PlaceJob | null): Promise<void> {
  const { open } = await readBudget(budgetLedgerDir(at.libraryRoot, asker), { root: at.libraryRoot });
  for (const { reserveId, detail } of open) {
    if (detail?.["placeSet"] !== idOf(at) || reserveId === job?.reserveId) continue;
    const why = await closeOver({ libraryRoot: at.libraryRoot, ...asker }, reserveId, null, "the call that set it aside ended before anything was sent");
    if (why) throw new Error(`what an earlier call set aside for ${nameOf(at)} is still open on the ledger of ${labelOf(asker)}, and could not be given back: ${why}`);
  }
}

/**
 * Let go of a job that is over: its reservation closed on the ledger that has
 * it, whoever asks, and then its note taken away. Null when both are done; else
 * what is left, which the next asking does.
 */
export async function letGo(at: PlaceSetAt, asker: AskingEpisode, job: PlaceJob & { over: { spent: boolean } }, binding?: ModelBinding): Promise<string | null> {
  for (const episode of [asker, job.by]) {
    if (await onLedgerOf(at.libraryRoot, episode, job).catch(() => "open") !== "open") continue;
    const why = await closeOver({ libraryRoot: at.libraryRoot, ...episode }, job.reserveId, job.over.spent ? { currency: "USD", micros: toMicros(job.price.usd) } : null, "the job made nothing, and its provider charges nothing for it", { providerRequestId: job.operationId ?? undefined, binding });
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
