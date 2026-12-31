import { randomUUID } from "node:crypto";
import { withoutLibraryPlace } from "@studio/agent/mcp/answer-size.mjs";
import { withoutPlaces } from "../lib/places.js";
import { REPLAYED_HEADER } from "@studio/contracts/src/request-key.mjs";
import { isStepId } from "@studio/contracts/src/step-id.mjs";
import type { FastifyReply, FastifyRequest } from "fastify";

// ── Error codes ──────────────────────────────────────────────────────────────

export const ErrorCode = {
  // Gateway-level
  GATEWAY_NOT_READY: "GATEWAY_NOT_READY",
  CONFIG_ERROR: "CONFIG_ERROR",
  TOKEN_ERROR: "TOKEN_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  /** An agent is not started in a folder whose files decide what it runs, or where its login goes (ADR-0114). */
  AGENT_START_FOLDER: "AGENT_START_FOLDER",

  // Runtime
  RUNTIME_UNREACHABLE: "RUNTIME_UNREACHABLE",
  RUNTIME_TIMEOUT: "RUNTIME_TIMEOUT",
  /** The runtime ran and refused: asking again changes nothing. */
  RUNTIME_REFUSED: "RUNTIME_REFUSED",

  // Pi
  PI_DISCONNECTED: "PI_DISCONNECTED",
  PI_RPC_ERROR: "PI_RPC_ERROR",
  PI_TIMEOUT: "PI_TIMEOUT",

  // Adapter
  ADAPTER_UNREACHABLE: "ADAPTER_UNREACHABLE",

  // Generic
  INTERNAL: "INTERNAL",
  VALIDATION: "VALIDATION",
  NOT_FOUND: "NOT_FOUND",
  /** A route names a unit (channel, series, episode) that is not in the library. */
  UNIT_NOT_FOUND: "UNIT_NOT_FOUND",
  BAD_REQUEST: "BAD_REQUEST",
  /** A write over a state the caller did not read: a file that moved on since, or is gone. */
  CONFLICT: "CONFLICT",
  FILE_BUSY: "FILE_BUSY",
  /** A kept version whose bytes are no longer those its id says: never put back (ADR-0088). */
  REVISION_DAMAGED: "REVISION_DAMAGED",
  /** A kept version whose bytes are no longer kept: a person freed its space, or removed it (ADR-0094). */
  REVISION_NOT_KEPT: "REVISION_NOT_KEPT",
  /** One of the engine's own folders in a unit (`.making`, `.revisions`, `.cut`, `.cache/…`) is a link: nothing is written or removed through it (ADR-0088). */
  ENGINE_FOLDER: "ENGINE_FOLDER",

  /** A folder that is, or holds, a 3D set with a job under way at its provider: not moved, renamed or deleted (ADR-0138). */
  SET_JOB_UNDER_WAY: "SET_JOB_UNDER_WAY",

  /** A change, through a route of a level's files, of a record only the engine writes (#264). */
  ENGINE_RECORD: "ENGINE_RECORD",

  // What a route of the library names and the library does not hold (#200):
  // the first level, from the top, that is not there.
  CHANNEL_NOT_FOUND: "CHANNEL_NOT_FOUND",
  SERIES_NOT_FOUND: "SERIES_NOT_FOUND",
  SCENE_NOT_FOUND: "SCENE_NOT_FOUND",
  EPISODE_NOT_FOUND: "EPISODE_NOT_FOUND",
  SHOT_NOT_FOUND: "SHOT_NOT_FOUND",

  // A review thread, or a message of it, that the episode does not hold.
  THREAD_NOT_FOUND: "THREAD_NOT_FOUND",
  MESSAGE_NOT_FOUND: "MESSAGE_NOT_FOUND",
  /** Other words for a message of a thread, sent with another credential than its author's (ADR-0080). */
  NOT_THE_AUTHOR: "NOT_THE_AUTHOR",

  // A request Fastify or one of its plugins refused with a status of its own
  FORBIDDEN: "FORBIDDEN",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  RANGE_NOT_SATISFIABLE: "RANGE_NOT_SATISFIABLE",
  TOO_MANY_REQUESTS: "TOO_MANY_REQUESTS",

  // A file measured to be drawn small (#220)
  /** FFmpeg or FFprobe is not on the gateway's machine. */
  FFMPEG_UNAVAILABLE: "FFMPEG_UNAVAILABLE",
  /** The measure ran past its time-out: it may be made when the machine is less busy. */
  MEASURE_TIMEOUT: "MEASURE_TIMEOUT",
} as const;

export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

// ── The one shape ────────────────────────────────────────────────────────────

/**
 * Every error the gateway serves over HTTP, whatever refused: GatewayError of
 * @studio/contracts' gateway-error.schema.json (ADR-0079, #186).
 *
 *  - `error`: a code a client switches on, the gateway's SCREAMING_SNAKE_CASE
 *    or the kebab-case of the package a route carries a refusal over from;
 *  - `message`: a sentence a client can show;
 *  - `correlationId`: the request's `X-Correlation-Id`, or one made here;
 *  - `details`: what there is to say beside it (never a secret, never a path
 *    of the machine: a path is the one asked, relative to its level);
 *  - `retryable`: true when the same request may succeed later unchanged;
 *    absent otherwise.
 */
export interface ErrorAnswer {
  error: string;
  message: string;
  correlationId: string;
  details?: Record<string, unknown>;
  retryable?: boolean;
}

/** Codes that say "not now", not "not this": the same request may succeed later. */
const RETRYABLE = new Set<string>([
  ErrorCode.GATEWAY_NOT_READY, ErrorCode.RUNTIME_UNREACHABLE, ErrorCode.RUNTIME_TIMEOUT,
  ErrorCode.PI_DISCONNECTED, ErrorCode.PI_TIMEOUT, ErrorCode.ADAPTER_UNREACHABLE, ErrorCode.TOO_MANY_REQUESTS, ErrorCode.MEASURE_TIMEOUT, ErrorCode.FILE_BUSY,
  "render-in-progress", "cut-busy",
]);

/** An error's body, in the one shape. */
export function errorAnswer(
  code: string,
  message: string,
  options: { details?: Record<string, unknown>; correlationId?: string; retryable?: boolean } = {},
): ErrorAnswer {
  const retryable = options.retryable ?? (RETRYABLE.has(code) || undefined);
  return {
    error: code,
    message,
    correlationId: options.correlationId ?? randomUUID(),
    ...(options.details && Object.keys(options.details).length > 0 ? { details: options.details } : {}),
    ...(retryable ? { retryable: true } : {}),
  };
}

/** The ids made for requests that sent none, kept while the request is. */
const madeIds = new WeakMap<object, string>();

/**
 * A request's correlation id: the one it sent in `x-correlation-id` when it
 * sent one of the shape the engine's own have, else one made for it, the same
 * each time it is asked. Every refusal says it, and the log lines about the
 * request too. What a client sends is only ever data: never a name on the disk.
 */
export function correlationFor(request: FastifyRequest): string {
  const header = request.headers?.["x-correlation-id"];
  const sent = (Array.isArray(header) ? header : [header]).find(isStepId);
  if (sent) return sent;
  let made = madeIds.get(request);
  if (!made) madeIds.set(request, (made = randomUUID()));
  return made;
}

/**
 * Refuse a request whose `x-correlation-id` is not of the shape the engine's
 * own ids have (contracts step-id.mjs): it would be kept for ever in a
 * journal, and a line of a step nobody can ask for. An empty one is none.
 * Registered by the server as an onRequest hook, before any route is asked.
 */
export async function refuseMisshapenCorrelation(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const sent = [request.headers["x-correlation-id"]].flat().filter((id) => id !== undefined && id !== "");
  if (sent.every(isStepId)) return undefined;
  return refuse(reply, 400, ErrorCode.BAD_REQUEST,
    "x-correlation-id is not an id this gateway takes: a UUID (lower case) or a ULID, after a word in lower case and `_` or not, as in run_01KCAW2Q0000000000000000G1", { header: "x-correlation-id" });
}

/** The correlation id of the request a reply answers. */
export function correlationOf(reply: FastifyReply): string | undefined {
  return reply.request ? correlationFor(reply.request) : undefined;
}

/** Whether a request is asked of a production route, whose answers are in the runtime's words. */
const isProduction = (request: FastifyRequest): boolean => ((request.routeOptions?.schema as { tags?: string[] } | undefined)?.tags ?? []).includes("production");

/**
 * An error body as it is sent, whatever built it (a GatewayError made without
 * the request, a plugin's, a package's words carried over): with the request's
 * correlation id, and with no place of the machine in its words, which
 * `placeless` takes out. Registered by the server as an onSend hook; a body
 * that is not the one shape is sent as it is, but for a production route's
 * answer in the runtime's words (`{ ok, … }`: its refusal at 200, what a stage
 * came to and why, the unit it made), which are held to the same.
 */
export function refusalAsSent(request: FastifyRequest, reply: FastifyReply, payload: unknown, placeless: <T>(body: T) => T = (body) => body): unknown {
  if (typeof payload !== "string") return payload;
  if (reply.statusCode < 300 && isProduction(request) && payload.startsWith('{"ok":')) return JSON.stringify(placeless(JSON.parse(payload)));
  if (reply.statusCode < 400) return payload;
  // An answer given again is the first request's, its correlation id with it (ADR-0103).
  if (reply.getHeader(REPLAYED_HEADER) !== undefined) return payload;
  if (!String(reply.getHeader("content-type") ?? "").includes("json")) return payload;
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch {
    return payload;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || !("error" in body) || !("correlationId" in body)) return payload;
  return JSON.stringify(placeless({ ...body, correlationId: correlationFor(request) }));
}

/**
 * Refuse in the one shape: the way a route answers an error it builds itself,
 * with a code of the gateway's or of the package it carries the refusal over
 * from (`no-unit`, `bad-input`, …). Never `reply.status(n).send({ error … })`
 * by hand: a test walks every route and holds its refusals to the schema.
 */
export function refuse(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
  options: { retryable?: boolean } = {},
): FastifyReply {
  return reply.status(status).send(errorAnswer(code, message, { details, correlationId: correlationOf(reply), ...options }));
}

/**
 * A refusal a route carries over from a package (the film's, the style's, the
 * music's): their messages and problems name a file by where it is, and the
 * gateway does not say where the library is on the machine (#255). A path
 * in the library is said from the library's top; the library itself, as such.
 */
export { withoutLibraryPlace, withoutPlaces };

/** A package's refusal, in the one shape: its code, its message and its problems, none saying where the library is. */
export function refuseCarried(
  reply: FastifyReply,
  status: number,
  root: string,
  error: { code: string; message: string; problems?: readonly unknown[] },
  details: Record<string, unknown> = {},
  options: { retryable?: boolean } = {},
): FastifyReply {
  const problems = error.problems && error.problems.length > 0 ? { problems: error.problems } : {};
  return refuse(reply, status, error.code, withoutLibraryPlace(error.message, root), withoutLibraryPlace({ ...problems, ...details }, root), options);
}

// ── Structured application error ─────────────────────────────────────────────

/**
 * An error a route throws, answered by the error handler in the one shape
 * (errors/middleware.ts).
 */
export class GatewayError extends Error {
  public readonly code: ErrorCodeType;
  public readonly correlationId: string;
  public readonly details?: Record<string, unknown>;
  public readonly statusCode: number;

  constructor(opts: {
    code: ErrorCodeType;
    message: string;
    correlationId?: string;
    details?: Record<string, unknown>;
    statusCode?: number;
  }) {
    super(opts.message);
    this.name = "GatewayError";
    this.code = opts.code;
    this.correlationId = opts.correlationId ?? randomUUID();
    this.details = opts.details;
    this.statusCode = opts.statusCode ?? statusForCode(opts.code);
  }

  /** Serialize for the API response body (secrets already redacted). */
  toJSON(): ErrorAnswer {
    return errorAnswer(this.code, this.message, { correlationId: this.correlationId, ...(this.details ? { details: this.details } : {}) });
  }
}

/** Map error codes to HTTP status codes. */
function statusForCode(code: ErrorCodeType): number {
  switch (code) {
    case ErrorCode.UNAUTHORIZED:
      return 401;
    case ErrorCode.FORBIDDEN:
    case ErrorCode.ENGINE_RECORD:
      return 403;
    case ErrorCode.NOT_FOUND:
    case ErrorCode.UNIT_NOT_FOUND:
    case ErrorCode.CHANNEL_NOT_FOUND:
    case ErrorCode.SERIES_NOT_FOUND:
    case ErrorCode.SCENE_NOT_FOUND:
    case ErrorCode.EPISODE_NOT_FOUND:
    case ErrorCode.SHOT_NOT_FOUND:
      return 404;
    case ErrorCode.CONFLICT:
    case ErrorCode.FILE_BUSY:
    case ErrorCode.REVISION_DAMAGED:
    case ErrorCode.ENGINE_FOLDER:
    case ErrorCode.SET_JOB_UNDER_WAY:
      return 409;
    case ErrorCode.REVISION_NOT_KEPT:
      return 410;
    case ErrorCode.PAYLOAD_TOO_LARGE:
      return 413;
    case ErrorCode.UNSUPPORTED_MEDIA_TYPE:
      return 415;
    case ErrorCode.RANGE_NOT_SATISFIABLE:
      return 416;
    case ErrorCode.RUNTIME_REFUSED:
      return 422;
    case ErrorCode.TOO_MANY_REQUESTS:
      return 429;
    case ErrorCode.VALIDATION:
    case ErrorCode.BAD_REQUEST:
      return 400;
    case ErrorCode.CONFIG_ERROR:
    case ErrorCode.TOKEN_ERROR:
      return 500;
    case ErrorCode.GATEWAY_NOT_READY:
    case ErrorCode.RUNTIME_UNREACHABLE:
    case ErrorCode.RUNTIME_TIMEOUT:
    case ErrorCode.PI_DISCONNECTED:
    case ErrorCode.PI_RPC_ERROR:
    case ErrorCode.PI_TIMEOUT:
    case ErrorCode.ADAPTER_UNREACHABLE:
      return 503;
    case ErrorCode.INTERNAL:
    default:
      return 500;
  }
}
