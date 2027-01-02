// ---------------------------------------------------------------------------
// What a person changes while an agent works, told from the agent's (ADR-0090)
// ---------------------------------------------------------------------------
// When a turn of the agent ends, each file of the unit that is not as it was
// is said to be the agent's work. The file routes change files through the
// history function, which sets a person's change apart by itself. The other
// routes write a unit's files by other means (the film package, the style's, the
// runtime, a review's thread): each of those writers reports the file it writes,
// as it writes it (contracts write-ledger.mjs), to the ledger of the request it
// serves. What was reported is the person's; whatever else changed meanwhile is
// not, wherever it is, and is found at the turn's end. A request that wrote
// nothing claims nothing.
//
// The ledger is there for a person's requests alone: what the agent asks of the
// same routes is its own work, and is found as anything it writes is. It goes
// with the request's work, also with what goes on after the answer: a render, a
// tool.
//
// Every route of the gateway that is asked to change something is in one of
// the lists below. A test walks the gateway's routes, fails on one that is
// in none, and asks each during a turn.
// ---------------------------------------------------------------------------

import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requestLedger } from "@studio/contracts/src/turn-files.mjs";
import { withLedger } from "@studio/contracts/src/write-ledger.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { originOf, stepOf } from "./edits.js";

const FILM_UNIT = "/api/films/:film/units/:scene/:shot";
const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;
/** A take a person chose is put back over what the stage made: the engine's doing, whoever completes it. */
const COMPLETE = `POST ${UNIT}/stages/:stage/complete`;

/** The routes that write a unit's files by writers that report them, and which those are. */
const REPORTED: Record<string, string> = {
  [`PUT ${FILM_UNIT}/cut`]: "film cut-store.ts",
  [`POST ${FILM_UNIT}/cut/assemble`]: "film cut-store.ts",
  [`POST ${FILM_UNIT}/cut/accept`]: "film cut-store.ts",
  [`POST ${FILM_UNIT}/cut/undo`]: "film cut-store.ts",
  [`POST ${FILM_UNIT}/cut/redo`]: "film cut-store.ts",
  [`PUT ${UNIT}/cut`]: "film cut-store.ts",
  [`POST ${UNIT}/cut/assemble`]: "film cut-store.ts",
  [`POST ${UNIT}/cut/accept`]: "film cut-store.ts",
  [`POST ${UNIT}/cut/undo`]: "film cut-store.ts",
  [`POST ${UNIT}/cut/redo`]: "film cut-store.ts",
  [`PUT ${FILM_UNIT}/manifest`]: "film authoring.ts",
  [`PUT ${FILM_UNIT}/control`]: "routes/films.ts",
  "POST /api/films/:film/scenes": "film authoring.ts, style pins.ts",
  "POST /api/films/:film/scenes/:scene/shots": "film authoring.ts, style pins.ts",
  "POST /api/films/:film/footage": "film footage.ts",
  "PATCH /api/films/:film/footage/:clip": "film footage.ts",
  [`POST ${UNIT}/footage`]: "film footage.ts",
  [`PATCH ${UNIT}/footage/:clip`]: "film footage.ts",
  "POST /api/style/:project/:series": "style apply.ts and pins.ts",
  "PUT /api/style/:project/:series/params/:param": "style apply.ts",
  "PUT /api/style/:project/:series/brief": "style apply.ts",
  "POST /api/style/:project/:series/renew": "runtime execution/pins.ts",
  "POST /api/styles": "style apply.ts",
  ...Object.fromEntries([CHANNEL, SERIES].flatMap((level) => [`POST ${level}/characters`, `PATCH ${level}/characters/:id`].map((entry) => [entry, "cast kept.ts"]))),
  [`POST ${SERIES}/characters/:id/copy`]: "cast kept.ts",
  [`PUT ${UNIT}/manifest`]: "episode episode-manifest.ts",
  [`POST ${UNIT}/reviews`]: "routes/reviews.ts",
  [`POST ${UNIT}/reviews/:threadId/messages`]: "routes/reviews.ts",
  [`PATCH ${UNIT}/reviews/:threadId/messages/:messageId`]: "routes/reviews.ts",
  [`PATCH ${UNIT}/reviews/:threadId/resolve`]: "routes/reviews.ts",
  [`POST ${UNIT}/assets/select`]: "routes/assets.ts",
  [`POST ${UNIT}/stages/:stage/select`]: "runtime execution/takes.ts",
  [COMPLETE]: "runtime execution/takes.ts",
  [`POST ${UNIT}/stages/:stage/execute`]: "the adapters, episode, film and runtime execution/takes.ts",
  [`POST ${UNIT}/execute`]: "the adapters, episode, film and runtime execution/takes.ts",
};

/**
 * The routes whose writers cannot report, and why. They run beside
 * `besideUnreported` (contracts turn-files.mjs): they claim nothing, and what
 * is last changed while they run is said to be of unknown origin.
 */
const UNREPORTED: Record<string, string> = {
  [`POST ${UNIT}/snapshot`]: "the runtime's CLI writes it, another process (runtime/client.ts)",
};

/** The routes that change files through the history function, which tells a person's change from the agent's itself. */
const KEPT_BY_HISTORY: readonly string[] = [CHANNEL, SERIES, UNIT].flatMap((level) => [
  `POST ${level}/files`, `PUT ${level}/files`, `DELETE ${level}/files`, `PUT ${level}/file/*`, `POST ${level}/upload`, `POST ${level}/move`, `POST ${level}/revisions/restore`,
  `POST ${level}/music/render`,
]).concat([CHANNEL, SERIES].flatMap((level) => [
  // A step of a channel's or a series' own files, as a unit's.
  `POST ${level}/generations/undo`,
  `POST ${level}/generations/finish`,
  `POST ${level}/generations/drop`,
  // A role of a series', a film's or a scene's cast (ADR-0129).
  `PUT ${level}/cast/:role`,
  `DELETE ${level}/cast/:role`,
  // A place of a channel or a series (ADR-0133).
  `POST ${level}/places`,
  `PATCH ${level}/places/:place`,
])).concat([
  // Who reviews a layout sheet, in a level's settings.yaml (ADR-0140).
  `PUT ${CHANNEL}/sheet-approval`,
  `PUT ${SERIES}/sheet-approval`,
  // How a series is meant to be made, in its series.json.
  `PUT ${SERIES}/manifest`,
  `POST ${FILM_UNIT}/cut/render`,
  `POST ${UNIT}/cut/render`,
  // A tool a person runs: what it makes is placed so (ADR-0088), and the few that write otherwise report (WRITES_UNJOURNALED, agent operator-tools.ts).
  `POST ${UNIT}/tool-runs`,
  // A result put in place, and a step undone, whole or not at all (ADR-0106).
  `POST ${UNIT}/generations/choose`,
  `POST ${UNIT}/generations/undo`,
  `POST ${UNIT}/generations/finish`,
  `POST ${UNIT}/generations/drop`,
  // A pin on a source, made, renewed and removed (ADR-0099).
  `PUT ${UNIT}/pins/:pin`,
  `POST ${UNIT}/pins/:pin/renew`,
  `DELETE ${UNIT}/pins/:pin`,
]);

/** The routes that write no file of a unit that a turn could be open on, and why. */
const WRITES_NOTHING: Record<string, string> = {
  [`PUT ${CHANNEL}/manifest`]: "refused, always: a channel has no approach",
  "POST /api/channels": "makes a channel, which is new: no turn is open in it",
  "POST /api/channels/:channel/series": "makes a series of a channel: a series' own folder is no unit",
  [`POST ${SERIES}/episodes`]: "makes an episode, which is new: no turn is open in it",
  "POST /api/films": "makes a film, which is new: no turn is open in it",
  [`POST ${UNIT}/init`]: "makes an episode, which is new; one that is there it leaves as it is",
  [`POST ${UNIT}/rerun-plan`]: "plans, and runs nothing",
  [`POST ${UNIT}/stages/:stage/claim`]: "writes a line of the unit's journal and a lock",
  [`POST ${UNIT}/stages/:stage/approve`]: "writes a line of the journal",
  [`POST ${UNIT}/stages/:stage/reject`]: "writes a line of the journal",
  [`POST ${UNIT}/budget/reservations/:reserveId/release`]: "writes a line of the journal",
  [`POST ${UNIT}/layout-sheet/review`]: "writes the signed review of the sheet, an engine's record",
  [`POST ${UNIT}/agent/messages`]: "writes the record of the unit's session",
  [`POST ${UNIT}/agent/stop`]: "stops the turn",
  [`DELETE ${UNIT}/tool-runs/:run`]: "stops a tool",
  [`POST ${CHANNEL}/space/free`]: "as an episode's",
  [`POST ${SERIES}/space/free`]: "as an episode's",
  [`POST ${UNIT}/space/free`]: "drops what the engine kept in its own folders, and writes a line of the journal",
  [`POST ${UNIT}/journal/aside`]: "begins the unit's journal again, and waits for no turn: it is refused while one is open there",
  [`POST ${FILM_UNIT}/cut/frame`]: "draws a preview, in the engine's own cache",
  [`POST ${UNIT}/cut/frame`]: "draws a preview, in the engine's own cache",
  [`DELETE ${UNIT}/cut/render`]: "stops a render",
  [`POST ${CHANNEL}/music/check`]: "evaluates a piece",
  [`POST ${SERIES}/music/check`]: "evaluates a piece",
  [`POST ${UNIT}/music/check`]: "evaluates a piece",
  "DELETE /api/films/:film/render": "stops a render",
  "POST /api/keys/:provider/check": "asks a provider",
  "POST /api/library/signatures": "signs addresses",
  "POST /api/pi/start": "starts the agent's sessions",
  "POST /api/pi/stop": "stops them",
  "PUT /api/person": "writes beside the operator key, outside the library",
  "PUT /api/agent/choice": "writes the gateway's own file, outside the library",
};

/**
 * The routes whose writers ask the doors (contracts doors.mjs) with no wait of
 * their own: the look is taken for them before their work. The file routes
 * take theirs under the file's lock; those that make a channel, a series or an
 * episode, a film, a scene or a shot as they make it, and a style as it is
 * applied or kept, and a character as it is made or changed (inOneGo); the rest of the lists writes through the
 * history, or no file of the library that a caller chooses.
 */
const LOOKING_THEMSELVES = new Set(["POST /api/films/:film/scenes", "POST /api/films/:film/scenes/:scene/shots", "POST /api/styles", "POST /api/style/:project/:series", ...[CHANNEL, SERIES].flatMap((level) => [`POST ${level}/characters`, `PATCH ${level}/characters/:id`]), `POST ${SERIES}/characters/:id/copy`]);
const LOOKED_FOR = new Set(Object.keys(REPORTED).filter((entry) => !LOOKING_THEMSELVES.has(entry)));

/** The lists, for the test that holds them to the gateway's routes. */
export const CHANGING_ROUTES = { reported: REPORTED, unreported: UNREPORTED, keptByHistory: KEPT_BY_HISTORY, writesNothing: WRITES_NOTHING };

/** How long an answer waits for what was written to be noted: a file another holds, a baseline being taken. It is noted all the same. */
const WAIT_MS = 2_000;
const CHANGES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Set apart what the gateway's own writers do for a person. After the hook that says who asks: `principal`. */
export function registerPersonWrites(app: FastifyInstance, root: string): void {
  const ledgers = new WeakMap<FastifyRequest, ReturnType<typeof requestLedger>>();

  // With `done`, not a promise: what follows, the handler and all it starts, runs inside the ledger.
  app.addHook("preHandler", (request, _reply, done) => {
    const engine = `${request.method} ${request.routeOptions.url ?? ""}` === COMPLETE;
    if (!CHANGES.has(request.method) || !(engine || originOf(request) === "human")) {
      done();
      return;
    }
    const ledger = requestLedger(root, { origin: originOf(request), warn: (message) => request.log.warn(message) });
    ledgers.set(request, ledger);
    withLedger(ledger, done);
  });

  // Who asks, for what writes with no more than that to go by; and the look, for the routes that write so. The agent's requests too.
  app.addHook("preHandler", (request, _reply, done) => {
    if (!CHANGES.has(request.method)) {
      done();
      return;
    }
    const entry = `${request.method} ${request.routeOptions.url ?? ""}`;
    // The project a request is of, by its address: a person's waits for no other (contracts guarded-names.mjs). One that names none makes a new one, or a style.
    const { channel, film, project } = (request.params ?? {}) as Record<string, string | undefined>;
    const touches = [channel, film, project].flatMap((name) => (name ? [path.join(root, name)] : []));
    askedThrough({ by: originOf(request), entry, touches, step: stepOf(request), writer: "gateway" }, () => {
      if (!LOOKED_FOR.has(entry)) done();
      else atTheDoors(root, done).catch(done);
    });
  });

  app.addHook("onSend", async (request, _reply, payload) => {
    await ledgers.get(request)?.settled(WAIT_MS);
    return payload;
  });
}
