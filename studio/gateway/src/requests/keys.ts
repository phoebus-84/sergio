// ---------------------------------------------------------------------------
// A request that starts paid or long work is made once (ADR-0103, #333)
// ---------------------------------------------------------------------------
// A request can reach the gateway twice and be sent once: a browser's network
// stack sends it again when a connection is cut before any of the answer came,
// and so may a proxy or a client's library. For a turn of the agent, a render
// or a tool that spends, the second is a second piece of work.
//
// So a client makes a key for one piece of work and sends it in a header
// (contracts request-key.mjs, which lists the routes that take one). All of
// them are served here, by one pair of hooks: a route does nothing for it,
// but say where its work begins, and what it is, which only it knows
// (`workStarted`).
//
//  - Before the handler, the key is taken: a file made exclusively, so one
//    request alone has it, whichever gateway on the library asks. A second
//    request while the first is at work waits for its answer.
//  - Before the answer is sent, it is written beside the key, whether or not
//    anybody is still there to read it. A second request gets it to the letter.
//  - A key whose request has no answer (the gateway was killed at work) stays
//    taken: a repeat is told what it had started, as far as the unit's records
//    know, and the work is not done again unasked.
//  - A refusal that started nothing gives the key back.
//
// The keys are in the folder of the level whose work they started, `.requests`,
// one of the engine's own (contracts engine-folder.mjs: a link there is
// refused), a file a key, named by its hash: so looking one up costs the same
// among any number, and they go where the unit goes and when it goes. Those
// older than 30 days are let go, but for the level's latest 1000. The key
// itself is written nowhere, logged nowhere and said in no answer: a client
// may have made it of something it should not.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { EngineFolderRefused, engineFolder, makeEngineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { REQUESTS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { AGENT_SESSION_PATH, SELF, UnitNameError, workspacePath } from "@studio/contracts/src/layout.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, isRequestKey } from "@studio/contracts/src/request-key.mjs";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import type { RequestKeyErrorCode, RequestKeyRefusal, RequestStarted } from "@studio/contracts/bindings/ts/gateway-error.ts";
import { ErrorCode, refuse as refuseInOneShape } from "../errors/index.js";

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;
const FILM_UNIT = "/api/films/:film/units/:scene/:shot";
const FILE = "changes the level's files at once and spends nothing; what it replaces is kept, and a name taken is refused";
const DECISION = "writes a decision, which the state it is about holds: the same one again changes nothing that runs";
const MADE_ONCE = "makes a unit once (ADR-0083): a repeat is refused, its name taken";
const EVALUATES = "evaluates a piece in moments and writes nothing";
const STYLE = "writes a style's files at once and spends nothing";

/** The other routes that are posted to, and why a repeat of each starts no second piece of paid or long work. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  "POST /api/channels": MADE_ONCE,
  [`POST ${CHANNEL}/series`]: MADE_ONCE,
  [`POST ${SERIES}/episodes`]: MADE_ONCE,
  "POST /api/films": MADE_ONCE,
  "POST /api/films/:film/scenes": MADE_ONCE,
  "POST /api/films/:film/scenes/:scene/shots": MADE_ONCE,
  [`POST ${UNIT}/init`]: "makes an episode, and leaves one that is there as it is",
  ...Object.fromEntries([CHANNEL, SERIES, UNIT].flatMap((level) => [
    ...["files", "upload", "move", "revisions/restore"].map((tail) => [`POST ${level}/${tail}`, FILE]),
    [`POST ${level}/music/check`, EVALUATES],
  ])),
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
  [`POST ${UNIT}/space/free`]: "drops what the same rule names: a second finds it gone",
  [`POST ${UNIT}/agent/stop`]: "stops a turn: a second finds none",
  [`POST ${FILM_UNIT}/cut/accept`]: DECISION,
  [`POST ${FILM_UNIT}/cut/assemble`]: "makes a cut's document in moments and spends nothing; `expectedRevision`, when it is sent, refuses a second",
  [`POST ${FILM_UNIT}/cut/frame`]: "draws one frame into a cache, about a second's work, at each move of a playhead: a key each would be kept for good",
  "POST /api/styles": STYLE,
  "POST /api/style/:project/:series": STYLE,
  "POST /api/style/:project/:series/renew": STYLE,
  "POST /api/pi/start": "opens a unit's session with the agent, one a unit: a second is answered with it, and no turn begins",
  "POST /api/pi/stop": "stops a session: a second finds none",
  "POST /api/keys/:provider/check": "asks a provider whether it takes a key, with nothing to make; the answer is kept a while",
  "POST /api/library/signatures": "signs addresses, and writes nothing",
};

/** The stage of a run of the whole pipeline: whichever it comes to. */
export const EVERY_STAGE = "*";

/** How long a key is kept, whatever their number: a client does not send one again so late. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How many of a level's latest keys are kept, whatever their age. */
export const KEEP_LATEST = 1000;
/** How many keys are taken at a level between two looks for those to let go. */
const LOOK_EVERY = 100;

/** What a request had started, by its route: a record that a repeat can be told of. */
export interface Started {
  what: "message" | "run" | "stage" | "footage";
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
  started: Started[];
  answer: Answer | null;
}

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
  began: boolean;
  /** What was asked to be noted so far, in order. */
  noted: Promise<void>;
}

/** The key each request at work here took. */
const taken = new WeakMap<object, Taken>();

/**
 * Say that the work a request asked for has begun: a refusal after this keeps
 * the key, whatever its status, since a repeat would do again what was done.
 * A success, and a failure that is not a refusal (500), keep it without this.
 * With what was started, it is noted beside the key, for whoever asks again
 * after the gateway stopped without an answer: resolved once it is.
 */
export async function workStarted(request: FastifyRequest, started?: Started): Promise<void> {
  const key = taken.get(request);
  if (!key) return;
  key.began = true;
  if (!started) return;
  key.started.push(started);
  key.noted = key.noted.then(() => write(key, null)).catch((error: unknown) => {
    request.log.warn({ err: error }, "what a request with a key started could not be noted");
  });
  await key.noted;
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

/** What a key's file says; null when it says nothing that can be used (cut short, or not one of these), undefined when it is gone. A link is refused. */
async function readKept(file: string): Promise<Kept | null | undefined> {
  let text: string;
  try {
    text = await readFile(file, { encoding: "utf-8", flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new EngineFolderRefused(file);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const kept = JSON.parse(text) as Kept | null;
    if (!kept || typeof kept.request !== "string" || typeof kept.takenAt !== "string" || !Array.isArray(kept.started) || !(kept.answer === null || isAnswer(kept.answer))) return null;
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

/** Write a key's file over with what is known of its request now; nothing where its folder has gone. */
async function write({ level, file, request, route, takenAt, started }: Taken, answer: Answer | null): Promise<void> {
  if (!(await engineFolder(level, REQUESTS_DIR))) return; // looked at each time: the work may be long
  const temporary = temporaryFor(file);
  try {
    await writeFile(temporary, JSON.stringify({ request, route, takenAt, started, answer } satisfies Kept), { flag: "wx" });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Let go the keys past both bounds: older than KEEP_MS, and not among the
 * level's KEEP_LATEST. A file that a gateway killed in a write left goes as an
 * old key does. One that goes meanwhile was another's to remove.
 */
async function letOldGo(level: string): Promise<void> {
  const dir = await engineFolder(level, REQUESTS_DIR);
  const names = dir ? await readdir(dir) : [];
  if (names.length <= KEEP_LATEST) return;
  const aged = (await Promise.all(names.map(async (name) => {
    const stat = await lstat(join(dir!, name)).catch(() => null);
    return stat?.isFile() ? [{ name, at: stat.mtimeMs }] : [];
  }))).flat().sort((a, b) => b.at - a.at);
  const before = Date.now() - KEEP_MS;
  for (const { name, at } of aged.slice(KEEP_LATEST)) if (at < before) await rm(join(dir!, name), { force: true });
}

/** What the unit's records say became of what a request had started. */
async function whatBecameOf(level: string, { started, takenAt }: Kept): Promise<RequestStarted[]> {
  const lines = async (file: string) => parseJournal(await readFile(join(level, file), "utf-8").catch(() => "")) as unknown as Record<string, unknown>[];
  const journal = await lines(JOURNAL_RELATIVE_PATH);
  const became: RequestStarted[] = [];
  for (const { what, id } of started) {
    if (what === "footage") became.push({ what, id, state: "completed" });
    if (what === "run") {
      const line = journal.find((event) => event.type === "tool-run" && (event.data as { correlationId?: unknown }).correlationId === id);
      became.push({ what, id, state: line ? (line.data as { outcome: "completed" }).outcome : "not-known" });
    }
    if (what === "message") became.push({ what, id, state: turnOf(await lines(AGENT_SESSION_PATH), id) });
  }
  // The attempts a stage's run, or the pipeline's, opened since: the runtime gives them their ids.
  const stage = started.find(({ what }) => what === "stage");
  if (stage) {
    for (const event of journal) {
      const { stageId, leaseId } = (event.data ?? {}) as { stageId?: string; leaseId?: string };
      if (event.type !== "stage-leased" || !stageId || !leaseId || String(event.at) < takenAt || (stage.id !== EVERY_STAGE && stage.id !== stageId)) continue;
      const end = journal.find(({ type, data }) => /^stage-(completed|failed|released)$/.test(String(type)) && (data as { leaseId?: unknown }).leaseId === leaseId);
      became.push({ what: "stage", id: stageId, attempt: leaseId, state: end ? (String(end.type).slice("stage-".length) as "completed") : "not-known" });
    }
  }
  return became;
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
function keeps(key: Taken, status: number): boolean {
  return key.began || status < 400 || (status >= 500 && status !== 503);
}

/** Serve the key on every route that takes one. Registered after the hooks that say who asks and hold the unit's names, and before any that does something for the request. */
export function registerRequestKeys(app: FastifyInstance, { root }: { root: string }): void {
  const routes = new Set(REQUEST_KEY_ROUTES);
  const flights = new Map<string, Flight>();
  /** How many keys were taken at each level since the last look for old ones. */
  const looked = new Map<string, number>();

  // Said in each route's schema, from here: a route that joins the list says it too.
  app.addHook("onRoute", (route) => {
    if (![route.method].flat().some((method) => routes.has(`${method} ${route.url}`))) return;
    const schema = (route.schema ?? {}) as { description?: string; headers?: { properties?: object } };
    route.schema = {
      ...schema,
      description: `${schema.description ?? ""} Takes ${REQUEST_KEY_HEADER} (RequestKey in gateway-error.schema.json): a repeat with the same key gets the first request's answer, with ${REPLAYED_HEADER}: true, and starts nothing; refused as RequestKeyRefusal.`.trim(),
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

  const refuse = (reply: FastifyReply, status: number, error: RequestKeyErrorCode, message: string, details: NonNullable<RequestKeyRefusal["details"]> = {}) =>
    refuseInOneShape(reply, status, error, message, { header: REQUEST_KEY_HEADER, ...details });

  const reused = (reply: FastifyReply, takenAt?: string) =>
    refuse(reply, 422, "REQUEST_KEY_REUSED", `This ${REQUEST_KEY_HEADER} was sent before with another request: a key is one piece of work's. Nothing was started; make a new key for this one.`, takenAt ? { takenAt } : {});

  const again = (reply: FastifyReply, { status, type, body }: Answer) => {
    void reply.status(status).header(REPLAYED_HEADER, "true");
    // A page of another origin reads the headers named here, and this one only an answer given again has.
    const exposed = reply.getHeader("access-control-expose-headers");
    if (exposed) void reply.header("access-control-expose-headers", `${String(exposed)}, ${REPLAYED_HEADER}`);
    if (type !== null) void reply.header("content-type", type);
    return reply.send(body);
  };

  /** The folder of the level a request is of, when it is there: one that is not is its route's to refuse. */
  const levelOf = async (request: FastifyRequest): Promise<string | null> => {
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
      return refuse(reply, 400, "REQUEST_KEY_MALFORMED", `The ${REQUEST_KEY_HEADER} is not one this gateway takes: 16 to 128 letters, digits, \`.\`, \`_\`, \`:\` and \`-\`, made once for one piece of work, as a UUID is. Nothing was started.`);
    }
    const level = await levelOf(request);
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

    for (;;) {
      const flight = flights.get(file);
      if (flight) {
        if (flight.request !== asked) return reused(reply);
        const answer = await flight.over;
        if (answer) return again(reply, answer);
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
      const kept: Kept = { request: asked, route, takenAt: new Date().toISOString(), started: [], answer: null };
      try {
        if (await take(level, name, kept)) {
          taken.set(request, { ...kept, level, file, end, began: false, noted: Promise.resolve() });
          const count = looked.get(level) ?? 0;
          looked.set(level, (count + 1) % LOOK_EVERY);
          if (count === 0) letOldGo(level).catch((error: unknown) => { request.log.warn({ err: error }, "old keys of requests could not be let go"); });
          return;
        }
        const before = await readKept(file);
        end(null);
        if (before === undefined) continue; // given back meanwhile, by another gateway on the library
        if (before && before.request !== asked) return reused(reply, before.takenAt);
        if (before?.answer) return again(reply, before.answer);
        return refuse(reply, 409, "REQUEST_KEY_UNANSWERED", `A request with this ${REQUEST_KEY_HEADER} was taken${before ? ` at ${before.takenAt}` : ""} and its answer is not known: it was in flight when the gateway stopped, or is in another gateway on this library, or its answer could not be kept. Nothing was started now, nor will be with this key: \`details.started\` has what it had started, as far as the unit's records know. Send a new key to have the work done again.`, before ? { takenAt: before.takenAt, started: await whatBecameOf(level, before) } : {});
      } catch (error) {
        end(null);
        throw error;
      }
    }
  });

  // The body as it goes: this is after the hook that says the correlation id in a refusal.
  app.addHook("onSend", async (request, reply, payload) => {
    const key = taken.get(request);
    if (!key) return payload;
    taken.delete(request);
    const type = reply.getHeader("content-type");
    const answer: Answer = {
      status: reply.statusCode,
      type: type === undefined ? null : String(type),
      body: typeof payload === "string" ? payload : Buffer.isBuffer(payload) ? payload.toString("utf-8") : "",
    };
    await key.noted;
    try {
      if (keeps(key, answer.status)) await write(key, answer);
      else if (await engineFolder(key.level, REQUESTS_DIR)) await rm(key.file, { force: true });
    } catch (error) {
      // The work is done and its answer goes out; a repeat finds the key taken with no answer, and starts nothing.
      request.log.warn({ err: error }, "the answer of a request with a key could not be kept");
    } finally {
      key.end(answer);
    }
    return payload;
  });
}
