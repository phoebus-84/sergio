/**
 * What a log line does not hold: what is named there as a credential, whatever
 * wrote it.
 *
 * One rule, by name: the name of a field, of a header, of a parameter of an
 * address, of a variable, or the word a credential is sent after (`Bearer`,
 * `Key`). What nothing names (a key in a folder's name, or alone after a `?`)
 * cannot be told from any other word, and is logged. A text is read once,
 * from its start to its end, up to `MOST_TEXT`. `redactLine` applies it to a whole line as it is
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
  /passphrase/i,
  /signature/i,
  // A name that is one, or a variable, a header or a field that ends in a key's: FAL_KEY, xi-api-key, operatorKey.
  /^(?:sig|key|auth|jwt|pass|pwd)$/i,
  /[a-z0-9][_-](?:key|sig|jwt|pwd)$/i,
  /[a-z0-9]Key$/,
];

export const SENSITIVE_HEADER_PATTERNS = [
  /authorization/i,
  /x-api-key/i,
  /cookie/i,
  /set-cookie/i,
];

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

const SECRET_NAMES = [...SENSITIVE_KEY_PATTERNS, ...SENSITIVE_HEADER_PATTERNS];
/** The end of a name says what it is: a longer one is judged by its last characters. */
const NAME_READ = 128;

/** Whether a name is a credential's: read decoded, as many times over as it was encoded. `code` is one in an address alone: elsewhere it is an error's. */
function isSecretName(written: string, inAddress = false): boolean {
  let name = written.length > NAME_READ ? written.slice(-NAME_READ) : written;
  for (let i = 0; i < 4 && name.includes("%"); i++) {
    // Each by itself: one that is no byte of a text does not keep the others from being read.
    const read = name.replace(/%([0-9a-f]{2})/gi, (_whole, byte: string) => String.fromCharCode(parseInt(byte, 16)));
    if (read === name) break;
    name = read;
  }
  name = name.replace(/\+/g, " ").trim();
  // `token[]`, `a[key]`: any of its parts.
  return name.split(/[[\]]+/).some((part) => SECRET_NAMES.some((p) => p.test(part)) || (inAddress && /^code$/i.test(part)));
}

/** What parts an address held in another's parameter, as it is written there: encoded, once or more. */
const ENCODED_SIGN = /(%(?:25)*(?:3f|26|23|3b|3d|3a|22|7b|7d|2c|20))/i;

/**
 * A word with the value of every secret parameter of an address, or field of a
 * JSON, held in it encoded replaced (`next=%3Ftoken%3D…`); whether its last
 * value goes on to its end, and so maybe after it.
 */
function redactEncoded(word: string): { text: string; open: boolean } {
  const parts = word.split(ENCODED_SIGN);
  const sign = (at: number): string => (parts[at] ?? "").slice(-2).toLowerCase();
  let open = false;
  for (let at = 0; at < parts.length; at += 2) {
    if (parts[at] === "" || !(isSecretName(parts[at]!, true) || /^bearer$/i.test(parts[at]!))) continue;
    // The signs between a name and its value have nothing between them: `%22%3A%22`.
    let next = at;
    let named = false;
    do {
      named ||= /^(?:3d|3a)$/.test(sign(next + 1)) || (sign(next + 1) === "20" && /^bearer$/i.test(parts[at]!));
      next += 2;
    } while (parts[next] === "" && /^(?:3d|3a|22|20)$/.test(sign(next + 1)));
    if (!named || next >= parts.length) continue;
    // Up to what ends it; its own `=` do not.
    let to = next;
    while (to + 2 < parts.length && /^(?:3d|3a)$/.test(sign(to + 1))) to += 2;
    for (let i = next + 1; i <= to; i++) parts[i] = "";
    parts[next] = REDACTED;
    open = to + 2 >= parts.length;
    at = to;
  }
  return { text: parts.join(""), open };
}

/** The longest text read, in characters. What a longer one goes on with is not read and not written: the line says how long it was. */
export const MOST_TEXT = 16 * 1024;

/** A text up to what is read of it, and whether it was longer. */
function shortened(text: string, read: (part: string, cut: boolean) => string): string {
  if (text.length <= MOST_TEXT) return read(text, false);
  return `${read(text.slice(0, MOST_TEXT), true)}… (cut: ${text.length} characters)`;
}

/**
 * An address with the value of every secret parameter replaced: its path, its
 * other parameters and the secret ones' names stay. `/ws?token=…` carries a
 * credential because a browser's WebSocket sends no header, a library
 * address its signature (ADR-0071): the log keeps `exp` and hides `sig`.
 */
export function redactUrl(url: string): string {
  return shortened(url, (part) => part.split(/([?&#;])/).map((piece, at) => {
    const equals = at % 2 === 0 && at > 0 ? piece.indexOf("=") : -1;
    if (equals >= 0 && isSecretName(piece.slice(0, equals), true)) return `${piece.slice(0, equals)}=${REDACTED}`;
    return at % 2 === 0 && ENCODED_SIGN.test(piece) ? piece.slice(0, equals + 1) + redactEncoded(piece.slice(equals + 1)).text : piece;
  }).join(""));
}

/** What a name, a word or a credential is written with. */
const WORD = /[A-Za-z0-9_.~%+\-]/;
const CREDENTIAL = /[A-Za-z0-9_.~%+\-/=:]/;
const SPACE = /[ \t]/;
/** What ends a word of a text that may be an address. */
const ENDS_WORD = /[\s"'<>`]/;
/** The most blanks or bars looked over between a name and its value. */
const MOST_BETWEEN = 16;

/** Whether an unquoted word after `name:` is a value, and not the sentence going on: it is long, or has a digit in it. */
const looksHeld = (word: string): boolean => word.length >= 20 || (word.length >= 8 && /[0-9]/.test(word));

/**
 * A text with what it names as a credential replaced, read in one pass: every
 * loop below goes on from where the last one stopped, and what is looked at
 * ahead of it is bounded, or ends where the next look begins.
 */
export function redactWhole(text: string, cut = false): string {
  const out: string[] = [];
  const end = text.length;
  let i = 0;
  // Of the word of the text being read, where it ends and its last `@`: found once for each.
  let wordEnd = -1;
  let lastAt = -1;

  const run = (from: number, of: RegExp): number => {
    let j = from;
    while (j < end && of.test(text[j]!)) j++;
    return j;
  };
  const blanks = (from: number): number => {
    let j = from;
    while (j < end && j - from < MOST_BETWEEN && SPACE.test(text[j]!)) j++;
    return j;
  };
  /** A quote at `from`, with the bars before it when it is one of a text held in another's; null for none. */
  const quoteAt = (from: number): string | null => {
    let j = from;
    while (j < end && j - from < MOST_BETWEEN && text[j] === "\\") j++;
    return text[j] === '"' || text[j] === "'" || text[j] === "`" ? text.slice(from, j + 1) : null;
  };
  /** Where a quoted value ends: at the quote it began with, not at one inside it. The end of the text when it is not closed. */
  const closing = (quote: string, from: number): number => {
    let bars = 0;
    for (let j = from; j < end; j++) {
      if (text[j] === "\\") bars++;
      else {
        if (text[j] === quote.at(-1) && (bars === quote.length - 1 || (quote.length === 1 && bars % 2 === 0))) return j - (quote.length - 1);
        bars = 0;
      }
    }
    return end;
  };
  /** Where a credential ends that goes on after a line break: a line that begins with a word which names nothing. */
  const overLines = (from: number, folded = false): number => {
    let j = from;
    for (;;) {
      const next = text[j] === "\r" && text[j + 1] === "\n" ? j + 2 : text[j] === "\n" ? j + 1 : j;
      if (next === j) return j;
      if (folded && SPACE.test(text[next] ?? "")) {
        // A header's own next line begins with a blank; another field written under it, and where an error was thrown, do too.
        const word = run(next, SPACE);
        const after = run(word, WORD);
        if (after === word || (text[after] === ":" && /\s/.test(text[after + 1] ?? " ")) || text.startsWith("at ", word)) return j;
        j = after;
        while (j < end && !/[\r\n]/.test(text[j]!)) j++;
        continue;
      }
      const word = run(next, WORD);
      if (word === next || text[word] === ":" || text[word] === "=") return j;
      j = run(word, CREDENTIAL);
    }
  };
  const replaced = (from: number, to: number): void => {
    out.push(text.slice(i, from), REDACTED);
    i = to;
  };

  /** The value named by what ends at `at`, replaced; false when there is none there. */
  const valueAfter = (name: string, at: number, inAddress: boolean): boolean => {
    let j = at;
    // The name's own quote, or the bracket of `a[token]`.
    const named = quoteAt(j);
    if (named) j += named.length;
    else if (text[j] === "]") j++;
    else if (text[j] === "[") {
      const inside = j + 1;
      while (j < end && j - inside < MOST_BETWEEN && text[j] !== "]") j++;
      if (text[j] !== "]") return false;
      j++;
    }
    const given = j;
    j = blanks(j);
    // Given to a program: `--token …`.
    if (name.startsWith("--") && j > given && j < end && !/[=:\-\s]/.test(text[j]!)) {
      const quote = quoteAt(j);
      const from = j + (quote?.length ?? 0);
      let to = quote ? closing(quote, from) : from;
      if (!quote) while (to < end && !/[\s"'`]/.test(text[to]!)) to++;
      if (to === from) return false;
      replaced(from, to);
      return true;
    }
    const sign = text[j];
    const strong = /authorization|cookie/i.test(name);
    if (sign !== "=" && sign !== ":" && !(sign === "," && named && strong)) return false;
    j = blanks(j + 1);
    if (text[j] === "[") j = blanks(j + 1);
    const quote = quoteAt(j);
    if (sign === "," && !quote) return false;
    if (quote) {
      const from = j + quote.length;
      const to = closing(quote, from);
      if (to > from) replaced(from, to);
      else return false;
      return true;
    }
    if (inAddress && sign === "=") {
      let to = j;
      while (to < end && !/[&#\s"'<>]/.test(text[to]!)) to++;
      if (to === j) return false;
      replaced(j, to);
      return true;
    }
    if (strong) {
      let to = j;
      while (to < end && !/[\r\n"']/.test(text[to]!)) to++;
      if (to === j) return false;
      replaced(j, overLines(to, true));
      return true;
    }
    let to = j;
    while (to < end && !/[\s"'&,;<>)\]}]/.test(text[to]!)) to++;
    if (to === j) return false;
    const value = text.slice(j, to > j + MOST_BETWEEN * 2 ? j + MOST_BETWEEN * 2 : to);
    // A count is no secret; and after a colon a sentence may go on.
    if (/^[0-9]{1,8}$/.test(value) || (sign === ":" && !looksHeld(value) && !(cut && to === end))) return false;
    replaced(j, overLines(to));
    return true;
  };

  /** What follows `Bearer`, `Key` and the like, replaced; false when it is a sentence going on. */
  const afterScheme = (scheme: string, start: number, at: number): boolean => {
    const from = blanks(at);
    if (from === at) return false;
    const quote = quoteAt(from);
    if (quote) {
      if (!/^bearer$/i.test(scheme)) return false;
      const to = closing(quote, from + quote.length);
      if (to === from + quote.length) return false;
      replaced(from + quote.length, to);
      return true;
    }
    // Quoted whole, `"Key …"`: all of it, up to its quote, when it is one word.
    if (/["'`]/.test(text[start - 1] ?? "") && /^[A-Z]/.test(scheme)) {
      let to = from;
      while (to < end && !/[ \t"'`]/.test(text[to]!)) to++;
      if (to > from && (to === end || /["'`]/.test(text[to]!))) {
        replaced(from, to);
        return true;
      }
    }
    const to = run(from, CREDENTIAL);
    const word = text.slice(from, Math.min(to, from + MOST_BETWEEN * 2));
    const held = /^bearer$/i.test(scheme) ? word.length >= 8 : looksHeld(word);
    if (to === from || !(held || (cut && to === end))) return false;
    replaced(from, overLines(to));
    return true;
  };

  /** Who an address is opened as, `https://name:password@host`, replaced; `at` is after its `//`. */
  const asWhom = (at: number): boolean => {
    // An address of numbers, `[::1]`: its colons are its own.
    if (text[at] === "[") return false;
    if (at >= wordEnd) {
      wordEnd = at;
      lastAt = -1;
      while (wordEnd < end && !ENDS_WORD.test(text[wordEnd]!)) {
        if (text[wordEnd] === "@") lastAt = wordEnd;
        wordEnd++;
      }
    }
    let to = at;
    let within = -1;
    let colon = -1;
    while (to < wordEnd && !/[/?#]/.test(text[to]!)) {
      if (text[to] === "@") within = to;
      if (text[to] === ":" && colon < 0) colon = to;
      to++;
    }
    // A password may hold what ends a host's name: `name:pa/ss@host`, where what follows the colon is no port.
    const port = colon < 0 || /^:[0-9]{0,5}$/.test(text.slice(colon, Math.min(to, colon + 8)));
    const last = !port && lastAt > within && lastAt >= at ? lastAt : within;
    if (last >= 0) replaced(at, last);
    // Cut before its `@`, if it had one: what is left may be who it is opened as.
    else if (cut && at < end && (to === end || (!port && wordEnd === end))) replaced(at, end);
    else return false;
    return true;
  };

  while (i < end) {
    if (!WORD.test(text[i]!)) {
      // Up to the next word, as it is.
      let j = i + 1;
      while (j < end && !WORD.test(text[j]!)) j++;
      out.push(text.slice(i, j));
      i = j;
      continue;
    }
    const start = i;
    const at = run(i, WORD);
    const name = text.slice(Math.max(start, at - NAME_READ), at);
    const inAddress = start > 0 && /[?&#;]/.test(text[start - 1]!);
    if (text.startsWith("://", at) && /[a-z]/i.test(name)) {
      if (asWhom(at + 3)) continue;
    } else if (at - start <= 16 && /^(?:bearer|key|basic|token|apikey|api-key)$/i.test(name) && afterScheme(name, start, at)) {
      continue;
    } else if (/["'\\[\]:=, \t]/.test(text[at] ?? "") && isSecretName(name, inAddress) && valueAfter(name, at, inAddress)) {
      continue;
    }
    if (name.includes("%") && ENCODED_SIGN.test(text.slice(start, at))) {
      const { text: said, open } = redactEncoded(text.slice(start, at));
      out.push(said);
      i = at;
      // A value that is written with more than a word's characters goes on to where an address's ends.
      if (open) while (i < end && !/[&#\s"'<>]/.test(text[i]!)) i++;
      continue;
    }
    out.push(text.slice(start, at));
    i = at;
  }
  return out.join("");
}

/** A text as a line of the log has it: with what it names as a credential replaced, and cut when it is longer than what is read. */
export function redactText(text: string): string {
  return shortened(text, redactWhole);
}

const isBytes = (value: object): value is { type: "Buffer"; data: unknown[] } =>
  (value as { type?: unknown }).type === "Buffer" && Array.isArray((value as { data?: unknown }).data);

/** A value of a line, held to the rule: a secret's field says nothing, a text is read, bytes are only counted. */
function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  // Headers as Node gives them raw are a list: a name, then its value.
  if (Array.isArray(value)) {
    return value.map((item, at) => (at % 2 === 1 && typeof value[at - 1] === "string" && typeof item === "string" && isSecretName(value[at - 1] as string) ? REDACTED : redactValue(item)));
  }
  // What came over a connection, as it came, may be a whole request.
  if (isBytes(value)) return `[${value.data.length} bytes]`;
  return Object.fromEntries(Object.entries(value).map(([name, held]) => [
    // A name may be an address, or a whole line.
    redactText(name),
    // A count or a yes is no secret, and `tokens: 12` is worth reading.
    (typeof held === "string" || (typeof held === "object" && held !== null)) && isSecretName(name) ? REDACTED : redactValue(held),
  ]));
}

/** A line of the log, as it is about to be written, with nothing in it that is named as a credential. */
export function redactLine(line: string): string {
  let held: unknown;
  try {
    held = JSON.parse(line);
  } catch {
    return redactText(line);
  }
  return `${JSON.stringify(redactValue(held))}\n`;
}
