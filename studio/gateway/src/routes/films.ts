// ---------------------------------------------------------------------------
// Film routes (ADR-0050)
// ---------------------------------------------------------------------------
// A film's units are reached by every route an episode is — files, journal,
// stages, budget, reviews — as /api/channels/<film>/series/<scene>/episodes/
// <shot>, with `_` for the level itself. What is here is what only a film
// has: the film as a tree in running order, its units' manifests and who
// decides on them. Its footage log and its units' cuts, which an episode has
// too, are in footage.ts and cuts.ts; the cuts' routes are registered here.
//
// The work itself is @studio/film's, the same code the agent's tools and the
// render stage call. The gateway carries the request there (ADR-0027).
// ---------------------------------------------------------------------------

import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { Document, parseDocument } from "yaml";
import { DEFAULT_FILM_PIPELINES, defaultPipeline, pipelineOf } from "@studio/runtime";
import { libraryUrlPath } from "@studio/contracts/src/library-url.mjs";
import { FILM_FORMATS, approachInForce, validateFilmFormat } from "@studio/contracts/src/film.mjs";
import {
  assertSlug, existingUnitDir, filmTree, levelOf, listEffects, listFilms,
  nextSteps, readManifest, changeManifest, ManifestConflict, unitKey, unitOf,
  filmUnit,
  type CreateFilmInput, type CreateSceneInput, type CreateShotInput, type FilmTree, type SceneNode, type ShotNode, type UnitNode, type UnitRef,
} from "@studio/film";
import { EventBus, createEvent } from "../events/bus.js";
import type { FilmCreated, FilmSummary, FilmTree as FilmTreeAnswer, SceneCreated, ShotCreated, UnitManifest, UnitManifestAnswer, UnitManifestChange } from "../contracts/types.js";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { findStyle } from "@studio/style";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { journalEdit, originOf } from "../journal/edits.js";
import { makeFilm, makeScene, makeShot } from "../workspace/create-film-units.js";
import { applyToMade, pinned } from "../workspace/made-style.js";
import { refuse, refuseCarried } from "../errors/index.js";
import { notMade, onceMade, unitStarts } from "../requests/making.js";
import { registerFilmCutRoutes, renderInProgress, type RunningRenders } from "./cuts.js";
import { sendError } from "./unit-refusals.js";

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

/**
 * What the browser needs beside a node of the tree: where to fetch its files and its render.
 *
 * The manifest goes as its file holds it, whether or not it meets its schema
 * (manifestProblems says where it does not), so the answer has it as any
 * object, not as the manifest @studio/film types it.
 */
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

export function registerFilmRoutes(app: FastifyInstance, options: FilmRouteOptions): void {
  const { root, bus } = options;
  /* eslint-disable @typescript-eslint/no-explicit-any */

  const unitFrom = (request: FastifyRequest): UnitRef => {
    const { film, scene, shot } = request.params as UnitParams;
    return unitOf(film, scene, shot);
  };

  /** Renders in progress, by film: a film's renders share its units, so one runs at a time. */
  const running = new Map() as RunningRenders;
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
      const answer: FilmTreeAnswer = { ...tree, rendering: renderInProgress(root, film, running.get(film)) };
      return answer;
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

  // ── The cuts of its units, and their renders ───────────────────────────

  registerFilmCutRoutes(app, { root, bus, running });
}
