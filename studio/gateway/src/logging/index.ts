import type { FastifyRequest } from "fastify";
import type { LoggingConfig } from "../config/schema.js";

export { MOST_TEXT, redactObject, redactHeaders, redactLine, redactText, redactUrl, redactWhole, SENSITIVE_KEY_PATTERNS, SENSITIVE_HEADER_PATTERNS, REDACTED } from "./redact.js";
import { redactLine, redactText, redactUrl } from "./redact.js";

/**
 * The gateway's logger options. One function, so the server and the test
 * that pins what reaches the log are looking at the same configuration.
 *
 * Every line passes through `redactLine` as it is written, at every level and
 * whoever wrote it: a plugin logs what it likes of a request, its headers
 * included, so the rule is held where the line leaves and not field by
 * field. It is not a choice: `redactSecrets` is still taken, so that a
 * configuration that has it loads, and changes nothing.
 *
 * It happens to the line, never to the live request: the auth middleware
 * reads the Authorization header as it came.
 *
 * The request serializer is Fastify 4's own (lib/logger.js) with the address
 * passed through `redactUrl`.
 */
export function gatewayLoggerOptions(config: LoggingConfig) {
  return {
    level: config.level,
    hooks: { streamWrite: redactLine },
    serializers: {
      req(req: FastifyRequest) {
        return {
          method: req.method,
          url: redactUrl(req.url),
          version: ((v) => (Array.isArray(v) ? v[0] : v))(req.headers?.["accept-version"]),
          hostname: req.hostname,
          remoteAddress: req.ip,
          remotePort: req.socket ? req.socket.remotePort : undefined,
        };
      },
    },
    transport: config.pretty
      ? { target: "pino-pretty", options: { colorize: true } }
      : undefined,
  };
}

/** Say a line where the process was started, for what is said outside the log (before it is made, or by what is handed none): held to the log's rule. */
export function say(line: string, how: "error" | "warn" = "error"): void {
  console[how](redactText(line));
}
