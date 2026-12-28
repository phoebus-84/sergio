// ---------------------------------------------------------------------------
// Film routes (ADR-0050)
// ---------------------------------------------------------------------------
// A film's units are reached by every route an episode is — files, journal,
// stages, budget, reviews — as /api/channels/<film>/series/<scene>/episodes/
// <shot>, with `_` for the level itself. What is here is what only a film
// has: the film as a tree in running order, and its cuts (its footage log,
// which an episode has too, is in footage.ts) — read, written by a person, assembled, shown at a frame and rendered.
//
// The work itself is @studio/film's, the same code the agent's tools and the
// render stage call. The gateway carries the request there (ADR-0027); it
// keeps the renders it started so that a second request does not start the
// same one twice, and so that a person can stop one.
// ---------------------------------------------------------------------------

import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { Document, parseDocument } from "yaml";
import { DEFAULT_FILM_PIPELINES, defaultPipeline, pipelineOf } from "@studio/runtime";
import { libraryUrlPath } from "@studio/contracts/src/library-url.mjs";
import { FILM_FORMATS, approachInForce, validateFilmFormat } from "@studio/contracts/src/film.mjs";
import type { CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import type { CutAnswer, CutAssemble, CutAssembled, CutCheck, CutRenderStarted, CutStepBack, RenderStopping } from "@studio/contracts/bindings/ts/film-cut.ts";
import {
  FilmError, acceptOutsideCut, assembleCut, assertSlug, checkUnitCut, existingUnitDir, cutHistory, cutStatus, editCut, filmTree, levelOf, listEffects, listFilms,
  nextSteps, readCut, readManifest, readRenderLease, redoCut, renderUnit, revisionOf, undoCut, renderUnitFrame, changeManifest, ManifestConflict, unitKey, unitLabel, unitOf, writeCut,
  filmUnit,
  journalCutChange, type CutChangeKind, type CutLine,
  type CreateFilmInput, type CreateSceneInput, type CreateShotInput, type CutOp, type FilmTree, type SceneNode, type ShotNode, type UnitNode, type UnitRef, type UnitRender,
} from "@studio/film";
import { EventBus, createEvent } from "../events/bus.js";
import type { FilmCreated, FilmSummary, FilmTree as FilmTreeAnswer, RenderInProgress, SceneCreated, ShotCreated, UnitManifest, UnitManifestAnswer, UnitManifestChange } from "../contracts/types.js";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { StyleError, findStyle } from "@studio/style";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { byOf, journalEdit, originOf } from "../journal/edits.js";
import { makeFilm, makeScene, makeShot } from "../workspace/create-film-units.js";
import { MadeUnfinished, MakingNotKnown, UnitCreationError } from "../workspace/create-units.js";
import { applyToMade, pinned } from "../workspace/made-style.js";
import { withoutLibraryPlace, refuse, refuseCarried } from "../errors/index.js";
import { workStarts } from "../requests/keys.js";
import { notMade, onceMade, unitStarts } from "../requests/making.js";

interface FilmRouteOptions {
  root: string;
  bus?: EventBus;
}

interface UnitParams {
  film: string;
  scene: string;
  shot: string;
}

const UNIT = "/api/films/:film/units/:scene/:shot";

const STATUS_OF: Record<string, number> = {
  "bad-slug": 400, "bad-input": 400, "bad-unit": 400, "bad-format": 400, "bad-edit": 400, "bad-manifest": 422, "invalid-cut": 422,
  // A picture kept as a reference only, asked for as material (ADR-0095).
  "reference-only": 409,
  "no-unit": 404, "not-a-film": 404, "no-footage": 404, "missing-file": 404, "no-cut": 409, "revision-conflict": 409, "nothing-to-undo": 409, "nothing-to-redo": 409, "cut-exists": 409,
  "name-taken": 409, locked: 409, blocked: 409, "no-media": 409, "no-units": 409, cancelled: 499,
  "cut-busy": 409, "history-damaged": 409, "render-in-progress": 409, "outside-change": 409, operator: 403,
  "outside-library": 403, "write-failed": 500, "made-unfinished": 500, "making-not-known": 500,
};

/**
 * A refusal of the film's or the style's package, in the gateway's one error
 * (ADR-0079): its problems in `details.problems`, where they were beside the
 * code (#186), and no path of the machine in it (#255).
 */
export function sendError(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (error instanceof StyleError) {
    return refuseCarried(reply, error.code === "no-style" ? 404 : error.code === "ambiguous-style" ? 409 : 422, root, error);
  }
  if (error instanceof UnitCreationError || error instanceof MadeUnfinished || error instanceof MakingNotKnown) return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error, error.details);
  if (error instanceof FilmError) {
    return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error);
  }
  // One of the engine's own folders in the unit is a link (ADR-0088).
  if (error instanceof EngineFolderRefused) return refuseCarried(reply, 409, root, error);
  const e = error as { code?: string; message?: string; problems?: unknown[] };
  if (typeof e?.code === "string" && Array.isArray(e.problems)) {
    return refuseCarried(reply, 422, root, { code: e.code, message: e.message ?? e.code, problems: e.problems });
  }
  throw error;
}

/**
 * What the browser needs beside a node of the tree: where to fetch its files and its render.
 *
 * The manifest goes as its file holds it, whether or not it meets its schema
 * (manifestProblems says where it does not), so the answer has it as any
 * object, not as the manifest @studio/film types it.
 */
/**
 * The quality a render or a check is asked at: absent or null is final, as the
 * route's description says; anything but `final` or `preview` is null (#247).
 * It used to read every value but "preview" as final, so a typo, or a quality
 * a later version adds, started the slow render that replaces the current one.
 */
function qualityOf(value: unknown): "final" | "preview" | null {
  // null is a client's way to say "the default": final, as when left out.
  if (value === undefined || value === null || value === "final") return "final";
  return value === "preview" ? "preview" : null;
}

function refuseQuality(reply: FastifyReply): FastifyReply {
  return refuse(reply, 400, "bad-input", "quality is final or preview; left out or null, it is final");
}

function withUrls<T extends UnitNode<unknown>>(node: T): Omit<T, "manifest"> & { manifest: UnitManifest; url: string; renderUrl: string | null; posterUrl: string | null } {
  const ref = { kind: "film" as const, ...node.ref };
  const inOutput = (file: string | null | undefined) => (file ? libraryUrlPath(ref, `output/${file.split("/output/").pop()}`) : null);
  // A unit's own path is null only for a reference with no film, which a node of the tree never is.
  return { ...node, manifest: node.manifest as UnitManifest, url: libraryUrlPath(ref) ?? "", renderUrl: inOutput(node.render?.path), posterUrl: inOutput(node.render?.poster) };
}

function treeForBrowser(tree: FilmTree) {
  return {
    ...withUrls(tree),
    scenes: tree.scenes.map((scene: SceneNode) => ({ ...withUrls(scene), shots: scene.shots.map((shot: ShotNode) => withUrls(shot)) })),
    next: nextSteps(tree),
  };
}

/** A document read as a mapping: anything else is an empty one. */
function mappingOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * The top-level keys whose value differs between two readings of a document,
 * added and removed ones included, in name order: what a `manifest-changed`
 * line names (#229). Values are compared as JSON.
 */
function changedKeys(before: unknown, after: unknown): string[] {
  const a = mappingOf(before);
  const b = mappingOf(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    .sort();
}

/** One render the gateway started and has not seen finish. */
interface RunningRender {
  key: string;
  quality: "final" | "preview";
  startedAt: string;
  controller: AbortController;
  progress: { unit: string; phase: string; done: number; total: number } | null;
}

export function registerFilmRoutes(app: FastifyInstance, options: FilmRouteOptions): void {
  const { root, bus } = options;
  /* eslint-disable @typescript-eslint/no-explicit-any */

  const unitFrom = (request: FastifyRequest): UnitRef => {
    const { film, scene, shot } = request.params as UnitParams;
    return unitOf(film, scene, shot);
  };

  /**
   * The unit a cut's route names, refused 404 `no-unit` when it is not there,
   * as the manifest's is (#254): a cut read, written, assembled, checked,
   * shown, rendered or kept for a scene or a shot that is not there was
   * answered as an empty cut, and a write or an assemble made the unit.
   */
  const existingUnitFrom = (request: FastifyRequest): UnitRef => {
    const ref = unitFrom(request);
    existingUnitDir(root, ref);
    return ref;
  };

  /** Renders in progress, by film: a film's renders share its units, so one runs at a time. */
  const running = new Map<string, RunningRender>();
  const publish = (type: string, ref: UnitRef, data: Record<string, unknown>) =>
    bus?.publish(createEvent("pipeline", type, { unit: unitKey(ref), ...data }, unitKey(ref)));

  // ── The films, and what a film can be ──────────────────────────────────

  app.get("/api/films", { schema: { description: "The library's films.", tags: ["films"] } as any }, async (): Promise<FilmSummary[]> => {
    return listFilms(root).map((slug) => {
      // What of film.yaml its schema takes, each value on its own: a title
      // by the one rule every route answers a title by (else null, #207), a logline that is a
      // string, a format that is a FilmFormat (else null). The tree reports
      // what is wrong with the file in its manifestProblems. The list used to
      // copy the values as the file held them, so one film whose title was a
      // number broke the whole answer's schema (#202).
      const { manifest } = readManifest<Record<string, unknown>>(root, filmUnit(slug));
      const { logline, format } = manifest ?? {};
      return {
        slug,
        title: unitTitle(manifest),
        logline: typeof logline === "string" ? logline : null,
        format: format !== undefined && validateFilmFormat(format).length === 0 ? format as FilmSummary["format"] : null,
      };
    });
  });

  app.get("/api/film-formats", { schema: { description: "The delivery formats a film can choose.", tags: ["films"] } as any }, async () => FILM_FORMATS);

  app.get("/api/cut-effects", { schema: { description: "The picture and sound effects a cut can use, with their parameters.", tags: ["films"] } as any }, async () => listEffects());

  app.post("/api/films", { schema: { description: "Make a film, whole. Never overwrites: a name taken is 409 name-taken, whatever the film there lacks. An optional `approach` says how it is meant to be made (film.schema.json's Approach, #300). Answers 201 FilmCreated in film-units.schema.json.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      // A style is optional (ADR-0054): when one is asked for, the film takes its format unless it names one, and its own copy of the style.
      const { style, ...input } = (request.body ?? {}) as CreateFilmInput & { style?: string };
      // Before the styles of the film's own folder are looked for by it.
      if (style) assertSlug("film", input.slug);
      const chosen = style ? findStyle(root, style, { project: input.slug }) : null;
      const { created, folder } = await makeFilm(root, { ...input, format: input.format ?? chosen?.scaffold.filmFormat } as CreateFilmInput, unitStarts(request));
      const placed = { kind: "film" as const, unit: input.slug, dir: created.path, folder };
      const worn = await onceMade({ root, ...placed, createdFiles: created.createdFiles }, () => applyToMade(root, { project: input.slug }, placed, chosen, request.log));
      const answer: FilmCreated = { ...created, path: path.relative(root, created.path), ...worn };
      return reply.status(201).send(answer);
    } catch (error) {
      notMade(request, error);
      return sendError(reply, error, root);
    }
  });

  app.post("/api/films/:film/scenes", { schema: { description: "Make a scene of a film, whole: a name taken is 409 name-taken. An optional `approach` gives the scene's own parts of the film's (#300). Answers 201 SceneCreated in film-units.schema.json.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      const { film } = request.params as { film: string };
      const input = { ...(request.body as Omit<CreateSceneInput, "film">), film };
      const { created, folder } = await makeScene(root, input, unitStarts(request));
      // A unit made under a style reads it from the start (ADR-0054).
      const placed = { kind: "scene" as const, unit: `${film}/${input.slug}`, dir: created.path, folder };
      const answer: SceneCreated = { ...created, path: path.relative(root, created.path), ...(await onceMade({ root, ...placed, createdFiles: created.createdFiles }, () => pinned(root, created.ref, placed, request.log))) };
      return reply.status(201).send(answer);
    } catch (error) {
      notMade(request, error);
      return sendError(reply, error, root);
    }
  });

  app.post("/api/films/:film/scenes/:scene/shots", { schema: { description: "Make a shot of a scene, whole: a name taken is 409 name-taken. Answers 201 ShotCreated in film-units.schema.json.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      const { film, scene } = request.params as { film: string; scene: string };
      const input = { ...(request.body as Omit<CreateShotInput, "film" | "scene">), film, scene };
      const { created, folder } = await makeShot(root, input, unitStarts(request));
      const placed = { kind: "shot" as const, unit: `${film}/${scene}/${input.slug}`, dir: created.path, folder };
      const answer: ShotCreated = { ...created, path: path.relative(root, created.path), ...(await onceMade({ root, ...placed, createdFiles: created.createdFiles }, () => pinned(root, created.ref, placed, request.log))) };
      return reply.status(201).send(answer);
    } catch (error) {
      notMade(request, error);
      return sendError(reply, error, root);
    }
  });

  // ── The film at a glance ───────────────────────────────────────────────

  app.get("/api/films/:film/tree", {
    schema: { description: "The film in running order: every scene and shot with its manifest, its cut and where its renders stand.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const { film } = request.params as { film: string };
      const tree = treeForBrowser(filmTree(root, film));
      const answer = (rendering: RenderInProgress | null): FilmTreeAnswer => ({ ...tree, rendering });
      const render = running.get(film);
      if (render) return answer({ unit: render.key, quality: render.quality, startedAt: render.startedAt, progress: render.progress });
      // A render another process started (the agent's, a stage's): it holds the film's lease, and its progress is its own.
      const elsewhere = readRenderLease(root, film);
      // Its unit, quality and start whole, or none of them (#201).
      if (!elsewhere) return answer(null);
      return answer(elsewhere.unit === null
        ? { unit: null, quality: null, startedAt: null, progress: null }
        : { unit: elsewhere.unit, quality: elsewhere.quality, startedAt: elsewhere.startedAt, progress: null });
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  // ── A unit's manifest ──────────────────────────────────────────────────

  /**
   * A unit's manifest as the route answers it: UnitManifestAnswer in
   * film-units.schema.json. A unit that is not there is refused 404 no-unit,
   * as a change of it is: readManifest reads it as a manifest `missing`, and
   * the read used to answer that 200, which a client that goes by the status
   * took for a manifest it can show (#193). A unit whose folder is there and
   * holds no manifest is still read, with the problem `missing`.
   */
  const manifestView = (ref: UnitRef): UnitManifestAnswer => {
    const { manifest, problems, hash } = readManifest(root, ref);
    const level = levelOf(ref);
    // How the unit is meant to be made, part by part, as the tree gives it (#300): a shot reads its scene's.
    const film = level === "film" ? manifest : readManifest(root, filmUnit(ref.channel)).manifest;
    const scene = level === "scene" ? manifest : level === "shot" ? readManifest(root, unitOf(ref.channel, ref.series)).manifest : null;
    return { unit: ref, level, manifest: manifest as UnitManifest, problems, approach: approachInForce(film, scene), hash };
  };

  app.get(`${UNIT}/manifest`, { schema: { description: "A unit's manifest as it is on disk, with what is wrong with it and the state it is in (`hash`, the SHA-256 of its file): UnitManifestAnswer in film-units.schema.json; 404 no-unit for a unit that is not there.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      const ref = unitFrom(request);
      existingUnitDir(root, ref);
      return manifestView(ref);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.put(`${UNIT}/manifest`, {
    schema: { description: "Change a unit's manifest: UnitManifestChange in film-units.schema.json, { set: { field: value | null }, order?: [slugs], expectedHash? }. `approach` is merged part by part, and inside its picture and sound field by field: what is given replaces what it names, null removes it, what is not named stays (#300); every other field is replaced whole, null removing it. Fields and order are written together, only when the result holds; with expectedHash, only when the file is still in the state read, else 409 revision-conflict and nothing written.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = unitFrom(request);
      // A unit that is not there is refused whatever the body asks (#193):
      // a body with nothing to set read it as a manifest missing, 200.
      existingUnitDir(root, ref);
      // The body was in no schema: a state misspelt (`expectedRevision`, as
      // the cut's) was dropped without a word and the change written over
      // whatever had moved on (#194).
      const body = request.body ?? {};
      const problems = validateFilmUnits("UnitManifestChange", body);
      if (problems.length > 0) {
        return refuse(reply, 400, "bad-input", `the change's body is not one it takes: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { problems });
      }
      const { set, order, expectedHash } = body as UnitManifestChange;
      const before = readManifest<Record<string, unknown>>(root, ref).manifest;
      const setting = set !== undefined && Object.keys(set).length > 0;
      // The fields and the order in one write, the state compared on the
      // bytes that write changes (changeManifest): a field set and an order
      // refused no longer leave the field written (#194).
      // A change with nothing to set and no order writes nothing: with a
      // state, the state alone is compared.
      if (setting || order !== undefined || expectedHash !== undefined) {
        changeManifest(root, ref, { ...(setting ? { set } : {}), ...(order !== undefined ? { order } : {}) }, { expectedHash });
      }
      const keys = changedKeys(before, readManifest<Record<string, unknown>>(root, ref).manifest);
      if (keys.length > 0) await journalEdit(root, ref, { type: "manifest-changed", data: { document: "manifest", keys, origin: originOf(request) } }, request.log);
      publish("unit.manifest-changed", ref, {});
      return manifestView(ref);
    } catch (error) {
      if (error instanceof ManifestConflict) {
        return refuseCarried(reply, 409, root, error, { expectedHash: error.expectedHash, hash: error.hash });
      }
      return sendError(reply, error, root);
    }
  });

  // ── Who decides: the pipeline of a unit and of the levels under it ──────

  /** The keys of a unit's pipeline.yaml that say how much a person is asked, by the level they govern. */
  const CONTROL_KEYS = { film: ["pipeline", "scenes", "shots"], scene: ["pipeline", "shots"], shot: ["pipeline"] } as const;

  const controlView = (ref: UnitRef) => {
    const level = levelOf(ref);
    const file = path.join(existingUnitDir(root, ref), "pipeline.yaml");
    let declared: Record<string, unknown> = {};
    try {
      const doc = parseDocument(readFileSync(file, "utf-8")).toJS();
      if (doc && typeof doc === "object" && !Array.isArray(doc)) declared = doc as Record<string, unknown>;
    } catch { /* no declaration here */ }
    let pipeline: string;
    try {
      pipeline = pipelineOf(root, ref);
    } catch {
      pipeline = defaultPipeline(root, ref);
    }
    return {
      unit: ref,
      level,
      /** The pipeline this unit runs, wherever it is declared. */
      pipeline,
      /** What this unit's own pipeline.yaml says, for itself and for the levels under it. */
      declared: Object.fromEntries(CONTROL_KEYS[level].map((key) => [key, typeof declared[key] === "string" ? declared[key] : null])),
      /** What each level runs when nothing declares otherwise. */
      defaults: DEFAULT_FILM_PIPELINES,
    };
  };

  app.get(`${UNIT}/control`, {
    schema: { description: "The pipeline a unit runs and the ones it declares for the levels under it: how much of the film waits for a person.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      return controlView(unitFrom(request));
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.put(`${UNIT}/control`, {
    schema: { description: "Declare the unit's pipeline and that of the levels under it: { pipeline?, scenes?, shots? }, null removing a declaration.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = unitFrom(request);
      const level = levelOf(ref);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const file = path.join(existingUnitDir(root, ref), "pipeline.yaml");
      let source = "";
      try {
        source = readFileSync(file, "utf-8");
      } catch { /* written new */ }
      // An empty or absent file has no mapping to set a key in: start one.
      const document = source.trim() ? parseDocument(source) : new Document({});
      const before = mappingOf(document.toJS());
      for (const [key, value] of Object.entries(body)) {
        if (!(CONTROL_KEYS[level] as readonly string[]).includes(key)) {
          return refuse(reply, 400, "bad-input", `a ${level} declares ${CONTROL_KEYS[level].join(", ")}; not "${key}"`);
        }
        if (value === null) document.delete(key);
        else if (typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) document.set(key, value);
        else return refuse(reply, 400, "bad-input", `"${String(value)}" is not a pipeline id`);
      }
      try {
        writePlaceSync(path.dirname(file), path.dirname(file), file);
      } catch (error) {
        if (!(error instanceof PathRefused)) throw error;
        return refuse(reply, 409, "outside", "pipeline.yaml is a symbolic link that leads out of the unit: it is not written through");
      }
      await inOneGo(root, () => putFile(file, document.toString()));
      const keys = changedKeys(before, mappingOf(document.toJS()));
      if (keys.length > 0) await journalEdit(root, ref, { type: "manifest-changed", data: { document: "control", keys, origin: originOf(request) } }, request.log);
      publish("unit.control-changed", ref, {});
      return controlView(ref);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  // ── A unit's cut ───────────────────────────────────────────────────────

  /**
   * The cut just written, journaled (#229, ADR-0070): how, the revision
   * before and after, its clips and tracks, and whose credential asked, by
   * the one function that makes the line, the agent's tool's too (ADR-0112).
   */
  const journalCut = (request: FastifyRequest, ref: UnitRef, change: CutChangeKind, cut: CutTimeline, more: Pick<CutLine, "previousRevision" | "touched" | "step"> = {}) =>
    journalCutChange(root, ref, { change, cut, origin: originOf(request), ...more }, { warn: (message) => request.log.warn(message) });

  /** What a write of a cut says of the history beside it: why its step back was not kept, for the answer, and the log is told (ADR-0112). */
  interface Kept { why?: string }
  const keptOf = (request: FastifyRequest, ref: UnitRef): Kept & { historyNotKept: (why: string) => void } => {
    const kept: Kept & { historyNotKept: (why: string) => void } = {
      historyNotKept: (why) => {
        kept.why = why;
        request.log.warn(`the cut of ${unitLabel(ref)}: ${why}`);
      },
    };
    return kept;
  };

  /** A unit's cut as its routes answer it: CutAnswer in film-cut.schema.json (#190). */
  const cutView = (request: FastifyRequest, ref: UnitRef, kept: Kept = {}): CutAnswer => {
    const stored = readCut(root, ref);
    return { unit: ref, level: levelOf(ref), cut: stored.cut, exists: stored.exists, hash: stored.hash, outside: stored.outside, history: cutHistory(root, ref, undefined, originOf(request) === "human" ? "person" : "agent"), ...(kept.why ? { historyNotKept: kept.why } : {}), status: cutStatus(root, ref) };
  };

  app.get(`${UNIT}/cut`, { schema: { description: "A unit's cut, with its problems and where its renders stand: CutAnswer in film-cut.schema.json; `exists: false` for a unit with no cut, 404 no-unit for a unit that is not there.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      return cutView(request, existingUnitFrom(request));
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.get(`${UNIT}/cut/check`, { schema: { description: "What a render of the unit's cut would refuse or warn about: files and effects included. 404 no-unit for a unit that is not there.", tags: ["films"] } as any }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      const quality = qualityOf((request.query as { quality?: unknown }).quality);
      if (!quality) return refuseQuality(reply);
      const answer: CutCheck = { problems: await checkUnitCut(root, ref, quality) };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.post(`${UNIT}/cut/accept`, {
    schema: { description: "A person keeps the cut as it is on disk after it was changed outside the studio's tools (ADR-0073): what was held for a lock is released, the change is recorded in the cut's record and the unit's journal says it (`cut-changed`, `change: accept`). Answers CutAnswer. A person's act: refused to the agent's credential, 403 `operator`; a cut that cannot be used is refused 422 `invalid-cut`.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      // Keeping what was done against a person's lock is a person's (ADR-0068,
      // ADR-0070): the gateway's token is the agent's, as for a lock (#229).
      if (originOf(request) !== "human") {
        throw new FilmError(`keeping the cut of ${unitLabel(ref)} as it was changed outside the studio's tools is a person's to do: sign in as the operator`, "operator");
      }
      const stored = readCut(root, ref);
      if (stored.exists && (!stored.cut || stored.problems.some((p) => p.severity === "error") || revisionOf(stored.cut) === 0)) {
        throw new FilmError(`the cut of ${unitLabel(ref)} cannot be used, so it is not kept: write a whole cut with PUT …/cut instead`, "invalid-cut", stored.problems);
      }
      const history = keptOf(request, ref);
      const kept = acceptOutsideCut(root, ref, "person", { historyNotKept: history.historyNotKept });
      const cut = readCut(root, ref).cut;
      if (kept && cut) {
        await journalCut(request, ref, "accept", cut, { previousRevision: kept.recorded.revision, touched: kept.touched });
      }
      return cutView(request, ref, history);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.put(`${UNIT}/cut`, {
    schema: { description: "Write an edit of the cut: { cut, expectedRevision } or { ops, expectedRevision }. Refused when the cut moved on since it was read, and 404 no-unit for a unit that is not there. Operations sent with the gateway token are the agent's: refused on a clip or track a person locked, and to lock or unlock.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      const body = (request.body ?? {}) as { cut?: CutTimeline; ops?: CutOp[]; expectedRevision?: number };
      if (typeof body.expectedRevision !== "number") {
        return refuse(reply, 400, "bad-input", "expectedRevision is required: the revision the edit was made on");
      }
      let written: CutTimeline;
      // Who edits is the request's credential too (#229): the operator key is
      // a person's, the gateway token the agent's, and the agent changes,
      // moves or removes no clip a person locked, nor locks or unlocks one.
      const editor = originOf(request) === "human" ? "person" : "agent";
      const history = keptOf(request, ref);
      const { historyNotKept } = history;
      if (Array.isArray(body.ops)) written = editCut(root, ref, body.ops, { editor, expectedRevision: body.expectedRevision, historyNotKept }).cut;
      // The whole cut is written as whose credential sent it: the agent's
      // does not release a cut held for a change against a lock (ADR-0073).
      else if (body.cut) written = writeCut(root, ref, body.cut, { expectedRevision: body.expectedRevision, by: editor, historyNotKept });
      else return refuse(reply, 400, "bad-input", "give cut or ops");
      await journalCut(request, ref, "edit", written);
      // Who wrote it is the request's credential, not a constant (#229).
      publish("cut.changed", ref, { by: originOf(request), change: "edit", revision: written.revision, previousRevision: written.revision - 1 });
      return cutView(request, ref, history);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  // A step of the cut's history taken back, or done again (ADR-0112): by
  // whose credential asks, as an edit is, and written as a new revision.
  for (const way of ["undo", "redo"] as const) {
    app.post(`${UNIT}/cut/${way}`, {
      schema: {
        description: way === "undo"
          ? "Take back the last step of the unit's cut: CutStepBack in film-cut.schema.json, { expectedRevision }. The cut before the step is written as a new revision. 409 nothing-to-undo, revision-conflict, history-damaged when the cut before is not kept as it was, or outside-change for a cut held. With the operator's key, whoever made the step; with the gateway token, the agent's, only its own: 403 operator for any other, and 400 bad-edit when the step back would change what a person locked. Answers CutAnswer, whose `history` says what can be taken back next."
          : "Do again the step of the unit's cut last taken back: CutStepBack in film-cut.schema.json, { expectedRevision }. Written as a new revision. 409 nothing-to-redo once the cut was written otherwise. Refused as an undo is. Answers CutAnswer.",
        tags: ["films"],
      } as any,
    }, async (request, reply) => {
      try {
        const ref = existingUnitFrom(request);
        const body = request.body ?? {};
        const problems = validateFilmCut("CutStepBack", body);
        if (problems.length > 0) {
          return refuse(reply, 400, "bad-input", `the body is not one the ${way} takes: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { problems });
        }
        const by = originOf(request) === "human" ? "person" : "agent";
        const history = keptOf(request, ref);
        const taken = (way === "undo" ? undoCut : redoCut)(root, ref, { by, expectedRevision: (body as CutStepBack).expectedRevision, historyNotKept: history.historyNotKept });
        await journalCut(request, ref, way, taken.cut, { step: taken.step });
        publish("cut.changed", ref, { by: originOf(request), change: way, revision: taken.cut.revision, previousRevision: taken.cut.revision - 1 });
        return cutView(request, ref, history);
      } catch (error) {
        return sendError(reply, error, root);
      }
    });
  }

  app.post(`${UNIT}/cut/assemble`, {
    schema: { description: "Make the unit's cut, or bring it in step with what is under it: a shot from its media, a scene from its shots, the film from its scenes. Body: CutAssemble in film-cut.schema.json, { media?, in?, seconds?, replace?, transition?, expectedRevision? }; expectedRevision 0 stands for no cut, or one with no revision. 404 no-unit for a unit that is not there.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      // The body was passed whole to the film package, in no schema: a field
      // misspelt was dropped without a word, and a revision sent as a word was
      // compared as one (#250).
      const body = request.body ?? {};
      const problems = validateFilmCut("CutAssemble", body);
      if (problems.length > 0) {
        return refuse(reply, 400, "bad-input", `the assemble's body is not one it takes: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { problems });
      }
      const history = keptOf(request, ref);
      const result = await assembleCut(root, ref, { ...(body as CutAssemble), askedBy: originOf(request) === "human" ? "person" : "agent", historyNotKept: history.historyNotKept });
      await journalCut(request, ref, "assemble", result.cut);
      publish("cut.changed", ref, { by: originOf(request), change: "assemble", revision: result.cut.revision, previousRevision: result.cut.revision - 1 });
      const answer: CutAssembled = { ...cutView(request, ref, history), notes: result.notes };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.post(`${UNIT}/cut/frame`, {
    schema: { description: "One frame of the cut as an image, with every effect: { frame, width? }. What the timeline shows at an instant.", tags: ["films"] } as any,
  }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      const body = (request.body ?? {}) as { frame?: number; width?: number };
      const frame = await renderUnitFrame(root, ref, Number(body.frame ?? 0), { width: Math.min(1280, Math.max(160, Number(body.width ?? 960))), preview: true });
      // Relative to the library: the static mount serves it.
      return { ...frame, url: `/library/${frame.path.split("/").map(encodeURIComponent).join("/")}` };
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  // ── Rendering ──────────────────────────────────────────────────────────

  app.post(`${UNIT}/cut/render`, {
    schema: {
      description: "Start a render of the unit's cut: { quality: final|preview, from?, to? (frames), cascade?, force? }. Answers at once; progress and the result arrive as events, and the tree shows the render in progress. 404 no-unit for a unit that is not there.",
      tags: ["films"],
    } as any,
  }, async (request, reply) => {
    let ref: UnitRef;
    try {
      ref = existingUnitFrom(request);
    } catch (error) {
      return sendError(reply, error, root);
    }
    const body = (request.body ?? {}) as { quality?: unknown; from?: number; to?: number; cascade?: boolean; force?: boolean };
    const quality = qualityOf(body.quality);
    if (!quality) return refuseQuality(reply);
    await workStarts(request);
    // Asked and started with nothing awaited between, so that two requests cannot both pass.
    const current = running.get(ref.channel);
    if (current) {
      return refuse(reply, 409, "render-in-progress", `${current.key} is being rendered (${current.quality}): wait for it, or stop it`, { rendering: current.key });
    }
    const elsewhere = readRenderLease(root, ref.channel);
    if (elsewhere) {
      // Taken and not yet written, the lease says no unit: the refusal names none (#201).
      return refuse(reply, 409, "render-in-progress", elsewhere.unit === null
        ? "A render of the film is being started by another process, the agent's or a stage's: wait for it"
        : `${elsewhere.unit} is being rendered (${elsewhere.quality}) by another process, the agent's or a stage's: wait for it`,
      { rendering: elsewhere.unit });
    }
    const status = cutStatus(root, ref);
    if (status.state === "no-cut" || status.state === "invalid-cut") {
      return refuseCarried(reply, 409, root, { code: status.state, message: status.reason, problems: status.problems });
    }
    const job: RunningRender = { key: unitKey(ref), quality, startedAt: new Date().toISOString(), controller: new AbortController(), progress: null };
    running.set(ref.channel, job);
    publish("render.started", ref, { quality });
    const range = body.from !== undefined || body.to !== undefined
      ? { from: Math.max(0, Math.round(body.from ?? 0)), to: Math.round(body.to ?? Number.MAX_SAFE_INTEGER) }
      : undefined;
    let lastPublished = 0;
    void renderUnit(root, ref, {
      quality,
      actor: request.principal === "operator" ? "human" : "gateway",
      by: byOf(request),
      signal: job.controller.signal,
      ...(range ? { range } : {}),
      ...(body.cascade === false ? { cascade: false } : {}),
      ...(body.force ? { force: true } : {}),
      onProgress: (progress) => {
        job.progress = { unit: progress.unit, phase: progress.phase, done: progress.done, total: progress.total };
        // At most four a second: a film has hundreds of windows, and each subscriber redraws on every event.
        const now = Date.now();
        if (now - lastPublished > 250 || progress.done === progress.total) {
          lastPublished = now;
          publish("render.progress", ref, { ...job.progress, quality });
        }
      },
    }).then((render: UnitRender) => {
      const flatten = (r: UnitRender): { unit: string; renderId: string; reused: boolean }[] =>
        [...r.cascaded.flatMap(flatten), { unit: unitKey(r.unit), renderId: r.renderId, reused: r.reused }];
      publish("render.completed", ref, {
        quality, renderId: render.renderId, path: render.path, current: render.current, reused: render.reused,
        frames: render.frames, durationSeconds: render.durationSeconds,
        // Frames a second and size, when the render's pointer keeps them (#245).
        ...(render.fps !== undefined ? { fps: render.fps } : {}),
        ...(render.width !== undefined ? { width: render.width } : {}),
        ...(render.height !== undefined ? { height: render.height } : {}),
        units: flatten(render),
        warnings: render.warnings.map((warning) => warning.message),
        url: `/library/${render.path.split("/").map(encodeURIComponent).join("/")}`,
        // What the render did: the windows of picture it drew and those it kept from before. Null when it rendered nothing.
        work: render.result?.work ?? null,
      });
    }).catch((error: unknown) => {
      const e = error as { code?: string; message?: string; problems?: unknown[] };
      request.log.warn(`render of ${unitLabel(ref)} failed: ${e.message ?? String(error)}`);
      // A stop that came while it read what the cut names has the process's name for one: a client is told the same word whenever it came.
      const code = job.controller.signal.aborted && e.code === "PROCESS_CANCELLED" ? "cancelled" : e.code ?? "render-failed";
      publish("render.failed", ref, { quality, code, message: withoutLibraryPlace(e.message ?? String(error), root), problems: e.problems ?? [] });
    }).finally(() => {
      if (running.get(ref.channel) === job) running.delete(ref.channel);
    });
    const started: CutRenderStarted = { rendering: job.key, quality, startedAt: job.startedAt };
    return reply.status(202).send(started);
  });

  app.delete("/api/films/:film/render", { schema: { description: "Stop the film's render in progress.", tags: ["films"] } as any }, async (request, reply) => {
    const { film } = request.params as { film: string };
    const job = running.get(film);
    if (!job) return refuse(reply, 404, "no-render", "nothing of this film is being rendered");
    job.controller.abort();
    const answer: RenderStopping = { stopping: job.key };
    return answer;
  });
}

