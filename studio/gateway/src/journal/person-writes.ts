// ---------------------------------------------------------------------------
// What a person changes while an agent works, told from the agent's (ADR-0090)
// ---------------------------------------------------------------------------
// When a turn of the agent ends, each file of the unit that is not as it was
// is said to be the agent's work. The file routes change files through the
// history function, which sets a person's change apart by itself. These routes
// write a unit's files by other means (the film package, the runtime, a
// review's thread): while they serve a person, what they write is set apart
// here, around the handler. What the agent asks of them is its own, and is
// found at the turn's end as anything it writes is.
//
// The table says where each writes. A route that writes a unit's files and
// goes neither through the history function nor through this table has a
// person's change said to be the agent's, when a turn is open on the unit.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest } from "fastify";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { noteTurns, settleTurns } from "@studio/contracts/src/turn-files.mjs";
import { cutPath, filmUnit, levelOf, manifestName, recordPath, unitDir, unitOf, type UnitRef, type UnitRender } from "@studio/film";
import { dependentsOf, styleDirOf, stylePinPath, type StyleTarget } from "@studio/style";
import { originOf } from "./edits.js";

type Params = Record<string, string>;
interface Asked {
  root: string;
  params: Params;
  body: Record<string, unknown>;
}
/** The files and folders a route writes; `after`, when only its answer says which: the whole unit is then settled before. */
type Where = (asked: Asked) => string[];
interface Writes {
  before: Where;
  after?: (asked: Asked, answer: unknown) => string[];
}

const refOf = ({ params }: Asked): UnitRef => unitOf(params.film!, params.scene!, params.shot!);
const unit: Where = ({ root, params }) => [episodePath(root, params.channel!, params.series!, params.episode!)];
const inUnit = (...paths: string[]): Writes => ({ before: (asked) => paths.map((path) => join(unit(asked)[0]!, path)) });

const cut: Writes = { before: (asked) => [cutPath(asked.root, refOf(asked)), recordPath(asked.root, refOf(asked))] };

/** A style's folder, and the pin on it of each unit that reads it. */
const style: Writes = {
  before: ({ root, params }) => {
    const target: StyleTarget = params.series === "_" ? { project: params.project! } : { project: params.project!, series: params.series! };
    return [styleDirOf(root, target), ...dependentsOf(root, target).map((ref) => stylePinPath(root, ref))];
  },
};

/** The outputs an execution's answer names, of one stage or of several. */
const outputs = (asked: Asked, answer: unknown): string[] => {
  const { outcome, report } = (answer ?? {}) as { outcome?: { outputs?: unknown }; report?: { stages?: { outputs?: unknown }[] } };
  return [outcome, ...(report?.stages ?? [])]
    .flatMap((stage) => (Array.isArray(stage?.outputs) ? stage.outputs : []))
    .filter((path): path is string => typeof path === "string")
    .map((path) => (path.startsWith("/") ? path : join(unit(asked)[0]!, path)));
};

const FILM_UNIT = "/api/films/:film/units/:scene/:shot";
const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const MUSIC = "assets/sounds";
const REVIEWS = inUnit("reviews");

/** What each route writes, by its method and its address. */
const WRITES: Record<string, Writes> = {
  [`PUT ${FILM_UNIT}/cut`]: cut,
  [`POST ${FILM_UNIT}/cut/assemble`]: cut,
  [`POST ${FILM_UNIT}/cut/accept`]: cut,
  [`PUT ${FILM_UNIT}/manifest`]: {
    before: (asked) => [join(unitDir(asked.root, refOf(asked)), manifestName(levelOf(refOf(asked))))],
  },
  [`PUT ${FILM_UNIT}/control`]: { before: (asked) => [join(unitDir(asked.root, refOf(asked)), "pipeline.yaml")] },
  // A unit made in the film, and the film's manifest, which lists its scenes.
  "POST /api/films/:film/scenes": {
    before: ({ root, params, body }) => {
      const film = unitDir(root, filmUnit(params.film!));
      return [join(film, manifestName("film")), ...(typeof body.slug === "string" ? [unitDir(root, unitOf(params.film!, body.slug))] : [])];
    },
  },
  "POST /api/films/:film/scenes/:scene/shots": {
    before: ({ root, params, body }) => (typeof body.slug === "string" ? [unitDir(root, unitOf(params.film!, params.scene!, body.slug))] : []),
  },
  "POST /api/films/:film/footage": { before: ({ root, params }) => [join(unitDir(root, filmUnit(params.film!)), "footage")] },
  "PATCH /api/films/:film/footage/:clip": { before: ({ root, params }) => [join(unitDir(root, filmUnit(params.film!)), "footage")] },
  "POST /api/style/:project/:series": style,
  "PUT /api/style/:project/:series/params/:param": style,
  "PUT /api/style/:project/:series/brief": style,
  "POST /api/style/:project/:series/renew": style,
  [`POST ${UNIT}/reviews`]: REVIEWS,
  [`POST ${UNIT}/reviews/:threadId/messages`]: REVIEWS,
  [`PATCH ${UNIT}/reviews/:threadId/messages/:messageId`]: REVIEWS,
  [`PATCH ${UNIT}/reviews/:threadId/resolve`]: REVIEWS,
  [`POST ${UNIT}/assets/select`]: inUnit("assets/manifest.json"),
  [`POST ${UNIT}/music/render`]: inUnit(MUSIC),
  // The take selected is put at its stage's paths, and the files of the one before that it has not are removed: at once.
  [`POST ${UNIT}/stages/:stage/select`]: { before: unit },
  // These can last: only what they say they made is theirs.
  [`POST ${UNIT}/stages/:stage/execute`]: { before: unit, after: outputs },
  [`POST ${UNIT}/execute`]: { before: unit, after: outputs },
};

/** The routes of the table: a test holds each to be one the gateway has. */
export const PERSON_WRITES: readonly string[] = Object.keys(WRITES);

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
    await tried(request, () => settleTurns(root, writes.before(asked), { warn: (message) => request.log.warn(message), waitMs: WAIT_MS }));
    around.set(request, { asked, writes });
  });

  app.addHook("onSend", async (request, _reply, payload) => {
    const { asked, writes } = around.get(request) ?? {};
    if (asked && writes) {
      await tried(request, async () => {
        const answer = writes.after && typeof payload === "string" ? JSON.parse(payload) as unknown : null;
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
    request.log.debug(`what a person changes could not be told from the agent's work: ${error instanceof Error ? error.message : String(error)}`);
  }
}
