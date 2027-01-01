// ---------------------------------------------------------------------------
// A request that starts paid or long work, or makes a unit, is made once
// (ADR-0103, #333; ADR-0125)
// ---------------------------------------------------------------------------
// A request can reach the gateway twice and be sent once: a browser's network
// stack sends it again when a connection is cut before any of the answer came,
// and so may a proxy or a client's library. For a turn of the agent, a render
// or a tool that spends, the second is a second piece of work.
//
// So a client makes a key for one piece of work and sends it in a header
// (contracts request-key.mjs, which lists the routes that take one). All of
// them are served here, by one pair of hooks: a route does nothing for it,
// but say what it is about to start, before it does, which only it knows
// (`workStarts`).
//
//  - Before the handler, the key is taken: a file made exclusively, so one
//    request alone has it, whichever gateway on the library asks. A second
//    request while the first is at work waits for its answer.
//  - Before the answer is sent, it is written beside the key, whether or not
//    anybody is still there to read it. A second request gets it to the letter.
//  - A key whose request has no answer yet belongs to the gateway that took it.
//    While that one lives, another on the library says to wait. Once it is gone
//    the key stays taken: a repeat is told what is known of the work, and that a
//    new key may pay twice.
//  - What started nothing lets the key go (ADR-0124): it stays there, marked, and
//    a request that comes with it later, however late, starts nothing and is
//    told. So whoever was told that it was let go may ask with a new key.
//  - An error to a request with a key says which it is, in
//    `details.requestKey`: `kept`, `freed`, or `not-taken` where the refusal came
//    before the key was looked at, or what became of it could not be written. The
//    503 Fastify itself gives while the gateway closes passes no hook, and says none.
//
// The keys are in the folder of the level whose work they started, `.requests`,
// one of the engine's own (contracts engine-folder.mjs: a link there is
// refused), a file a key, named by its hash: so looking one up costs the same
// among any number, and they go where the unit goes and when it goes. Those
// older than 30 days are removed, but for the level's latest 1000 that hold
// something. Those of the makings of units are at the library's top, whatever
// they were to be made in: one key is one making's, and what it is to be in may
// not be there. The key
// itself is written nowhere, logged nowhere and said in no answer: a client
// may have made it of something it should not.
// ---------------------------------------------------------------------------

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { EngineFolderRefused, engineFolder, makeEngineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { REQUESTS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { JOURNAL_RELATIVE_PATH, SET_ASIDE, parseJournal } from "@studio/contracts/src/journal.mjs";
import { AGENT_SESSION_PATH, FILM_MANIFEST, SCENE_MANIFEST, SELF, SHOT_MANIFEST, UnitNameError, workspacePath } from "@studio/contracts/src/layout.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, UNIT_MAKING_ROUTES, isRequestKey } from "@studio/contracts/src/request-key.mjs";
import { isWriteTemporary, temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import type { RequestKeyErrorCode, RequestKeyRefusal, RequestKeyState, RequestStarted } from "@studio/contracts/bindings/ts/gateway-error.ts";
import { inWordsOf, shownAt, type MadeKind, type NameHolder } from "../workspace/create-units.js";
import { ErrorCode, GatewayError, refuse as refuseInOneShape } from "../errors/index.js";

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;
const FILM_UNIT = "/api/films/:film/units/:scene/:shot";
const FILE = "changes the level's files at once and spends nothing; what it replaces is kept, and a name taken is refused";
const DECISION = "writes a decision, which the state it is about holds: the same one again changes nothing that runs";
const EVALUATES = "evaluates a piece in moments and writes nothing";
const STYLE = "writes a style's files at once and spends nothing";

/** A route a unit has, and a series and a channel for their own files. */
const atEach = (tail: string, why: string) => Object.fromEntries([UNIT, SERIES, CHANNEL].map((level) => [`POST ${level}/${tail}`, why]));

/** The other routes that are posted to, and why a repeat of each starts no second piece of paid or long work. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  ...Object.fromEntries([CHANNEL, SERIES, UNIT].flatMap((level) => [
    ...["files", "upload", "move", "revisions/restore"].map((tail) => [`POST ${level}/${tail}`, FILE]),
    [`POST ${level}/music/check`, EVALUATES],
  ])),
  ...Object.fromEntries([SERIES, CHANNEL].map((level) => [`POST ${level}/characters`, "makes a character's record and its texts at once and spends nothing: a second finds its id taken, and is refused"])),
  [`POST ${SERIES}/characters/:id/copy`]: "copies files of the library and spends nothing: a second finds the copy there, and is refused",
  ...Object.fromEntries([CHANNEL, SERIES].map((level) => [`POST ${level}/places`, "writes one small record and spends nothing: a second finds the place there, and is refused"])),
  [`POST ${UNIT}/assets/select`]: DECISION,
  [`POST ${UNIT}/stages/:stage/select`]: DECISION,
  [`POST ${UNIT}/stages/:stage/approve`]: DECISION,
  [`POST ${UNIT}/stages/:stage/reject`]: DECISION,
  [`POST ${UNIT}/layout-sheet/review`]: DECISION,
  [`POST ${UNIT}/stages/:stage/claim`]: "takes a lease, which a second claim is refused while it holds; whoever claims does the work",
  [`POST ${UNIT}/stages/:stage/complete`]: "closes the claim its body names, which a second finds closed",
  [`POST ${UNIT}/budget/reservations/:reserveId/release`]: "releases a reservation, which a second finds released",
  [`POST ${UNIT}/pins/:pin/renew`]: "hashes a source's files; with nothing changed since, a second writes nothing",
  [`POST ${UNIT}/snapshot`]: "resolves a pipeline in moments and spends nothing",
  [`POST ${UNIT}/rerun-plan`]: "plans, and runs nothing",
  ...atEach("space/free", "drops what the same rule names: a second finds it gone"),
  [`POST ${UNIT}/journal/aside`]: "begins a full journal again and spends nothing: a second finds that it has room, and is refused",
  [`POST ${UNIT}/generations/choose`]: "puts back what is kept, and makes nothing: a second finds the result in place, or, when the file moved on since, is refused by `expectedRevision`",
  ...atEach("generations/undo", "puts back what is kept, and makes nothing: a second finds the step undone, or its files changed since, and is refused"),
  ...atEach("generations/finish", "ends a step left undone from what it wrote down, and makes nothing: a second finds no such step"),
  ...atEach("generations/drop", "lets go of a step left undone, and changes no file: a second finds no such step"),
  [`POST ${UNIT}/agent/stop`]: "stops a turn: a second finds none",
  [`POST ${FILM_UNIT}/cut/accept`]: DECISION,
  [`POST ${FILM_UNIT}/cut/undo`]: "takes back one step of a cut in moments and spends nothing; `expectedRevision`, which it requires, refuses a second",
  [`POST ${FILM_UNIT}/cut/redo`]: "does one step of a cut again in moments and spends nothing; `expectedRevision`, which it requires, refuses a second",
  [`POST ${FILM_UNIT}/cut/assemble`]: "makes a cut's document in moments and spends nothing; `expectedRevision`, when it is sent, refuses a second",
  [`POST ${FILM_UNIT}/cut/frame`]: "draws one frame into a cache, about a second's work, at each move of a playhead: a key each would be kept for good",
  [`POST ${UNIT}/cut/accept`]: DECISION,
  [`POST ${UNIT}/cut/undo`]: "takes back one step of a cut in moments and spends nothing; `expectedRevision`, which it requires, refuses a second",
  [`POST ${UNIT}/cut/redo`]: "does one step of a cut again in moments and spends nothing; `expectedRevision`, which it requires, refuses a second",
  [`POST ${UNIT}/cut/assemble`]: "makes a cut's document in moments and spends nothing; `expectedRevision`, when it is sent, refuses a second",
  [`POST ${UNIT}/cut/frame`]: "draws one frame into a cache, about a second's work, at each move of a playhead: a key each would be kept for good",
  "POST /api/styles": STYLE,
  "POST /api/style/:project/:series": STYLE,
  "POST /api/style/:project/:series/renew": STYLE,
  "POST /api/pi/start": "opens a unit's session with the agent, one a unit: a second is answered with it, and no turn begins",
  "POST /api/pi/stop": "stops a session: a second finds none",
  "POST /api/keys/:provider/check": "asks a provider whether it takes a key, with nothing to make; the answer is kept a while",
  "POST /api/library/signatures": "signs addresses, and writes nothing",
};

/** The routes that make a unit. */
const MAKES = new Set(UNIT_MAKING_ROUTES);
const INIT = `POST ${UNIT}/init`;
/** What each of them makes, and its file that says what it is: a unit made whole has it, and a folder of that name that is none has not. */
const MADE_BY: Readonly<Record<string, { kind: MadeKind; file: string }>> = {
  "POST /api/channels": { kind: "channel", file: "channel.json" },
  [`POST ${CHANNEL}/series`]: { kind: "series", file: "series.json" },
  [`POST ${SERIES}/episodes`]: { kind: "episode", file: "episode.json" },
  [INIT]: { kind: "episode", file: "episode.yaml" },
  "POST /api/films": { kind: "film", file: FILM_MANIFEST },
  "POST /api/films/:film/scenes": { kind: "scene", file: SCENE_MANIFEST },
  "POST /api/films/:film/scenes/:scene/shots": { kind: "shot", file: SHOT_MANIFEST },
};

/** The stage of a run of the whole pipeline: whichever it comes to. */
export const EVERY_STAGE = "*";

/** What a key's file is called. */
const KEY_FILE = /^[0-9a-f]{64}\.json$/;

/** How long a key is kept, whatever their number: a client does not send one again so late. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How many of a level's latest keys are kept, whatever their age. */
export const KEEP_LATEST = 1000;
/** How many keys are taken at a level between two looks for those to let go. */
const LOOK_EVERY = 100;

/** The largest answer kept, in bytes: what any of these routes answers but for a review or a message of that length, and a reading tool's long result. */
export const MOST_ANSWER = 256 * 1024;
/** The most a level's keys take together, in bytes: KEEP_LATEST of them at 16 kB, where an answer is some hundreds of bytes to a few kB. */
export const MOST_LEVEL = 16 * 1024 * 1024;
/** What they are brought down to once past it, so that the next answers find room. */
const TRIMMED_TO = 12 * 1024 * 1024;
/** How often the owner of a key at work says that it is, by the time of the key's file. */
const BEAT_MS = 10_000;
/** How long after its last beat an owner is thought gone. Well past a program run in the gateway's own thread, which holds the beat too. */
const GONE_MS = 5 * 60 * 1000;
/** How often a key is judged anew whose file changed after its gateway was found gone, before it is taken for one at work. */
const JUDGED_AT_MOST = 5;
/** How long a client is told to wait before it asks for a key at work again. */
const ASK_AGAIN_SECONDS = 5;

/** What a request had started, or was about to, by its route: a record that a repeat can be told of. */
export interface Started {
  what: "message" | "run" | "stage" | "footage" | "unit";
  /** Of a unit, its names with `/` between. */
  id: string;
}

/** An answer as it was sent, and is given again. */
interface Answer {
  status: number;
  type: string | null;
  body: string;
}

/** What a key's file holds: which request took it, when, and its answer once it had one. */
interface Kept {
  /** A hash of the route, its names and the body. */
  request: string;
  route: string;
  takenAt: string;
  /** Whose it is: asked whether it lives while there is no answer. */
  by: Owner;
  /** The work was about to begin: said before it does. */
  begins: boolean;
  started: Started[];
  answer: Answer | null;
  /** The status it was answered with, once its answer is not kept. */
  done: number | null;
  /** The status its request was refused with, having started nothing: nothing ever will be with this key. Not in a file from before (ADR-0124). */
  freed?: number | null;
}

/** A gateway: its machine, its process, and itself, since a process id is given again and a process may hold two. */
interface Owner {
  host: string;
  pid: number;
  id: string;
}

/** The gateways of this process, each with the keys it has at work, by their files. */
const living = new Map<string, ReadonlyMap<string, Flight>>();

/** What came of a request at work here: its answer, or null when it took no key after all, and whoever waits asks again. */
interface Flight {
  request: string;
  over: Promise<Answer | null>;
}

/** A key taken by a request at work. */
interface Taken extends Kept {
  level: string;
  file: string;
  end: (answer: Answer | null) => void;
  /** Something of the work is done: no refusal frees the key. */
  began: boolean;
  /** What was asked to be noted so far, in order. */
  noted: Promise<void>;
  beat: NodeJS.Timeout;
  /** The time its file last had from here, by a beat or a note that reached the disk. */
  beatAt: number;
  /** It was once silent for GONE_MS: another gateway may have thought this one gone, whatever beats came since. */
  silent: boolean;
}

/** Whether another gateway may have thought this one gone while it held a key: remembered, since the first beat of one that wakes hides it. */
const wasSilent = (key: Taken): boolean => (key.silent ||= Date.now() - key.beatAt >= GONE_MS);

/** Say, by the time of its file, that a key is at work still. One that does not reach the disk is none. */
async function beatOf(key: Taken): Promise<void> {
  const at = Date.now();
  wasSilent(key);
  try {
    await utimes(key.file, new Date(at), new Date(at));
  } catch {
    return;
  }
  wasSilent(key); // it may have been long under way
  key.beatAt = Math.max(key.beatAt, at);
}

/** The key each request at work here took. */
const taken = new WeakMap<object, Taken>();

/** What became of a request's key, once it is known: said in the error it is answered, whatever builds that. */
const states = new WeakMap<object, RequestKeyState>();

/**
 * Say, before it is started, that a request's work is about to be, and what it
 * is. It is noted beside the key first, so that no work is ever under way that
 * the key says nothing of: await it, and start after. Where nothing may be
 * awaited (a check and a start that must not be parted), call it and go on.
 * A failure (500) before this lets the key go, since nothing can have begun; one
 * after it keeps it. A refusal (4xx, 503) lets it go still: a client is told by it
 * that a new key is safe, so a route that has work done calls `workStarted`,
 * and one whose work can be done in part before it refuses, `workBegins`.
 * Work that cannot be noted is not started: this throws, and the route with it,
 * and the key is as one whose work never began. So is the work of a gateway that
 * was silent for as long as makes another think it gone: that one has said that a
 * new key is safe. It is asked once the note is there: whoever looks after that
 * finds the work begun.
 */
export async function workStarts(request: FastifyRequest, started?: Started): Promise<void> {
  const key = taken.get(request);
  if (!key) return;
  const before = { begins: key.begins, started: [...key.started] };
  key.begins = true;
  if (started) key.started.push(started);
  const noted = key.noted.then(async () => {
    const at = Date.now();
    if (!(await write(key))) throw new Error("the folder of the requests' keys is gone: what the request was to start could not be noted, and was not started");
    // Work that was begun in time is gone on with: its key says so since.
    if (!before.begins && wasSilent(key)) {
      throw new GatewayError({ code: ErrorCode.GATEWAY_NOT_READY, message: "The gateway was suspended, or cut off from the library, while it held this request: another may have answered for it meanwhile. Nothing was started with this key. Send the request again with a new key, unless you have sent one for this work already: that one does it." });
    }
    key.beatAt = Math.max(key.beatAt, at);
  });
  key.noted = noted.catch(() => { Object.assign(key, before); });
  await noted;
}

/** Say, before it is started, that work is about to be which can be done in part before it is refused: a refusal after this keeps the key, as one after `workStarted`. */
export async function workBegins(request: FastifyRequest, started: Started): Promise<void> {
  await workStarts(request, started);
  const key = taken.get(request);
  if (key) key.began = true;
}

/** Say that some of the work is done: a refusal after this keeps the key, whatever its status, since a repeat would do it again. */
export async function workStarted(request: FastifyRequest, started?: Started): Promise<void> {
  const key = taken.get(request);
  if (!key) return;
  key.began = true;
  await workStarts(request, started);
}

/**
 * Say that nothing is left of what was noted as about to start: a failure (500)
 * after this lets the key go, and a client is told that a new one is safe. Only
 * where that is certain, as of a unit that is made whole or not at all.
 */
export function workLeftNothing(request: FastifyRequest): void {
  const key = taken.get(request);
  if (!key) return;
  key.begins = false;
  key.started = [];
}

/** Say that some of what was noted as about to start is left: whatever is answered after this keeps the key. */
export function workLeftSome(request: FastifyRequest): void {
  const key = taken.get(request);
  if (key) key.began = true;
}

const hash = (...parts: string[]): string => {
  const sum = createHash("sha256");
  for (const part of parts) sum.update(`${Buffer.byteLength(part)}:`).update(part);
  return sum.digest("hex");
};

/** A value as JSON, each object's fields in one order: a client that writes them in another sends the same body. */
const inOrder = (value: unknown): string => JSON.stringify(value ?? null, (_name, held: unknown) =>
  (held && typeof held === "object" && !Array.isArray(held) ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : 1))) : held));

const isAnswer = (value: unknown): value is Answer => {
  const answer = value as Answer | null;
  return typeof answer === "object" && answer !== null && Number.isInteger(answer.status) && typeof answer.body === "string" && (answer.type === null || typeof answer.type === "string");
};

/** What a key's file says; null when it says nothing that can be used (cut short, or not one of these, or no file at all), undefined when it is gone. A link is refused, and a pipe is not waited for. */
async function readKept(file: string): Promise<Kept | null | undefined> {
  let text: string;
  try {
    text = await readFile(file, { encoding: "utf-8", flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new EngineFolderRefused(file);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (["EISDIR", "EAGAIN", "ENXIO"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  try {
    const kept = JSON.parse(text) as Kept | null;
    if (!kept || typeof kept.request !== "string" || typeof kept.takenAt !== "string" || !Array.isArray(kept.started) || !kept.by || !(kept.answer === null || isAnswer(kept.answer))) return null;
    return kept;
  } catch {
    return null;
  }
}

/** Make a key's file, or say that there is one: made whole or not at all, by one alone. */
async function take(level: string, name: string, kept: Kept): Promise<boolean> {
  const file = join(await makeEngineFolder(level, REQUESTS_DIR), name);
  let handle;
  try {
    handle = await open(file, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    await handle.writeFile(JSON.stringify(kept));
  } catch (error) {
    // Nothing was started with it.
    await rm(file, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
  return true;
}

/** What a key's file is made of. */
const recordOf = ({ request, route, takenAt, by, begins, started, answer, done, freed = null }: Kept): string =>
  JSON.stringify({ request, route, takenAt, by, begins, started, answer, done, freed } satisfies Kept);

/** Put `text` in place of a key's file, whole, and say that it is there; false, and nothing done, where its folder has gone. */
async function replace(level: string, file: string, text: string, at?: Date): Promise<boolean> {
  if (!(await engineFolder(level, REQUESTS_DIR))) return false; // looked at each time: the work may be long
  const temporary = temporaryFor(file);
  try {
    await writeFile(temporary, text, { flag: "wx" });
    if (at) await utimes(temporary, at, at);
    await rename(temporary, file);
    return true;
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Write a key's file over with what is known of its request now. */
const write = (key: Taken): Promise<boolean> => replace(key.level, key.file, recordOf(key));

/**
 * Whether the gateway that took a key is still at work on it. On this machine its
 * process says; on another, or where a process id may have been given again,
 * the last beat does.
 */
async function isAlive(file: string, { host, pid, id }: Owner): Promise<boolean> {
  const here = living.get(id);
  if (here) return here.has(file); // one it has not at work is one whose answer it could not write
  if (host === hostname()) {
    if (pid === process.pid) return false; // this process, before it was this one
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    }
  }
  const beat = await lstat(file).catch(() => null);
  return beat !== null && Date.now() - beat.mtimeMs < GONE_MS;
}

/** Each key's file at a level with its time and size, the latest first; with `temporary`, the files keys are written through instead, which are none. */
async function filesOf(level: string, temporary = false): Promise<{ file: string; at: number; size: number }[]> {
  const dir = await engineFolder(level, REQUESTS_DIR);
  const names = (dir ? await readdir(dir) : []).filter((name) => (temporary ? isWriteTemporary(name) : KEY_FILE.test(name)));
  const files = await Promise.all(names.map(async (name) => {
    const stat = await lstat(join(dir!, name)).catch(() => null);
    return stat?.isFile() ? [{ file: join(dir!, name), at: stat.mtimeMs, size: stat.size }] : [];
  }));
  return files.flat().sort((a, b) => b.at - a.at);
}

/** Whether a key was let go: nothing was started with it, and it holds nothing but that. */
const isFreed = (kept: Kept | null | undefined): boolean => typeof kept?.freed === "number";

/**
 * Take the answers of a level's oldest keys away until all its keys take
 * TRIMMED_TO, and say what they take then. The key stays, with the status it
 * was answered with: its work is not done again. One at work has no answer to
 * take away, and is left as it is. Those let go are not counted: refusals, which
 * cost nothing, would take away the answers of paid work.
 */
async function makeRoom(level: string): Promise<number> {
  const all = await filesOf(level);
  const sum = (some: typeof all) => some.reduce((total, { size }) => total + size, 0);
  if (sum(all) <= MOST_LEVEL) return sum(all);
  const files: typeof all = [];
  for (const each of all) if (!isFreed(await readKept(each.file))) files.push(each);
  let total = sum(files);
  if (total <= MOST_LEVEL) return total;
  for (const { file, at, size } of files.reverse()) {
    if (total <= TRIMMED_TO) break;
    const kept = await readKept(file);
    if (!kept?.answer) continue;
    const text = recordOf({ ...kept, answer: null, done: kept.answer.status });
    await replace(level, file, text, new Date(at)); // as old as it was
    total -= size - Buffer.byteLength(text);
  }
  return total;
}

/**
 * Remove the keys past both bounds: older than KEEP_MS, and not among the
 * level's KEEP_LATEST; and what a gateway killed in a write left, once as old.
 * One let go takes no place among those: it would push out one that holds paid
 * work, and goes once old whatever its number. One that goes meanwhile was
 * another's to remove.
 */
async function removeOld(level: string): Promise<void> {
  const before = Date.now() - KEEP_MS;
  const files = await filesOf(level);
  const old = files.length > KEEP_LATEST && files.at(-1)!.at < before ? files : []; // else none is past both, and none is read
  let holding = 0;
  for (const { file, at } of old) {
    const freed = isFreed(await readKept(file));
    if (!freed) holding += 1;
    if (at < before && (freed || holding > KEEP_LATEST)) await rm(file, { force: true });
  }
  for (const { file, at } of await filesOf(level, true)) if (at < before) await rm(file, { force: true });
}

/**
 * The lines of a record of a unit, and whether they are all it says: only a
 * record that is not there, or that is read whole, proves by what it does not
 * say. One that cannot be read, or has a line cut short, proves nothing.
 */
async function recordOfUnit(file: string): Promise<{ lines: Record<string, unknown>[]; whole: boolean }> {
  let text: string;
  try {
    text = await readFile(file, "utf-8");
  } catch (error) {
    return { lines: [], whole: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
  const lines = parseJournal(text) as unknown as Record<string, unknown>[];
  // One that took the place of a journal set aside does not say what that one did (ADR-0142).
  if (lines[0]?.type === SET_ASIDE) return { lines, whole: false };
  return { lines, whole: lines.length === text.split(/\r?\n/).filter((line) => line.trim() !== "").length };
}

/** What the unit's records say became of what a request had started. */
async function whatBecameOf(level: string, { route, started, takenAt }: Kept): Promise<RequestStarted[]> {
  // Runs and stages are a unit's, and its journal says what became of them. A channel's or a series' request starts neither: theirs is not read.
  const journal = started.some(({ what }) => what === "run" || what === "stage") ? await recordOfUnit(join(level, JOURNAL_RELATIVE_PATH)) : { lines: [], whole: true };
  const became: RequestStarted[] = [];
  for (const { what, id } of started) {
    if (what === "footage") became.push({ what, id, state: "completed" });
    // Whole or not at all, but for an episode the runtime makes file by file.
    if (what === "unit") became.push({ what, id, state: await atUnit(level, route, id).then((at) => (at === null ? "not-started" : route === INIT ? "not-known" : at === "unit" ? "completed" : "not-started"), () => "not-known" as const) });
    if (what === "run") {
      const line = journal.lines.find((event) => event.type === "tool-run" && (event.data as { correlationId?: unknown }).correlationId === id);
      became.push({ what, id, state: line ? (line.data as { outcome: "completed" }).outcome : "not-known" });
    }
    if (what === "message") {
      const session = await recordOfUnit(join(level, AGENT_SESSION_PATH));
      // Its entry is written before the agent is handed it.
      became.push({ what, id, state: session.lines.some((entry) => entry.id === id) ? turnOf(session.lines, id) : session.whole ? "not-started" : "not-known" });
    }
  }
  // The attempts a stage's run, or the pipeline's, opened since: the runtime gives them their ids.
  const stage = started.find(({ what }) => what === "stage");
  if (stage) {
    const already = became.length;
    for (const event of journal.lines) {
      const { stageId, leaseId } = (event.data ?? {}) as { stageId?: string; leaseId?: string };
      if (event.type !== "stage-leased" || !stageId || !leaseId || String(event.at) < takenAt || (stage.id !== EVERY_STAGE && stage.id !== stageId)) continue;
      const end = journal.lines.find(({ type, data }) => /^stage-(completed|failed|released)$/.test(String(type)) && (data as { leaseId?: unknown }).leaseId === leaseId);
      became.push({ what: "stage", id: stageId, attempt: leaseId, state: end ? (String(end.type).slice("stage-".length) as "completed") : "not-known" });
    }
    // An attempt is in the journal before anything is performed.
    if (became.length === already) became.push({ what: "stage", id: stage.id, state: journal.whole ? "not-started" : "not-known" });
  }
  return became;
}

/** What has a unit's place in the library, by its names with `/` between: the unit a route makes, what the listing shows there instead, or nothing (null). */
async function atUnit(root: string, route: string, id: string): Promise<"unit" | NameHolder | null> {
  const [channel, series, episode] = id.split("/");
  const place = workspacePath(root, { channel, series, episode });
  const { kind, file } = MADE_BY[route]!;
  const isThere = (at: string) => lstat(at).then(() => true, (error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR"].includes(error.code ?? "")) return false;
    throw error;
  });
  if (!(await isThere(place))) return null;
  if (await isThere(join(place, file))) return "unit";
  const shown = shownAt(root, kind, place);
  if (shown === null) throw new Error("what has the unit's place could not be looked at");
  return shown;
}

/** What is known, and what is not, of a unit that was to be made by a gateway that is gone. */
function saidOfUnit(unit: RequestStarted | undefined, placed: "unit" | NameHolder | null): string {
  if (!unit) return "Whether a unit was made is not known: look in the library for it first. A new key makes no second one of its name.";
  if (unit.state === "completed") return `${unit.id} is in the library, made by this request or by another. What comes after a unit is made is not known: whether a scene has the place in its film's sequence that was asked for, whether a style asked for is applied. Open it, and look at it. Asking for it again makes nothing.`;
  if (unit.state === "not-started") {
    if (placed === null || placed === "unit") return `${unit.id} was not made: send a new key to have it made.`;
    if (placed === "folder") return `${unit.id} was not made, and a file or folder that is no unit has its name: look at what is in it, and move it away or remove it, then send a new key.`;
    return `${unit.id} was not made by this request, and ${unit.id} is ${inWordsOf(placed)} of the library: look at it, or send a new key with another name.`;
  }
  return `Whether ${unit.id} was made whole is not known: look at it first. A new key makes no second one.`;
}

/** How the turn a person's message began ended, by the session's record: the first turn open is the one an end ends (ADR-0064). */
function turnOf(entries: Record<string, unknown>[], message: string): RequestStarted["state"] {
  const open: unknown[] = [];
  for (const { kind, answers, outcome } of entries) {
    if (kind === "turn-start") open.push(answers);
    if (kind !== "turn-end") continue;
    if (answers === undefined ? open.shift() === message : answers === message) {
      return outcome === "done" ? "completed" : outcome === "stopped" ? "cancelled" : "failed";
    }
  }
  return "not-known";
}

/** Whether what a request was answered leaves its key taken. */
function keeps(key: Taken, { status }: Answer): boolean {
  return key.began || status < 400 || (key.begins && status >= 500 && status !== 503);
}

/**
 * An error's body that says what became of its request's key: in the `details` of
 * the one shape, or beside the fields of a body of another (a message the agent
 * did not take). One that says it already, as an answer given again, is left
 * as it is.
 */
function withState(reply: FastifyReply, payload: unknown, state: RequestKeyState): unknown {
  if (reply.statusCode < 400 || typeof payload !== "string" || !String(reply.getHeader("content-type") ?? "").includes("json")) return payload;
  let body: { error?: unknown; details?: object; requestKey?: unknown } | null;
  try {
    body = JSON.parse(payload) as typeof body;
  } catch {
    return payload;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return payload;
  if (!("error" in body)) return body.requestKey === undefined ? JSON.stringify({ ...body, requestKey: state }) : payload;
  return body.details && "requestKey" in body.details ? payload : JSON.stringify({ ...body, details: { ...body.details, requestKey: state } });
}

/** Where a unit asked for is read: the listing it is in, its film's tree, or the episode begun. */
const madeAt = (path: string): string => path.replace(/^(\/api\/films\/[^/]+)\/scenes(\/.*)?$/, "$1/tree").replace(/\/init$/, "/manifest");

/** Where a client reads what a route's work made, for an answer that is not kept: from the address it was asked at. */
function readAt(request: FastifyRequest, { route, started }: Kept): string {
  const path = request.url.split("?", 1)[0]!;
  if (MAKES.has(route)) return madeAt(path);
  const run = started.find(({ what }) => what === "run");
  if (run) return `${path}/${run.id}`;
  if (path.endsWith("/agent/messages")) return path.replace(/messages$/, "session");
  return path.replace(/\/reviews\/[^/]+\/messages$|\/music\/render$|\/cut\/render$|(?:\/stages\/[^/]+)?\/execute$/, (tail) =>
    (tail.startsWith("/reviews") ? tail.slice(0, -"/messages".length) : tail.startsWith("/music") ? "/music" : tail.startsWith("/cut") ? "/cut" : "/status"));
}

/** Serve the key on every route that takes one. Registered after the hooks that say who asks and hold the unit's names, and before any that does something for the request. */
export function registerRequestKeys(app: FastifyInstance, { root }: { root: string }): void {
  const routes = new Set(REQUEST_KEY_ROUTES);
  const flights = new Map<string, Flight>();
  /** How many keys were taken at each level since the last look for old ones. */
  const looked = new Map<string, number>();
  /** What each level's keys take, as far as this gateway has added to them since it looked. */
  const sizes = new Map<string, Promise<number>>();
  const me: Owner = { host: hostname(), pid: process.pid, id: randomUUID() };
  living.set(me.id, flights);
  app.addHook("onClose", async () => { living.delete(me.id); });

  // Said in each route's schema, from here: a route that joins the list says it too.
  app.addHook("onRoute", (route) => {
    if (![route.method].flat().some((method) => routes.has(`${method} ${route.url}`))) return;
    const schema = (route.schema ?? {}) as { description?: string; headers?: { properties?: object } };
    route.schema = {
      ...schema,
      description: `${schema.description ?? ""} Takes ${REQUEST_KEY_HEADER} (RequestKey in gateway-error.schema.json): a repeat with the same key gets the first request's answer, with ${REPLAYED_HEADER}: true, and starts nothing; refused as RequestKeyRefusal. An error to a request with one says in details.requestKey whether the key is kept, freed or not-taken (KeyedRefusal).`.trim(),
      headers: {
        type: "object",
        ...schema.headers,
        properties: {
          ...schema.headers?.properties,
          // Its shape is asked by the hook, once it is known who asks, and refused with a code of its own.
          [REQUEST_KEY_HEADER.toLowerCase()]: { type: "string", description: "Made once by the client for one piece of work: 16 to 128 letters, digits, `.`, `_`, `:` and `-`." },
        },
      },
    } as typeof route.schema;
  });

  const refuse = (reply: FastifyReply, status: number, error: RequestKeyErrorCode, message: string, details: NonNullable<RequestKeyRefusal["details"]> & { requestKey: RequestKeyState }, options: { retryable?: boolean } = {}) =>
    refuseInOneShape(reply, status, error, message, { header: REQUEST_KEY_HEADER, ...details }, options);

  const reused = (reply: FastifyReply, requestKey: RequestKeyState, takenAt?: string) =>
    refuse(reply, 422, "REQUEST_KEY_REUSED", `This ${REQUEST_KEY_HEADER} was sent before with another request: a key is one piece of work's. Nothing was started; make a new key for this one.`, { ...(takenAt ? { takenAt } : {}), requestKey });

  const again = (reply: FastifyReply, { status, type, body }: Answer) => {
    void reply.status(status).header(REPLAYED_HEADER, "true");
    // A page of another origin reads the headers named here, and this one only an answer given again has.
    const exposed = reply.getHeader("access-control-expose-headers");
    if (exposed) void reply.header("access-control-expose-headers", `${String(exposed)}, ${REPLAYED_HEADER}`);
    if (type !== null) void reply.header("content-type", type);
    return reply.send(body);
  };

  /** The folder of the level a request is of, when it is there: one that is not is its route's to refuse. The library's own for one that makes a unit. */
  const levelOf = async (request: FastifyRequest, route: string): Promise<string | null> => {
    if (MAKES.has(route)) return root;
    const { film, scene, shot, channel, series, episode } = request.params as Record<string, string | undefined>;
    try {
      const at = workspacePath(root, film === undefined ? { channel, series, episode } : { channel: film, series: scene ?? SELF, episode: shot ?? SELF });
      return (await stat(at)).isDirectory() ? at : null;
    } catch (error) {
      if (error instanceof UnitNameError || ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
      throw error;
    }
  };

  app.addHook("preHandler", async (request, reply) => {
    const route = `${request.method} ${request.routeOptions.url ?? ""}`;
    const key = request.headers[REQUEST_KEY_HEADER.toLowerCase()];
    if (key === undefined || !routes.has(route)) return;
    if (!isRequestKey(key)) {
      return refuse(reply, 400, "REQUEST_KEY_MALFORMED", `The ${REQUEST_KEY_HEADER} is not one this gateway takes: 16 to 128 letters, digits, \`.\`, \`_\`, \`:\` and \`-\`, made once for one piece of work, as a UUID is. Nothing was started.`, { requestKey: "not-taken" });
    }
    const level = await levelOf(request, route);
    if (level === null) return;

    let asked: string;
    try {
      asked = hash(route, inOrder(request.params), inOrder(request.body));
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return refuseInOneShape(reply, 400, ErrorCode.BAD_REQUEST, "The body is nested too deep to be told from another. Nothing was started.");
    }
    // The credential's too: what the operator was answered is not the agent's to read by sending the operator's key.
    const name = `${hash(request.principal, key)}.json`;
    const file = join(level, REQUESTS_DIR, name);

    const atWork = (since: { takenAt?: string }) => {
      void reply.header("retry-after", String(ASK_AGAIN_SECONDS));
      return refuse(reply, 409, "REQUEST_KEY_AT_WORK", `The request with this ${REQUEST_KEY_HEADER} is at work${since.takenAt ? ` since ${since.takenAt}` : ""}, in another gateway on this library. Nothing was started now: wait, and send this same request with this same key again for its answer.`, { ...since, requestKey: "kept" }, { retryable: true });
    };
    /** How often the key was found changed once its gateway was gone. */
    let changed = 0;

    for (;;) {
      const flight = flights.get(file);
      if (flight) {
        if (flight.request !== asked) return reused(reply, "kept");
        const answer = await flight.over;
        if (answer) {
          states.set(request, "kept");
          return again(reply, answer);
        }
        continue;
      }

      // From here to the answer the key is this request's: set with nothing awaited since it was asked for.
      let settle!: (answer: Answer | null) => void;
      const over = new Promise<Answer | null>((resolve) => { settle = resolve; });
      flights.set(file, { request: asked, over });
      const end = (answer: Answer | null) => {
        flights.delete(file);
        settle(answer);
      };
      const kept: Kept = { request: asked, route, takenAt: new Date().toISOString(), by: me, begins: false, started: [], answer: null, done: null, freed: null };
      try {
        if (await take(level, name, kept)) {
          const key: Taken = { ...kept, level, file, end, began: false, noted: Promise.resolve(), beat: setInterval(() => beatOf(key), BEAT_MS), beatAt: Date.parse(kept.takenAt), silent: false };
          key.beat.unref();
          taken.set(request, key);
          const count = looked.get(level) ?? 0;
          looked.set(level, (count + 1) % LOOK_EVERY);
          if (count === 0) removeOld(level).catch((error: unknown) => { request.log.warn({ err: error }, "old keys of requests could not be removed"); });
          return;
        }
        const before = await readKept(file);
        end(null);
        if (before === undefined) continue; // given back meanwhile, by another gateway on the library
        if (before && before.request !== asked) return reused(reply, isFreed(before) ? "freed" : "kept", before.takenAt);
        states.set(request, "kept"); // an answer kept from before says nothing of its key itself
        if (before?.answer) return again(reply, before.answer);
        const since = before ? { takenAt: before.takenAt } : {};
        if (before && isFreed(before)) {
          return refuse(reply, 409, "REQUEST_KEY_LET_GO", `A request with this ${REQUEST_KEY_HEADER} was refused, ${before.freed}, before anything was started, and the key was let go. Nothing was started now, nor will be with this key: send the request with a new key.`, { ...since, status: before.freed!, requestKey: "freed" });
        }
        if (before?.done) {
          return refuse(reply, 409, "REQUEST_KEY_ANSWER_NOT_KEPT", `The work of this ${REQUEST_KEY_HEADER} was done, and answered ${before.done}; that answer was too large to keep, or made room for later ones. Nothing was started now: what it made is read at ${readAt(request, before)}${before.started.some(({ what }) => what === "run") ? ", for as long as this gateway holds the run; after that the unit's journal has its line" : ""}.`, { ...since, status: before.done, read: readAt(request, before), requestKey: "kept" });
        }
        if (before && await isAlive(file, before.by)) return atWork(since);
        // Its gateway is gone, and may have begun the work, done it and answered since the file was read: only what it says now is what it left.
        const now = await readKept(file);
        if ((now && recordOf(now)) !== (before && recordOf(before))) {
          // What a gateway that is gone left does not change: one that goes on changing is somebody's.
          if ((changed += 1) < JUDGED_AT_MOST) continue;
          return atWork(since);
        }
        const started = before ? await whatBecameOf(level, before) : [];
        // Known only where the work is noted before it starts: a record says so, or there is none that it was about to.
        const unit = started.find(({ what }) => what === "unit");
        const placed = unit ? await atUnit(level, route, unit.id).catch(() => null) : null;
        const work = before && (!before.begins || (started.length > 0 && started.every(({ state }) => state === "not-started"))) ? "not-begun" : "not-known";
        return refuse(reply, 409, "REQUEST_KEY_UNANSWERED", `A request with this ${REQUEST_KEY_HEADER} was taken${before ? ` at ${before.takenAt}` : ""}, and its answer is not known: the gateway that took it is gone, or could not write it. Nothing was started now, nor will be with this key. ${MAKES.has(route) && (unit || work === "not-known") ? saidOfUnit(unit, placed) : work === "not-begun"
          ? "Its work had not begun: send a new key to have it done."
          : "Whether its work was done is not known, and it may have been paid for: look first at what the unit has, and at `details.started`. A new key has the work done again, and may pay for it twice."}`, { ...since, ...(before ? { started } : {}), work, requestKey: work === "not-begun" ? "freed" : "kept" });
      } catch (error) {
        end(null);
        throw error;
      }
    }
  });

  // The body as it goes: this is after the hook that says the correlation id in a refusal.
  app.addHook("onSend", async (request, reply, sent) => {
    if (request.headers[REQUEST_KEY_HEADER.toLowerCase()] === undefined || !routes.has(`${request.method} ${request.routeOptions.url ?? ""}`)) return sent;
    const key = taken.get(request);
    if (!key) return withState(reply, sent, states.get(request) ?? "not-taken");
    taken.delete(request);
    clearInterval(key.beat);
    const status = reply.statusCode;
    const type = reply.getHeader("content-type");
    const answerOf = (payload: unknown): Answer => ({
      status,
      type: type === undefined ? null : String(type),
      body: typeof payload === "string" ? payload : Buffer.isBuffer(payload) ? payload.toString("utf-8") : "",
    });
    await key.noted;
    const keeping = keeps(key, answerOf(sent));
    // That it was let go is said once it is written, and not before: until then a late request could start its work.
    let state: RequestKeyState = keeping ? "kept" : "not-taken";
    let payload = keeping ? withState(reply, sent, state) : sent;
    try {
      if (keeping) {
        const answer = answerOf(payload);
        const text = recordOf(Buffer.byteLength(answer.body) <= MOST_ANSWER ? { ...key, answer } : { ...key, done: status });
        await replace(key.level, key.file, text);
        // One look at a time for a level: the first counts what is there, and each after adds its own.
        const known = sizes.get(key.level);
        const size = (known ? known.then((sum) => sum + Buffer.byteLength(text)) : makeRoom(key.level)).then((sum) => (sum > MOST_LEVEL ? makeRoom(key.level) : sum));
        sizes.set(key.level, size);
        size.catch((error: unknown) => {
          sizes.delete(key.level);
          request.log.warn({ err: error }, "the answers of old keys could not make room");
        });
      }
      else if (await replace(key.level, key.file, recordOf({ ...key, begins: false, started: [], freed: status }))) state = "freed";
    } catch (error) {
      // Whatever was done, the answer goes out; a repeat finds the key taken with no answer, and starts nothing.
      request.log.warn({ err: error }, "what became of a request with a key could not be kept");
    } finally {
      if (!keeping) payload = withState(reply, sent, state);
      states.set(request, state);
      key.end(answerOf(payload));
    }
    return payload;
  });
}
