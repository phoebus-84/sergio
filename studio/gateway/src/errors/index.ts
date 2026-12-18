import { randomUUID } from "node:crypto";

// ── Error codes ──────────────────────────────────────────────────────────────

export const ErrorCode = {
  // Gateway-level
  GATEWAY_NOT_READY: "GATEWAY_NOT_READY",
  CONFIG_ERROR: "CONFIG_ERROR",
  TOKEN_ERROR: "TOKEN_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",

  // Runtime
  RUNTIME_UNREACHABLE: "RUNTIME_UNREACHABLE",
  RUNTIME_TIMEOUT: "RUNTIME_TIMEOUT",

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

  /** A change, through a route of a level's files, of a record only the engine writes (#264). */
  ENGINE_RECORD: "ENGINE_RECORD",

  // A request Fastify or one of its plugins refused with a status of its own
  FORBIDDEN: "FORBIDDEN",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  RANGE_NOT_SATISFIABLE: "RANGE_NOT_SATISFIABLE",
} as const;

export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

// ── Structured application error ─────────────────────────────────────────────

/**
 * Every error emitted by the gateway carries:
 *  - a machine-readable `code`
 *  - a user-actionable `message`
 *  - a `correlationId` for tracing across components
 *  - optional `details` for structured context (never secrets)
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
  toJSON(): Record<string, unknown> {
    return {
      error: this.code,
      message: this.message,
      correlationId: this.correlationId,
      ...(this.details ? { details: this.details } : {}),
    };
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
      return 404;
    case ErrorCode.CONFLICT:
      return 409;
    case ErrorCode.PAYLOAD_TOO_LARGE:
      return 413;
    case ErrorCode.UNSUPPORTED_MEDIA_TYPE:
      return 415;
    case ErrorCode.RANGE_NOT_SATISFIABLE:
      return 416;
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
