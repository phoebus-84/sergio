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
// With no turn open on the unit nothing is done here. With one, `before` is what
// a route may change: what the agent did to it until then is said. `after` is
// what it did write, file by file, as its answer, its records and what is there
// say, whether it answered or refused: a route may write and then refuse. Only
// that is the person's. Anything else that changed while the handler ran is the
// agent's, and is found at the turn's end.
//
// Nothing is read at once with the event loop held, and no large file is read:
// a take's files are known by their sizes, and by their bytes only up to a
// bound. One that may be the person's, and is not known to be, is said to be
// theirs, with `revisionUnknown`.
//
// Every route of the gateway that is asked to change something is in one of
// the three lists: WRITES, KEPT_BY_HISTORY or WRITES_NOTHING. A test walks the
// gateway's routes and fails on one that is in none.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { noteTurns, settleTurns, unitsWithTurns } from "@studio/contracts/src/turn-files.mjs";
import { candidatePath } from "@studio/contracts/src/takes.mjs";
import { STYLE_BINDING, STYLE_BRIEF } from "@studio/contracts/src/style.mjs";
import { FOOTAGE_CATALOG, cutPath, filmUnit, levelOf, manifestName, recordPath, unitDir, unitOf, type UnitRef, type UnitRender } from "@studio/film";
import { dependentsOf, findStyle, inheritedTarget, styleDirOf, stylePinPath, targetDir, type StyleTarget } from "@studio/style";
import { levelRoot, resolveInside, type Level } from "../routes/workspace-files.js";
import { threadFilePath } from "../routes/reviews.js";
import { originOf } from "./edits.js";

type Params = Record<string, string>;
interface Asked {
  root: string;
  params: Params;
  body: Record<string, unknown>;
  /** What `before` found, for `after`; null when no turn was open yet, and what the route made is not told from what was there. */
  found: { files?: Set<string>; clips?: Set<string> } | null;
  /** When it was asked, by the wall clock. */
  at: number;
}
/** What a route wrote: files known to be its, and files that may be, their bytes not read. */
interface Wrote { files: string[]; unknown?: string[] }
type Sometime<T> = T | Promise<T>;
interface Writes {
  /** The files, and the folders whose files, the route may change. */
  before: (asked: Asked) => Sometime<string[]>;
  /** The files it wrote or removed; those of `before` when it writes no others. */
  after?: (asked: Asked, answer: Answer) => Sometime<string[] | Wrote>;
  /** What the engine writes here is no one's work, whoever asks. */
  engine?: true;
}
/** An answer, read for the paths in it: anything may be missing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = any;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === "string" && each !== "");
const inside = (dir: string, paths: unknown): string[] => strings(paths).map((path) => (isAbsolute(path) ? path : join(dir, path)));

/** The files in a folder and below, whole paths; none when it is not there. */
async function filesIn(dir: string): Promise<string[]> {
  const entries: Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map((entry) => (entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)])));
  return found.flat();
}

/** Those of `files` that are not as they were at `at`, or are gone. */
async function changedSince(files: string[], at: number): Promise<string[]> {
  const changed = await Promise.all(files.map((file) => lstat(file).then((stat) => stat.ctimeMs >= at - 1, () => true)));
  return files.filter((_, i) => changed[i]);
}

/** Look at what is in `folder` before the route, so that `madeIn` tells what it made. */
async function lookIn(asked: Asked, folder: string): Promise<string[]> {
  asked.found = { ...asked.found, files: new Set([...(asked.found?.files ?? []), ...await filesIn(folder)]) };
  return [folder];
}
const madeIn = async (asked: Asked, folder: string): Promise<string[]> => (await filesIn(folder)).filter((file) => !asked.found?.files?.has(file));

const refOf = ({ params }: Asked): UnitRef => unitOf(params.film!, params.scene!, params.shot!);
const unit = ({ root, params }: Asked): string => episodePath(root, params.channel!, params.series!, params.episode!);
const film = ({ root, params }: Asked): string => unitDir(root, filmUnit(params.film!));
const inUnit = (...paths: string[]): Writes => ({ before: (asked) => inside(unit(asked), paths) });
const inFilmUnit = (path: (ref: UnitRef) => string): Writes => ({ before: (asked) => [join(unitDir(asked.root, refOf(asked)), path(refOf(asked)))] });

const cut: Writes = { before: (asked) => [cutPath(asked.root, refOf(asked)), recordPath(asked.root, refOf(asked))] };

/** A unit made in a film: the files made in its folder, its style's pin among them, and the film's manifest, which lists its scenes. */
const made: Writes = {
  before: async (asked) => [...(asked.params.scene ? [] : [join(film(asked), manifestName("film"))]), ...(await Promise.all(newUnit(asked).map((dir) => lookIn(asked, dir)))).flat()],
  after: async (asked) => [...(asked.params.scene ? [] : [join(film(asked), manifestName("film"))]), ...(await Promise.all(newUnit(asked).map((dir) => madeIn(asked, dir)))).flat()],
};
const newUnit = ({ root, params, body }: Asked): string[] => strings(body.slug).map((slug) => unitDir(root, params.scene ? unitOf(params.film!, params.scene, slug) : unitOf(params.film!, slug)));

// ── Footage ─────────────────────────────────────────────────────────────────

const catalog = (asked: Asked): string => join(film(asked), FOOTAGE_CATALOG);
interface Clip { id?: string; path?: string; sheet?: string; proxy?: string }
/** The clips the film's log has: a batch that is refused has brought in those before the one refused. */
const clipsOf = async (asked: Asked): Promise<Clip[]> => {
  try {
    const { clips } = JSON.parse(await readFile(catalog(asked), "utf-8")) as { clips?: unknown };
    return Array.isArray(clips) ? clips as Clip[] : [];
  } catch {
    return [];
  }
};
const footage: Writes = {
  before: async (asked) => {
    asked.found = { clips: new Set((await clipsOf(asked)).map(({ id }) => String(id))) };
    return [catalog(asked)];
  },
  after: async (asked) => [catalog(asked), ...(await clipsOf(asked)).filter(({ id }) => !asked.found?.clips?.has(String(id))).flatMap((clip) => inside(film(asked), [clip.path, clip.sheet, clip.proxy]))],
};

// ── Styles ──────────────────────────────────────────────────────────────────

const targetOf = ({ params }: Asked): StyleTarget => (params.series === "_" ? { project: params.project! } : { project: params.project!, series: params.series! });
const styleOf = (asked: Asked): string => styleDirOf(asked.root, targetOf(asked));
/** The pin on a style of each unit that reads it. */
const pinsOf = (asked: Asked): string[] => dependentsOf(asked.root, targetOf(asked)).map((ref) => stylePinPath(asked.root, ref));
/** Where a style that is replaced is moved, whole. */
const asideOf = (asked: Asked): string => join(targetDir(asked.root, targetOf(asked)), ".style-history");

/** The folder of the style that is copied here; null when what is asked names none. */
function sourceOf(asked: Asked): string | null {
  const { root, body, params } = asked;
  try {
    const parent = body.fromParent ? inheritedTarget(root, targetOf(asked)) : null;
    return parent ? styleDirOf(root, parent) : typeof body.style === "string" ? findStyle(root, body.style, { project: params.project! }).path : null;
  } catch {
    return null;
  }
}

/** A template copied over a level's style, which is moved aside, whole, when there was one. */
const styleApplied: Writes = {
  before: async (asked) => [...await lookIn(asked, asideOf(asked)), styleOf(asked), ...pinsOf(asked)],
  after: async (asked) => {
    const moved = await madeIn(asked, asideOf(asked));
    const old = moved.map((file) => relative(asideOf(asked), file).split(/[\\/]/).slice(1).join("/"));
    const source = sourceOf(asked);
    const copied = source ? (await filesIn(source)).map((file) => relative(source, file)) : [];
    return [...moved, ...inside(styleOf(asked), [STYLE_BINDING, ...copied, ...old]), ...pinsOf(asked)];
  },
};
const styleEdited = (file: (asked: Asked) => string): Writes => ({ before: (asked) => [join(styleOf(asked), file(asked)), ...pinsOf(asked)] });

/** A level's style kept as a template of the project: a folder that was not there. */
const templateOf = ({ root, body }: Asked): string[] => (body.scope === "project" ? inside(join(root, String(body.project), "styles"), body.id) : []);

// ── Takes ───────────────────────────────────────────────────────────────────

/** The largest file whose bytes are read to know whose it is, and how many are for one request. */
const READ = { file: 8 * 1024 * 1024, all: 64 * 1024 * 1024 };

/** The files a stage's kept takes hold, by their paths in the unit: each with the attempts that have it. */
async function kept(dir: string, stage: string): Promise<Map<string, number[]>> {
  const found = new Map<string, number[]>();
  const stageDir = dirname(join(dir, candidatePath(stage, 1)));
  for (const name of (await readdir(stageDir).catch(() => [])).filter((each) => /^[0-9]+$/.test(each))) {
    for (const file of await filesIn(join(stageDir, name))) {
      const path = relative(join(stageDir, name), file);
      found.set(path, [...(found.get(path) ?? []), Number(name)]);
    }
  }
  return found;
}

const sizeOf = (file: string): Promise<number | null> => lstat(file).then((stat) => (stat.isFile() ? stat.size : -1), () => null);
async function hashOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/**
 * What putting a stage's take in place wrote and removed: each file that is as
 * one of the takes `whose` answers for keeps it, and each a take has that is
 * not there. One that is neither was written since, by another, and one as the
 * attempt `but` has it was there already; one that is of a take's size, and too
 * large to be read, may be that take's.
 */
async function placed(dir: string, stage: string, whose: (attempt: number) => boolean, but?: number): Promise<Wrote & { unknown: string[] }> {
  const files: string[] = [];
  const unknown: string[] = [];
  let left = READ.all;
  for (const [path, attempts] of await kept(dir, stage)) {
    const file = join(dir, path);
    const size = await sizeOf(file);
    if (size === null) {
      files.push(file);
      continue;
    }
    const sizes = await Promise.all(attempts.map(async (attempt) => ({ attempt, size: await sizeOf(join(dir, candidatePath(stage, attempt, path))) })));
    const alike = sizes.filter((each) => each.size === size);
    if (!alike.some(({ attempt }) => whose(attempt))) continue;
    if (size > READ.file || size * (alike.length + 1) > left) {
      unknown.push(file);
      continue;
    }
    left -= size * (alike.length + 1);
    try {
      const is = await hashOf(file);
      const same: number[] = [];
      for (const { attempt } of alike) if ((await hashOf(join(dir, candidatePath(stage, attempt, path)))) === is) same.push(attempt);
      if (same.some(whose) && !(but !== undefined && same.includes(but))) files.push(file);
    } catch {
      unknown.push(file);
    }
  }
  return { files, unknown };
}

const together = (all: Wrote[]): Wrote => ({ files: [...new Set(all.flatMap(({ files }) => files))], unknown: [...new Set(all.flatMap(({ unknown }) => unknown ?? []))] });

/** Where the stages the gateway itself performs write (studio/adapters), beside their outputs or before they fail. */
const PERFORMED = ["captions.srt", "timing.json", "qa-report.json", "series-check.json", "cut-render.json", "edit-timeline.json"].map((name) => `artifacts/${name}`);
/** The files of a unit, or of one in it, that name its render; and the folders a stage makes files in. */
const isPointer = (path: string): boolean => /(^|\/)output\/(current|preview)\.json$/.test(path);
const isMade = (path: string): boolean => /(^|\/)(output|artifacts\/frames)\//.test(path);

/** What an execution put in place, of one stage or of several, and what its stages wrote beside it or left when one failed. */
const execution: Writes = {
  before: (asked) => lookIn(asked, unit(asked)),
  after: async (asked, answer) => {
    const dir = unit(asked);
    const stages = [answer?.outcome, ...(Array.isArray(answer?.report?.stages) ? answer.report.stages : [])].filter((stage) => typeof stage?.stageId === "string");
    const wrote: Wrote[] = [];
    for (const { stageId, outputs } of stages) {
      // A take a person chose stands: what is in place is its, whichever was made.
      const put = await placed(dir, stageId, () => true);
      wrote.push(put.files.length + put.unknown.length > 0 ? put : { files: inside(dir, outputs) });
    }
    const beside = (await filesIn(dir)).filter((file) => {
      const path = relative(dir, file).split("\\").join("/");
      return isPointer(path) || (isMade(path) && !asked.found?.files?.has(file));
    });
    wrote.push({ files: [...beside, ...inside(dir, PERFORMED)] });
    return together(wrote);
  },
};

/** The files a stage's takes hold, in the unit: what a selection may write. */
const takesOf = async (asked: Asked): Promise<string[]> => inside(unit(asked), [...(await kept(unit(asked), asked.params.stage!)).keys()]);

// ── Music ───────────────────────────────────────────────────────────────────

const music = (level: Level): Writes => {
  const output = ({ root, params, body }: Asked): string => {
    const at = levelRoot(root, level, params as { channel: string; series?: string; episode?: string });
    const dir = (typeof body.within === "string" && body.within ? resolveInside(at, body.within) : at) ?? at;
    return join(dir, typeof body.output === "string" ? body.output : `assets/sounds/${basename(String(body.path ?? "")).replace(/\.strudel$/, "")}.wav`);
  };
  /** The render, its record, and each part alone beside it: `<name>.wav`, `<name>.wav.music.json`, `<name>.<part>.wav`. */
  const its = async (asked: Asked): Promise<string[]> => {
    const file = output(asked);
    const name = basename(file).replace(/\.wav$/, "");
    const names: string[] = await readdir(dirname(file)).catch(() => []);
    return [file, `${file}.music.json`, ...names.filter((each) => each.startsWith(`${name}.`) && each.endsWith(".wav")).map((each) => join(dirname(file), each))];
  };
  return { before: its, after: its };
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
  [`POST ${FILM_UNIT}/cut/frame`]: {
    before: (asked) => [join(unitDir(asked.root, refOf(asked)), "artifacts", "frames")],
    after: ({ root }, answer) => inside(root, answer?.path),
  },
  // Its files are made after it answers: noteRendered.
  [`POST ${FILM_UNIT}/cut/render`]: { before: () => [] },
  [`PUT ${FILM_UNIT}/manifest`]: inFilmUnit((ref) => manifestName(levelOf(ref))),
  [`PUT ${FILM_UNIT}/control`]: inFilmUnit(() => "pipeline.yaml"),
  "POST /api/films/:film/scenes": made,
  "POST /api/films/:film/scenes/:scene/shots": made,
  "POST /api/films/:film/footage": footage,
  "PATCH /api/films/:film/footage/:clip": { before: (asked) => [catalog(asked)] },
  "POST /api/style/:project/:series": styleApplied,
  "PUT /api/style/:project/:series/params/:param": styleEdited(({ params }) => join("params", `${params.param}.json`)),
  "PUT /api/style/:project/:series/brief": styleEdited(() => STYLE_BRIEF),
  "POST /api/style/:project/:series/renew": { before: pinsOf },
  "POST /api/styles": {
    before: async (asked) => (await Promise.all(templateOf(asked).map((dir) => lookIn(asked, dir)))).flat(),
    after: async (asked) => (await Promise.all(templateOf(asked).map((dir) => madeIn(asked, dir)))).flat(),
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
    before: async (asked) => [join(unit(asked), "pipeline.snapshot.yaml"), ...await lookIn(asked, join(unit(asked), ".snapshots"))],
    after: async (asked) => [join(unit(asked), "pipeline.snapshot.yaml"), ...await madeIn(asked, join(unit(asked), ".snapshots"))],
  },
  [`POST ${UNIT}/stages/:stage/select`]: {
    before: takesOf,
    after: (asked) => placed(unit(asked), asked.params.stage!, (attempt) => attempt === Number(asked.body.attempt)),
  },
  // A take a person chose is put back over what the stage made: that is neither's work, whoever completes it.
  [`POST ${UNIT}/stages/:stage/complete`]: {
    engine: true,
    before: takesOf,
    after: (asked, answer) => {
      const own = answer?.outcome?.attemptNumber as unknown;
      return typeof own === "number" ? placed(unit(asked), asked.params.stage!, (attempt) => attempt !== own, own) : [];
    },
  },
  // What a stage makes is known once it is made.
  [`POST ${UNIT}/stages/:stage/execute`]: execution,
  [`POST ${UNIT}/execute`]: execution,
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

/** Whether a turn is open on the unit a request names, or on one in it or that it is in. With none in the library it is one look at a folder. */
async function openOn({ root, params, body }: Asked): Promise<boolean> {
  const units = await unitsWithTurns(root);
  if (units.length === 0) return false;
  const project = params.channel ?? params.film ?? params.project ?? body.project;
  const series = params.scene ?? params.series ?? "_";
  const episode = params.shot ?? params.episode ?? "_";
  const near = (a: string, b: string) => a === b || a === "_" || b === "_";
  return units.some((open) => open.channel === project && near(open.series, series) && near(open.episode, episode));
}

/** Set apart what the gateway's own writers do for a person. After the hook that says who asks: `principal`. */
export function registerPersonWrites(app: FastifyInstance, root: string): void {
  const around = new WeakMap<FastifyRequest, { asked: Asked; writes: Writes }>();

  app.addHook("preHandler", async (request) => {
    const writes = WRITES[`${request.method} ${request.routeOptions.url ?? ""}`];
    const person = originOf(request) === "human";
    if (!writes || !(person || writes.engine)) return;
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    const asked: Asked = { root, params: request.params as Params, body, found: null, at: Date.now() };
    around.set(request, { asked, writes });
    await tried(request, async () => {
      if (!(await openOn(asked))) return;
      asked.found = {};
      await settleTurns(root, await writes.before(asked), { warn: (message) => request.log.warn(message), waitMs: WAIT_MS });
    });
  });

  app.addHook("onSend", async (request, _reply, payload) => {
    const { asked, writes } = around.get(request) ?? {};
    if (asked && writes) {
      await tried(request, async () => {
        // Asked again: one may have begun while the handler ran.
        if (!(await openOn(asked))) return;
        const wrote = writes.after ? await writes.after(asked, answerOf(payload)) : await writes.before(asked);
        const { files, unknown = [] } = Array.isArray(wrote) ? { files: wrote } : wrote;
        // A turn that began while the handler ran: what the route made may be the agent's, and the line says that it is not known.
        const guessed = asked.found === null && writes.after !== undefined;
        const maybe = guessed ? await changedSince(files, asked.at) : unknown;
        await noteTurns(root, guessed ? [] : files, { waitMs: WAIT_MS, unknown: guessed ? [...maybe, ...unknown] : maybe, warn: (message) => request.log.warn(message) });
      });
    }
    return payload;
  });
}

const answerOf = (payload: unknown): Answer => {
  try {
    return typeof payload === "string" ? JSON.parse(payload) : null;
  } catch {
    return null;
  }
};

/**
 * A render a person asked for, made in the background: its files, and those of
 * the units rendered for it, are not the agent's.
 */
export async function noteRendered(root: string, render: UnitRender): Promise<void> {
  if ((await unitsWithTurns(root)).length === 0) return;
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
