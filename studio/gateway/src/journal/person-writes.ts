// ---------------------------------------------------------------------------
// What a person changes while an agent works, told from the agent's (ADR-0090)
// ---------------------------------------------------------------------------
// When a turn of the agent ends, each file of the unit that is not as it was
// is said to be the agent's work. The file routes change files through the
// history function, which sets a person's change apart by itself. The routes of
// WRITES write a unit's files by other means (the film package, the runtime, a
// review's thread): while they serve a person, what they write is set apart
// here, around the handler. What the agent asks of them is its own, and is
// found at the turn's end as anything it writes is.
//
// `before` is what a route may change: what the agent did to it until then is
// said. `after` is what it did write, file by file, as its answer or its
// records say: only that is the person's. Anything else that changed while the
// handler ran is the agent's, and is found at the turn's end.
//
// Every route of the gateway that is asked to change something is in one of
// the three lists: WRITES, KEPT_BY_HISTORY or WRITES_NOTHING. A test walks the
// gateway's routes and fails on one that is in none.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest } from "fastify";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { noteTurns, settleTurns } from "@studio/contracts/src/turn-files.mjs";
import { candidatePath } from "@studio/contracts/src/takes.mjs";
import { STYLE_BINDING, STYLE_MANIFEST } from "@studio/contracts/src/style.mjs";
import { MUSIC_OUTPUT_DIRS } from "@studio/episode";
import { FOOTAGE_CATALOG, cutPath, filmUnit, levelOf, manifestName, recordPath, unitDir, unitOf, type UnitRef, type UnitRender } from "@studio/film";
import { dependentsOf, findStyle, folderFiles, inheritedTarget, styleDirOf, stylePinPath, type StyleTarget } from "@studio/style";
import { levelRoot, resolveInside, type Level } from "../routes/workspace-files.js";
import { threadFilePath } from "../routes/reviews.js";
import { originOf } from "./edits.js";

type Params = Record<string, string>;
interface Asked {
  root: string;
  params: Params;
  body: Record<string, unknown>;
}
interface Writes {
  /** The files, and the folders whose files, the route may change. */
  before: (asked: Asked) => string[];
  /** The files it wrote or removed; those of `before` when it always writes just them. */
  after?: (asked: Asked, answer: Answer) => string[];
}
/** An answer, read for the paths in it: anything may be missing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = any;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === "string" && each !== "");
const inside = (dir: string, paths: unknown): string[] => strings(paths).map((path) => (isAbsolute(path) ? path : join(dir, path)));

const refOf = ({ params }: Asked): UnitRef => unitOf(params.film!, params.scene!, params.shot!);
const unit = ({ root, params }: Asked): string => episodePath(root, params.channel!, params.series!, params.episode!);
const film = ({ root, params }: Asked): string => unitDir(root, filmUnit(params.film!));
const inUnit = (...paths: string[]): Writes => ({ before: (asked) => inside(unit(asked), paths) });
const inFilmUnit = (path: (ref: UnitRef) => string): Writes => ({ before: (asked) => [join(unitDir(asked.root, refOf(asked)), path(refOf(asked)))] });

const cut: Writes = { before: (asked) => [cutPath(asked.root, refOf(asked)), recordPath(asked.root, refOf(asked))] };

/** A unit made in a film: the files its answer names, by their place in the library, its style's pin, and the film's manifest, which lists its scenes. */
const made: Writes = {
  before: (asked) => [join(film(asked), manifestName("film")), ...strings(asked.body.slug).map((slug) => unitDir(asked.root, asked.params.scene ? unitOf(asked.params.film!, asked.params.scene, slug) : unitOf(asked.params.film!, slug)))],
  after: (asked, answer) => [
    ...(asked.params.scene ? [] : [join(film(asked), manifestName("film"))]),
    ...inside(asked.root, answer?.createdFiles),
    ...(answer?.ref ? [stylePinPath(asked.root, answer.ref as UnitRef)] : []),
  ],
};

const catalog = (asked: Asked): string => join(film(asked), FOOTAGE_CATALOG);

// ── Styles ──────────────────────────────────────────────────────────────────

const targetOf = ({ params }: Asked): StyleTarget => (params.series === "_" ? { project: params.project! } : { project: params.project!, series: params.series! });
/** The pin on a style of each unit that reads it. */
const pinsOf = (asked: Asked): string[] => dependentsOf(asked.root, targetOf(asked)).map((ref) => stylePinPath(asked.root, ref));
const styleOf = (asked: Asked): string => styleDirOf(asked.root, targetOf(asked));

const styleApplied: Writes = {
  before: (asked) => [styleOf(asked), ...pinsOf(asked)],
  after: (asked, answer) => {
    const { root, body, params } = asked;
    const parent = body.fromParent ? inheritedTarget(root, targetOf(asked)) : null;
    const from = parent ? styleDirOf(root, parent) : typeof body.style === "string" ? findStyle(root, body.style, { project: params.project! }).path : null;
    // The style it replaced was moved aside, whole.
    const aside = strings(answer?.replaced)[0];
    const old = aside ? folderFiles(aside) : [];
    return [...inside(styleOf(asked), [STYLE_BINDING, ...(from ? folderFiles(from) : []), ...old]), ...(aside ? inside(aside, old) : []), ...pinsOf(asked)];
  },
};
const styleEdited: Writes = { before: (asked) => [styleOf(asked), ...pinsOf(asked)], after: (asked, answer) => [...strings(answer?.path), ...pinsOf(asked)] };

// ── Takes ───────────────────────────────────────────────────────────────────

/** The files a stage's kept takes hold, by their paths in the unit, with where each take keeps its own. */
function kept(dir: string, stage: string): { attempt: number; paths: string[] }[] {
  const at = join(dir, candidatePath(stage, 0), "..");
  const attempts = existsSync(at) ? readdirSync(at).filter((name) => /^[0-9]+$/.test(name)).map(Number) : [];
  return attempts.map((attempt) => ({
    attempt,
    paths: readdirSync(join(dir, candidatePath(stage, attempt)), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(join(dir, candidatePath(stage, attempt)).length + 1)),
  }));
}

/**
 * What putting a stage's take in place wrote and removed: each file of the take
 * that is as the take keeps it, and each of another take's that is not there.
 * One that is neither was written since, by another.
 */
function placed(dir: string, stage: string, attempt: number): string[] {
  const takes = kept(dir, stage);
  const own = takes.find((take) => take.attempt === attempt)?.paths ?? [];
  const same = own.filter((path) => existsSync(join(dir, path)) && readFileSync(join(dir, path)).equals(readFileSync(join(dir, candidatePath(stage, attempt), path))));
  const gone = takes.flatMap(({ paths }) => paths).filter((path) => !own.includes(path) && !existsSync(join(dir, path)));
  return inside(dir, [...same, ...gone]);
}

/** What an execution put in place, of one stage or of several. */
const executed = (asked: Asked, answer: Answer): string[] =>
  [answer?.outcome, ...(Array.isArray(answer?.report?.stages) ? answer.report.stages : [])].flatMap((stage) => {
    if (typeof stage?.stageId !== "string") return [];
    // A take a person chose stands: what is in place is its, whichever was made.
    const files = typeof stage.attemptNumber === "number" ? kept(unit(asked), stage.stageId).flatMap(({ attempt }) => placed(unit(asked), stage.stageId, attempt)) : [];
    return files.length > 0 ? [...new Set(files)] : inside(unit(asked), stage.outputs);
  });

// ── Music ───────────────────────────────────────────────────────────────────

const music = (level: Level): Writes => {
  const dir = ({ root, params, body }: Asked): string => {
    const at = levelRoot(root, level, params as { channel: string; series?: string; episode?: string });
    return (typeof body.within === "string" && body.within ? resolveInside(at, body.within) : at) ?? at;
  };
  return {
    before: (asked) => inside(dir(asked), typeof asked.body.output === "string" ? MUSIC_OUTPUT_DIRS.filter((folder) => String(asked.body.output).startsWith(folder)) : ["assets/sounds"]),
    after: (asked, answer) => inside(dir(asked), [...strings(answer?.recordPath), ...strings(answer?.record?.output?.path), ...(Array.isArray(answer?.record?.stems) ? answer.record.stems : []).flatMap((stem: Answer) => strings(stem?.path))]),
  };
};

// ── The lists ───────────────────────────────────────────────────────────────

const FILM_UNIT = "/api/films/:film/units/:scene/:shot";
const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;
const review: Writes = { before: ({ root, params }) => [threadFilePath(root, params.channel!, params.series!, params.episode!, params.threadId!)] };

/** What each route that writes a unit's files by itself writes, by its method and its address. */
const WRITES: Record<string, Writes> = {
  [`PUT ${FILM_UNIT}/cut`]: cut,
  [`POST ${FILM_UNIT}/cut/assemble`]: cut,
  [`POST ${FILM_UNIT}/cut/accept`]: cut,
  [`POST ${FILM_UNIT}/cut/frame`]: { before: () => [], after: ({ root }, answer) => inside(root, answer?.path) },
  // Its files are made after it answers: noteRendered.
  [`POST ${FILM_UNIT}/cut/render`]: { before: () => [] },
  [`PUT ${FILM_UNIT}/manifest`]: inFilmUnit((ref) => manifestName(levelOf(ref))),
  [`PUT ${FILM_UNIT}/control`]: inFilmUnit(() => "pipeline.yaml"),
  "POST /api/films/:film/scenes": made,
  "POST /api/films/:film/scenes/:scene/shots": made,
  "POST /api/films/:film/footage": {
    before: (asked) => [catalog(asked)],
    after: (asked, answer) => [catalog(asked), ...(Array.isArray(answer?.results) ? answer.results : []).flatMap((result: Answer) => (result?.added ? inside(film(asked), [result.clip?.path, result.clip?.sheet, result.clip?.proxy]) : []))],
  },
  "PATCH /api/films/:film/footage/:clip": { before: (asked) => [catalog(asked)] },
  "POST /api/style/:project/:series": styleApplied,
  "PUT /api/style/:project/:series/params/:param": styleEdited,
  "PUT /api/style/:project/:series/brief": styleEdited,
  "POST /api/style/:project/:series/renew": { before: pinsOf },
  "POST /api/styles": {
    before: () => [],
    after: ({ root, body }, answer) => {
      const from: StyleTarget = body.series && body.series !== "_" ? { project: String(body.project), series: String(body.series) } : { project: String(body.project) };
      return inside(String(answer?.path), [STYLE_MANIFEST, ...folderFiles(styleDirOf(root, from)).filter((path) => path !== STYLE_BINDING)]);
    },
  },
  [`POST ${UNIT}/reviews`]: {
    before: () => [],
    after: ({ root, params }, answer) => strings(answer?.id).map((id) => threadFilePath(root, params.channel!, params.series!, params.episode!, id)),
  },
  [`POST ${UNIT}/reviews/:threadId/messages`]: review,
  [`PATCH ${UNIT}/reviews/:threadId/messages/:messageId`]: review,
  [`PATCH ${UNIT}/reviews/:threadId/resolve`]: review,
  [`POST ${UNIT}/assets/select`]: inUnit("assets/manifest.json"),
  [`POST ${CHANNEL}/music/render`]: music("channel"),
  [`POST ${SERIES}/music/render`]: music("series"),
  [`POST ${UNIT}/music/render`]: music("episode"),
  [`POST ${UNIT}/snapshot`]: {
    before: (asked) => inside(unit(asked), "pipeline.snapshot.yaml"),
    after: (asked, answer) => inside(unit(asked), ["pipeline.snapshot.yaml", `.snapshots/v${answer?.snapshot?.version}.json`]),
  },
  [`POST ${UNIT}/stages/:stage/select`]: {
    before: (asked) => inside(unit(asked), [...new Set(kept(unit(asked), asked.params.stage!).flatMap(({ paths }) => paths))]),
    after: (asked) => placed(unit(asked), asked.params.stage!, Number(asked.body.attempt)),
  },
  // What a stage makes is known once it is made.
  [`POST ${UNIT}/stages/:stage/execute`]: { before: (asked) => [unit(asked)], after: executed },
  [`POST ${UNIT}/execute`]: { before: (asked) => [unit(asked)], after: executed },
};

/** The routes that change files through the history function, which tells a person's change from the agent's itself. */
const KEPT_BY_HISTORY: readonly string[] = [CHANNEL, SERIES, UNIT].flatMap((level) => [
  `POST ${level}/files`, `PUT ${level}/files`, `DELETE ${level}/files`, `PUT ${level}/file/*`, `POST ${level}/upload`, `POST ${level}/move`, `POST ${level}/revisions/restore`,
]);

/** The routes that write no file of a unit that a turn could be open on, and why. */
const WRITES_NOTHING: Record<string, string> = {
  "POST /api/channels": "makes a channel, which is new: no turn is open in it",
  "POST /api/channels/:channel/series": "makes a series of a channel: a series' own folder is no unit",
  "POST /api/films": "makes a film, which is new: no turn is open in it",
  [`POST ${UNIT}/init`]: "makes an episode, which is new; one that is there it leaves as it is",
  [`POST ${UNIT}/rerun-plan`]: "plans, and runs nothing",
  [`POST ${UNIT}/stages/:stage/claim`]: "writes a line of the unit's journal and a lock",
  [`POST ${UNIT}/stages/:stage/complete`]: "writes lines of the journal and the kept take, in attempts/: the files are the performer's already",
  [`POST ${UNIT}/stages/:stage/approve`]: "writes a line of the journal",
  [`POST ${UNIT}/stages/:stage/reject`]: "writes a line of the journal",
  [`POST ${UNIT}/budget/reservations/:reserveId/release`]: "writes a line of the journal",
  [`POST ${UNIT}/layout-sheet/review`]: "writes the signed review of the sheet, an engine's record",
  [`POST ${UNIT}/agent/messages`]: "writes the record of the unit's session",
  [`POST ${UNIT}/agent/stop`]: "stops the turn",
  [`POST ${UNIT}/tool-runs`]: "starts a tool, whose files are the tool's to record: those it writes through the history function are told from the agent's, and the others are not (ADR-0090)",
  [`DELETE ${UNIT}/tool-runs/:run`]: "stops a tool",
  [`POST ${CHANNEL}/music/check`]: "evaluates a piece",
  [`POST ${SERIES}/music/check`]: "evaluates a piece",
  [`POST ${UNIT}/music/check`]: "evaluates a piece",
  "DELETE /api/films/:film/render": "stops a render",
  "POST /api/keys/:provider/check": "asks a provider",
  "POST /api/library/signatures": "signs addresses",
  "POST /api/pi/start": "starts the agent's sessions",
  "POST /api/pi/stop": "stops them",
  "PUT /api/agent/choice": "writes the gateway's own file, outside the library",
};

/** The three lists, for the test that holds them to the gateway's routes. */
export const CHANGING_ROUTES = { writes: Object.keys(WRITES), keptByHistory: KEPT_BY_HISTORY, writesNothing: WRITES_NOTHING };

/** The files of a unit's `output/` that name its render, final and preview (film cut-render.ts). */
const POINTERS = new Set(["current.json", "preview.json"]);

/** How long a person's request waits for a file being changed by another before it goes on without. */
const WAIT_MS = 2_000;

/** Set apart what the gateway's own writers do for a person. After the hook that says who asks: `principal`. */
export function registerPersonWrites(app: FastifyInstance, root: string): void {
  const around = new WeakMap<FastifyRequest, { asked: Asked; writes: Writes }>();

  app.addHook("preHandler", async (request) => {
    const writes = WRITES[`${request.method} ${request.routeOptions.url ?? ""}`];
    if (!writes || originOf(request) !== "human") return;
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    const asked: Asked = { root, params: request.params as Params, body };
    around.set(request, { asked, writes });
    await tried(request, () => settleTurns(root, writes.before(asked), { warn: (message) => request.log.warn(message), waitMs: WAIT_MS }));
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const { asked, writes } = around.get(request) ?? {};
    // A route that refuses wrote nothing.
    if (asked && writes && reply.statusCode < 400) {
      await tried(request, async () => {
        const answer: Answer = writes.after && typeof payload === "string" ? JSON.parse(payload) : null;
        await noteTurns(root, writes.after ? writes.after(asked, answer) : writes.before(asked), { waitMs: WAIT_MS });
      });
    }
    return payload;
  });
}

/**
 * A render a person asked for, made in the background: its files, and those of
 * the units rendered for it, are not the agent's.
 */
export async function noteRendered(root: string, render: UnitRender): Promise<void> {
  const made = (r: UnitRender): UnitRender[] => [...r.cascaded.flatMap(made), r];
  for (const { unit, renderId } of made(render).filter(({ reused }) => !reused)) {
    const output = join(unitDir(root, unit), "output");
    const names = await readdir(output).catch(() => []);
    // Its own files, and the pointers to the unit's render.
    await noteTurns(root, names.filter((name) => name.startsWith(`${renderId}.`) || POINTERS.has(name)).map((name) => join(output, name)), { waitMs: WAIT_MS }).catch(() => undefined);
  }
}

/** Never why a request fails: a name that is none is the route's to refuse. */
async function tried(request: FastifyRequest, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    request.log.warn(`what a person changes could not be told from the agent's work: ${error instanceof Error ? error.message : String(error)}`);
  }
}
