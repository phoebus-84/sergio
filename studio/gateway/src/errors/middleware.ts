import { StepNotPutBack } from "@studio/contracts/src/file-history.mjs";
import { RecordNotKept } from "@studio/contracts/src/guarded-write.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import type { FastifyInstance } from "fastify";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { DoorRefused } from "@studio/contracts/src/doors.mjs";
import { GatewayError, ErrorCode, correlationFor, refuse, withoutLibraryPlace, type ErrorCodeType } from "./index.js";

/** The code for a status a refusal already carries; any other 4xx is a BAD_REQUEST that keeps its status. */
const CODE_FOR_STATUS: Record<number, ErrorCodeType> = {
  400: ErrorCode.BAD_REQUEST,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  416: ErrorCode.RANGE_NOT_SATISFIABLE,
  429: ErrorCode.TOO_MANY_REQUESTS,
};

/**
 * Register global error handler on the Fastify instance.
 *
 * - GatewayErrors are serialized to the structured envelope.
 * - An error that already carries a 4xx status (Fastify's own: a body that
 *   does not parse or is too large; @fastify/static's: a range past the end,
 *   a path with `..`) is the caller's mistake: it keeps its status, is
 *   answered in the envelope with a code for it, and is not logged as a
 *   fault (#243, #198).
 * - A unit the layout cannot place (a film's shot named without its scene)
 *   is the caller's mistake too, wherever a route resolved it: 400 (#233).
 * - Unknown errors are wrapped and logged; the client sees a generic
 *   INTERNAL error to avoid leaking internals.
 * - Whatever message it passes on, the library roots' places are taken out
 *   of it: a path in the library is said relative to it (#255).
 */
export function registerErrorHandler(app: FastifyInstance, options: { libraryRoots?: readonly string[] } = {}): void {
  const roots = options.libraryRoots ?? [];
  /** A body as it is sent: no message or detail passed on says where the library is on the machine (#255). */
  const placeless = <T>(body: T): T => roots.reduce((out, root) => withoutLibraryPlace(out, root), body);
  app.setErrorHandler((error, request, reply) => {
    // Fastify validation errors
    if (error.validation) {
      const gwErr = new GatewayError({
        code: ErrorCode.VALIDATION,
        message: error.message,
        correlationId: correlationFor(request),
        details: { validation: error.validation },
      });
      return reply.status(gwErr.statusCode).send(placeless(gwErr.toJSON()));
    }

    if (error instanceof GatewayError) {
      return reply.status(error.statusCode).send(placeless(error.toJSON()));
    }

    const correlationId = correlationFor(request);

    if (error instanceof UnitNameError) {
      const gwErr = new GatewayError({
        code: ErrorCode.BAD_REQUEST,
        message: error.message,
        correlationId,
        details: { reason: error.code },
      });
      return reply.status(gwErr.statusCode).send(placeless(gwErr.toJSON()));
    }

    // One of the engine's own folders in a unit is a link (ADR-0088).
    if (error instanceof EngineFolderRefused) {
      const gwErr = new GatewayError({ code: ErrorCode.ENGINE_FOLDER, message: error.message, correlationId });
      return reply.status(gwErr.statusCode).send(placeless(gwErr.toJSON()));
    }

    // A file of a person's, or a record of the engine's, by a writer that is no file route (contracts doors.mjs).
    if (error instanceof DoorRefused) {
      return refuse(reply, 403, error.code, error.message, { ...error.details });
    }

    // A move or a folder made of files another process holds (ADR-0084).
    if (error instanceof FilesBusyError) {
      const gwErr = new GatewayError({ code: ErrorCode.FILE_BUSY, message: error.message, correlationId });
      return reply.status(gwErr.statusCode).send(gwErr.toJSON());
    }

    // A file and the record the engine keeps of it could not both be written, or a step not be put back whole: what stayed is said.
    if (error instanceof RecordNotKept || error instanceof StepNotPutBack) {
      request.log.error({ err: error, correlationId }, "A change was not kept whole");
      return refuse(reply, 500, ErrorCode.INTERNAL, error.message, error instanceof RecordNotKept ? { path: error.path } : undefined);
    }

    const status = error.statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      request.log.info({ err: { message: error.message, code: error.code, statusCode: status }, correlationId }, "Request refused");
      // Only Fastify's own body limit is said in bytes, the refusing route's;
      // a plugin's 413 (multipart's file count or size) keeps its own message.
      const overBodyLimit = error.code === "FST_ERR_CTP_BODY_TOO_LARGE";
      const limit = request.routeOptions?.bodyLimit ?? app.initialConfig.bodyLimit;
      const gwErr = new GatewayError({
        code: CODE_FOR_STATUS[status] ?? ErrorCode.BAD_REQUEST,
        message: overBodyLimit ? `The body is larger than this route takes: at most ${limit} bytes.` : error.message,
        correlationId,
        statusCode: status,
        ...(overBodyLimit ? { details: { limit } } : {}),
      });
      return reply.status(status).send(placeless(gwErr.toJSON()));
    }

    // Unknown error – log and return generic
    request.log.error({ err: error, correlationId }, "Unhandled error");

    const gwErr = new GatewayError({
      code: ErrorCode.INTERNAL,
      message: "An unexpected internal error occurred.",
      correlationId,
    });

    return reply.status(gwErr.statusCode).send(placeless(gwErr.toJSON()));
  });
}
