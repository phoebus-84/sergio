// ---------------------------------------------------------------------------
// A unit's cut: read, written, assembled, shown at a frame and rendered
// ---------------------------------------------------------------------------
// The same routes at two addresses: a film's unit, under the film (ADR-0050),
// and a series' episode, under the episode (ADR-0116). What a route takes,
// does, answers and says on the stream is one code. An address says whose unit
// it names, whose renders go one at a time, and where one is stopped.
//
// The work itself is @studio/film's, and the laying of an episode's cut
// @studio/episode's: the same code the agent's tools and the render stage call. The gateway carries the request there (ADR-0027); it
// keeps the renders it started so that a second request does not start the
// same one twice, and so that a person can stop one.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { assembleEpisodeCut, type NotLaid } from "@studio/episode";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import type { CutAnswer, CutAssemble, CutAssembled, CutCheck, CutRendering, CutRenderStarted, CutStepBack, RenderStopping } from "@studio/contracts/bindings/ts/film-cut.ts";
import {
  FilmError, acceptOutsideCut, assembleCut, checkUnitCut, cutHistory, cutLevelOf, cutStatus, editCut, existingCutUnitDir, existingUnitDir, journalCutChange, readCut, readRenderLease,
  redoCut, renderUnit, renderUnitFrame, revisionOf, undoCut, unitKey, unitLabel, unitOf, whenCutIsFree, writeCut,
  type AssembleOptions, type AssembleResult, type CutChangeKind, type CutLine, type CutOp, type UnitRef, type UnitRender,
} from "@studio/film";
import type { RenderInProgress } from "../contracts/types.js";
import { refuse, refuseCarried, withoutLibraryPlace } from "../errors/index.js";
import { createEvent, type EventBus } from "../events/bus.js";
import { byOf, originOf } from "../journal/edits.js";
import { workStarts } from "../requests/keys.js";
import { sendError } from "./unit-refusals.js";

export interface CutRouteOptions {
  root: string;
  bus?: EventBus;
}

/** One render the gateway started and has not seen finish. */
export interface RunningRender {
  key: string;
  quality: "final" | "preview";
  startedAt: string;
  controller: AbortController;
  progress: { unit: string; phase: string; done: number; total: number } | null;
}

/** Renders in progress, by whose they are: a film's, whose units share theirs, by its name, and an episode's by its key. One of each runs at a time. */
export type RunningRenders = Map<string, RunningRender>;

/** What is being rendered of a film or an episode: by this gateway, with how far it is, or by another process, which holds the lease and whose progress is its own; null when nothing is. */
export function renderInProgress(root: string, of: UnitRef | string, render: RunningRender | undefined): RenderInProgress | null {
  if (render) return { unit: render.key, quality: render.quality, startedAt: render.startedAt, progress: render.progress };
  const elsewhere = readRenderLease(root, of);
  // Its unit, quality and start whole, or none of them (#201).
  if (!elsewhere) return null;
  return elsewhere.unit === null
    ? { unit: null, quality: null, startedAt: null, progress: null }
    : { unit: elsewhere.unit, quality: elsewhere.quality, startedAt: elsewhere.startedAt, progress: null };
}

/** Stop a render this gateway started. */
function stopRender(reply: FastifyReply, job: RunningRender | undefined, what: string): RenderStopping | FastifyReply {
  if (!job) return refuse(reply, 404, "no-render", `nothing of this ${what} is being rendered`);
  job.controller.abort();
  return { stopping: job.key };
}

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

/** Where a unit's cut is asked for. */
interface CutAddress {
  prefix: string;
  tags: string[];
  /** Whose renders go one at a time. */
  what: "film" | "episode";
  /**
   * The unit a cut's route names, refused 404 `no-unit` when it is not there,
   * as the manifest's is (#254): a cut read, written, assembled, checked,
   * shown, rendered or kept for a unit that is not there was answered as an
   * empty cut, and a write or an assemble made the unit.
   */
  existingUnitFrom: (request: FastifyRequest) => UnitRef;
  heldBy: (ref: UnitRef) => string;
  running: RunningRenders;
  /** Makes the unit's cut from what is under it; `notLaid` of an episode's alone. */
  assemble: (root: string, ref: UnitRef, options: AssembleOptions) => Promise<AssembleResult & { notLaid?: NotLaid[] }>;
  /** What the descriptions say of this address alone. */
  whatElse: { assemble: string; inProgress: string };
}

/** The cut of a film's units; `running` is the film's own, which its tree shows. */
export function registerFilmCutRoutes(app: FastifyInstance, { running, ...options }: CutRouteOptions & { running: RunningRenders }): void {
  const { root } = options;
  registerCutRoutes(app, options, {
    prefix: "/api/films/:film/units/:scene/:shot", tags: ["films"], what: "film", running,
    existingUnitFrom: (request) => {
      const { film, scene, shot } = request.params as { film: string; scene: string; shot: string };
      const ref = unitOf(film, scene, shot);
      existingUnitDir(root, ref);
      return ref;
    },
    heldBy: (ref) => ref.channel,
    assemble: assembleCut,
    whatElse: { assemble: "", inProgress: "the tree" },
  });

  app.delete("/api/films/:film/render", { schema: { description: "Stop the film's render in progress.", tags: ["films"] } as never }, async (request, reply) =>
    stopRender(reply, running.get((request.params as { film: string }).film), "film"));
}

/** The cut of a series' episode (ADR-0116). A film's unit has its cut at the film's address alone. */
export function registerEpisodeCutRoutes(app: FastifyInstance, options: CutRouteOptions): void {
  const { root } = options;
  const prefix = "/api/channels/:channel/series/:series/episodes/:episode";
  const running: RunningRenders = new Map();
  const existingUnitFrom = (request: FastifyRequest): UnitRef => {
    const { channel, series, episode } = request.params as UnitRef;
    const ref = { channel, series, episode };
    if (projectKind(root, channel) === "film") {
      throw new FilmError(`${unitKey(ref)} is a film's unit, not an episode: its cut is at /api/films/${channel}/units/${series}/${episode}/cut`, "not-an-episode");
    }
    existingCutUnitDir(root, ref);
    return ref;
  };
  registerCutRoutes(app, options, {
    prefix, tags: ["production"], what: "episode", running, existingUnitFrom, heldBy: unitKey, assemble: assembleEpisodeCut,
    whatElse: { assemble: "An episode's from its sections, each rendered to a file, and the sounds of its compiled timeline, whole or not at all: 409 no-sections, sections-not-current or sounds-not-current, which name what is missing, and nothing is written; it renders nothing. It takes replace and expectedRevision alone, and its answer's `notLaid` says what the timeline has and a cut cannot (ADR-0131). ", inProgress: "GET …/cut/render" },
  });

  app.get(`${prefix}/cut/render`, { schema: { description: "The render of the episode's cut that is running, whichever process started it: CutRendering in film-cut.schema.json, null when none is.", tags: ["production"] } as never }, async (request, reply) => {
    try {
      const ref = existingUnitFrom(request);
      const answer: CutRendering = { rendering: renderInProgress(root, ref, running.get(unitKey(ref))) };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.delete(`${prefix}/cut/render`, { schema: { description: "Stop the render of the episode's cut that this gateway started: RenderStopping in film-cut.schema.json; 404 no-render when it started none that runs.", tags: ["production"] } as never }, async (request, reply) => {
    try {
      return stopRender(reply, running.get(unitKey(existingUnitFrom(request))), "episode");
    } catch (error) {
      return sendError(reply, error, root);
    }
  });
}

function registerCutRoutes(app: FastifyInstance, { root, bus }: CutRouteOptions, { prefix, tags, what, existingUnitFrom, heldBy, running, assemble, whatElse }: CutAddress): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const publish = (type: string, ref: UnitRef, data: Record<string, unknown>) =>
    bus?.publish(createEvent("pipeline", type, { unit: unitKey(ref), ...data }, unitKey(ref)));

  /**
   * The cut just written, journaled (#229, ADR-0070): how, the revision
   * before and after, its clips and tracks, and whose credential asked, by
   * the one function that makes the line, the agent's tool's too (ADR-0112).
   */
  const journalCut = (request: FastifyRequest, ref: UnitRef, change: CutChangeKind, cut: CutTimeline | null, more: Pick<CutLine, "previousRevision" | "touched" | "step"> = {}) =>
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
    return { unit: ref, level: cutLevelOf(root, ref), cut: stored.cut, exists: stored.exists, hash: stored.hash, outside: stored.outside, history: cutHistory(root, ref, undefined, originOf(request) === "human" ? "person" : "agent"), ...(kept.why ? { historyNotKept: kept.why } : {}), status: cutStatus(root, ref) };
  };

  app.get(`${prefix}/cut`, { schema: { description: "A unit's cut, with its problems and where its renders stand: CutAnswer in film-cut.schema.json; `exists: false` for a unit with no cut, 404 no-unit for a unit that is not there.", tags } as any }, async (request, reply) => {
    try {
      return cutView(request, existingUnitFrom(request));
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.get(`${prefix}/cut/check`, { schema: { description: "What a render of the unit's cut would refuse or warn about: files and effects included. 404 no-unit for a unit that is not there.", tags } as any }, async (request, reply) => {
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

  app.post(`${prefix}/cut/accept`, {
    schema: { description: "A person keeps the cut as it is on disk after it was changed outside the studio's tools (ADR-0073): what was held for a lock is released, the change is recorded in the cut's record and the unit's journal says it (`cut-changed`, `change: accept`). Answers CutAnswer. A person's act: refused to the agent's credential, 403 `operator`; a cut that cannot be used is refused 422 `invalid-cut`.", tags } as any,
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
      const kept = await whenCutIsFree(root, () => acceptOutsideCut(root, ref, "person", { historyNotKept: history.historyNotKept }));
      const cut = readCut(root, ref).cut;
      if (kept && (cut || kept.hash === null)) {
        await journalCut(request, ref, "accept", cut, { previousRevision: kept.recorded.revision, touched: kept.touched });
      }
      return cutView(request, ref, history);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.put(`${prefix}/cut`, {
    schema: { description: "Write an edit of the cut: { cut, expectedRevision } or { ops, expectedRevision }. Refused when the cut moved on since it was read, and 404 no-unit for a unit that is not there. Operations sent with the gateway token are the agent's: refused on a clip or track a person locked, and to lock or unlock.", tags } as any,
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
      const { ops, cut, expectedRevision } = body;
      if (Array.isArray(ops)) written = await whenCutIsFree(root, () => editCut(root, ref, ops, { editor, expectedRevision, historyNotKept }).cut);
      // The whole cut is written as whose credential sent it: the agent's
      // does not release a cut held for a change against a lock (ADR-0073).
      else if (cut) written = await whenCutIsFree(root, () => writeCut(root, ref, cut, { expectedRevision, by: editor, historyNotKept }));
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
    app.post(`${prefix}/cut/${way}`, {
      schema: {
        description: way === "undo"
          ? "Take back the last step of the unit's cut: CutStepBack in film-cut.schema.json, { expectedRevision }. The cut before the step is written as a new revision. 409 nothing-to-undo, revision-conflict, history-damaged when the cut before is not kept as it was, or outside-change for a cut held. With the operator's key, whoever made the step; with the gateway token, the agent's, only its own: 403 operator for any other, and 400 bad-edit when the step back would change what a person locked. Answers CutAnswer, whose `history` says what can be taken back next."
          : "Do again the step of the unit's cut last taken back: CutStepBack in film-cut.schema.json, { expectedRevision }. Written as a new revision. 409 nothing-to-redo once the cut was written otherwise. Refused as an undo is. Answers CutAnswer.",
        tags,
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
        const taken = await whenCutIsFree(root, () => (way === "undo" ? undoCut : redoCut)(root, ref, { by, expectedRevision: (body as CutStepBack).expectedRevision, historyNotKept: history.historyNotKept }));
        await journalCut(request, ref, way, taken.cut, { step: taken.step });
        publish("cut.changed", ref, { by: originOf(request), change: way, revision: taken.cut.revision, previousRevision: taken.cut.revision - 1 });
        return cutView(request, ref, history);
      } catch (error) {
        return sendError(reply, error, root);
      }
    });
  }

  app.post(`${prefix}/cut/assemble`, {
    schema: { description: `Make the unit's cut, or bring it in step with what is under it: a shot from its media, a scene from its shots, the film from its scenes. ${whatElse.assemble}Body: CutAssemble in film-cut.schema.json, { media?, in?, seconds?, replace?, transition?, expectedRevision? }; expectedRevision 0 stands for no cut, or one with no revision. 404 no-unit for a unit that is not there.`, tags } as any,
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
      const result = await assemble(root, ref, { ...(body as CutAssemble), askedBy: originOf(request) === "human" ? "person" : "agent", historyNotKept: history.historyNotKept });
      await journalCut(request, ref, "assemble", result.cut);
      publish("cut.changed", ref, { by: originOf(request), change: "assemble", revision: result.cut.revision, previousRevision: result.cut.revision - 1 });
      const answer: CutAssembled = { ...cutView(request, ref, history), notes: result.notes, ...(result.notLaid ? { notLaid: result.notLaid } : {}) };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.post(`${prefix}/cut/frame`, {
    schema: { description: "One frame of the cut as an image, with every effect: { frame, width? }. What the timeline shows at an instant.", tags } as any,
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

  app.post(`${prefix}/cut/render`, {
    schema: {
      description: `Start a render of the unit's cut: { quality: final|preview, from?, to? (frames), cascade?, force? }. Answers at once; progress and the result arrive as events, and ${whatElse.inProgress} shows the render in progress. 404 no-unit for a unit that is not there.`,
      tags,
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
    const current = running.get(heldBy(ref));
    if (current) {
      return refuse(reply, 409, "render-in-progress", `${current.key} is being rendered (${current.quality}): wait for it, or stop it`, { rendering: current.key });
    }
    const elsewhere = readRenderLease(root, ref);
    if (elsewhere) {
      // Taken and not yet written, the lease says no unit: the refusal names none (#201).
      return refuse(reply, 409, "render-in-progress", elsewhere.unit === null
        ? `A render of the ${what} is being started by another process, the agent's or a stage's: wait for it`
        : `${elsewhere.unit} is being rendered (${elsewhere.quality}) by another process, the agent's or a stage's: wait for it`,
      { rendering: elsewhere.unit });
    }
    const status = cutStatus(root, ref);
    // One that is gone is none to render, held or not.
    if (status.state === "no-cut" || status.state === "invalid-cut" || !status.cut.exists) {
      return refuseCarried(reply, 409, root, { code: status.cut.exists ? status.state : "no-cut", message: status.reason, problems: status.problems });
    }
    const job: RunningRender = { key: unitKey(ref), quality, startedAt: new Date().toISOString(), controller: new AbortController(), progress: null };
    running.set(heldBy(ref), job);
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
      if (running.get(heldBy(ref)) === job) running.delete(heldBy(ref));
    });
    const started: CutRenderStarted = { rendering: job.key, quality, startedAt: job.startedAt };
    return reply.status(202).send(started);
  });
}
