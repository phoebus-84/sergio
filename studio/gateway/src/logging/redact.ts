/**
 * What a log line never holds: a credential, whatever wrote it there.
 *
 * One rule, by name: the name of a field, of a header, of a parameter of an
 * address, of a variable. `redactLine` applies it to a whole line as it is
 * written, so that what a plugin or Fastify itself logs is held to it as much
 * as what a route does (logging/index.ts gives it to the logger). Separate
 * from the logging configuration, so that the audit's entries use it too.
 */

// ── Sensitive field patterns ────────────────────────────────────────────────

export const SENSITIVE_KEY_PATTERNS = [
  /token/i,
  /secret/i,
  /password/i,
  /authorization/i,
  /api[_-]?key/i,
  /credential/i,
  /bearer/i,
  /private[_-]?key/i,
  /access[_-]?key/i,
  // A variable or a header that ends in a key's name: FAL_KEY, xi-api-key.
  /[a-z][_-]key$/i,
];

export const SENSITIVE_HEADER_PATTERNS = [
  /authorization/i,
  /x-api-key/i,
  /cookie/i,
  /set-cookie/i,
];

/** A parameter of an address that opens something by itself: a token, a signature, a key. */
const SECRET_QUERY_NAMES = [/^sig$/i, /signature/i, /^key$/i, /^(?:pass|pwd|auth|jwt|code)$/i, ...SENSITIVE_KEY_PATTERNS];

export const REDACTED = "[REDACTED]";

/**
 * Recursively walk an object and replace sensitive values.
 * Returns a new object; never mutates the input.
 */
export function redactObject(obj: unknown, depth: number = 0): unknown {
  if (depth > 10) return obj; // safety net

  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    return obj.map((v) => redactObject(v, depth + 1));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERNS.some((p) => p.test(key))) {
      result[key] = REDACTED;
    } else if (typeof value === "object" && value !== null) {
      result[key] = redactObject(value, depth + 1);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Redact sensitive headers from a headers object.
 * Returns a new object; never mutates the input.
 */
export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string | string[] | undefined> {
  const result: Record<string, string | string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_PATTERNS.some((p) => p.test(key))) {
      result[key] = REDACTED;
    } else {
      result[key] = value;
    }
  }
  return result;
}

const isSecretField = (name: string): boolean => [...SENSITIVE_KEY_PATTERNS, ...SENSITIVE_HEADER_PATTERNS].some((p) => p.test(name));

/** Whether a parameter's name, as it is written in an address, is one whose value is never said: read as the gateway reads it, decoded. */
function isSecretParameter(written: string): boolean {
  let name = written.replace(/\+/g, " ").trim();
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not one that decodes: judged as it is written.
  }
  return SECRET_QUERY_NAMES.some((p) => p.test(name));
}

/**
 * An address with the value of every secret parameter replaced: its path, its
 * other parameters and the secret ones' names stay. `/ws?token=…` carries a
 * credential because a browser's WebSocket sends no header, a library
 * address its signature (ADR-0071): the log keeps `exp` and hides `sig`.
 */
export function redactUrl(url: string): string {
  return url.replace(/([?&])([^=&#]*)=([^&#]*)/g, (whole, mark: string, name: string) => (isSecretParameter(name) ? `${mark}${name}=${REDACTED}` : whole));
}

/** A text with every credential it says by its name replaced: in an address, after `Bearer`, in a header or a variable written out. */
export function redactText(text: string): string {
  return text
    .replace(/([?&])([^=&#\s"'<>]+)=([^&#\s"'<>]*)/g, (whole, mark: string, name: string) => (isSecretParameter(name) ? `${mark}${name}=${REDACTED}` : whole))
    // Who an address is opened as: https://name:password@host
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi, `$1${REDACTED}@`)
    .replace(/\b((?:proxy-)?authorization|(?:set-)?cookie|x-api-key)(["']?\s*[:=]\s*["']?)[^\s"'][^\r\n"']*/gi, `$1$2${REDACTED}`)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`)
    .replace(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD))=[^\s"',]+/g, `$1=${REDACTED}`);
}

const isBytes = (value: object): value is { type: "Buffer"; data: unknown[] } =>
  (value as { type?: unknown }).type === "Buffer" && Array.isArray((value as { data?: unknown }).data);

/** A value of a line, held to the rule: a secret's field says nothing, a text is read, bytes are only counted. */
function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  // Headers as Node gives them raw are a list: a name, then its value.
  if (Array.isArray(value)) {
    return value.map((item, at) => (at % 2 === 1 && typeof value[at - 1] === "string" && typeof item === "string" && isSecretField(value[at - 1] as string) ? REDACTED : redactValue(item)));
  }
  // What came over a connection, as it came, may be a whole request.
  if (isBytes(value)) return `[${value.data.length} bytes]`;
  return Object.fromEntries(Object.entries(value).map(([name, held]) => [
    name,
    // A count or a yes is no secret, and `tokens: 12` is worth reading.
    (typeof held === "string" || (typeof held === "object" && held !== null)) && isSecretField(name) ? REDACTED : redactValue(held),
  ]));
}

/** A line of the log, as it is about to be written, with no credential in it. */
export function redactLine(line: string): string {
  let held: unknown;
  try {
    held = JSON.parse(line);
  } catch {
    return redactText(line);
  }
  return `${JSON.stringify(redactValue(held))}\n`;
}
