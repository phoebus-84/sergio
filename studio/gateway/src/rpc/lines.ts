// ---------------------------------------------------------------------------
// Lines from an agent's process, read on bytes with a bound
// ---------------------------------------------------------------------------
// Pi (its RPC) and Codex (`codex app-server`) both write one JSON object per
// line on stdout. Both clients read them here, the one way: split on `\n`
// only, on bytes (not Node's readline, which splits on U+2028 and U+2029
// inside a JSON string), with a bound on a line's size, past which the line
// is not held and is said by its size.
// ---------------------------------------------------------------------------

/**
 * The longest line read from an agent, in bytes. A tool's whole result, a
 * picture's base64 included, rides on one line (Pi's `tool_execution_end`,
 * Codex's `item/completed` of an MCP tool call), so a line of several
 * megabytes is ordinary; the bound stays, so that a runaway line cannot fill
 * the gateway's memory. A line over it is not read: the reader says it
 * ("dropped", with its size).
 */
export const MAX_LINE_BYTES = 16 * 1024 * 1024;

/** The bound, as a person reads it ("16 MiB"). */
export function boundWords(maxLineBytes: number = MAX_LINE_BYTES): string {
  return `${maxLineBytes / (1024 * 1024)} MiB`;
}

/**
 * Reads lines from a stream using only \n as delimiter, on bytes: U+2028 and
 * U+2029 inside JSON strings do not split a record, and a line over
 * `maxLineBytes` is skipped to its end, never held whole, and said by its
 * size. A trailing CR is stripped; blank lines are skipped.
 */
export function readLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
  maxLineBytes: number,
  onDropped: (bytes: number) => void,
): { close(): void } {
  let parts: Buffer[] = [];
  let size = 0;
  let over = false;

  const onData = (chunk: Buffer | string): void => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk;
    let start = 0;
    for (;;) {
      // A newline is one byte in UTF-8, never inside another character's.
      const nl = bytes.indexOf(0x0a, start);
      const piece = bytes.subarray(start, nl === -1 ? bytes.length : nl);
      size += piece.length;
      if (!over && size > maxLineBytes) {
        over = true;
        parts = [];
      }
      if (!over) parts.push(piece);
      if (nl === -1) return;
      start = nl + 1;

      if (over) {
        onDropped(size);
      } else {
        const line = Buffer.concat(parts, size).toString("utf-8").replace(/\r$/, "");
        if (line.trim()) onLine(line);
      }
      parts = [];
      size = 0;
      over = false;
    }
  };

  stream.on("data", onData);

  return {
    close() {
      stream.off("data", onData);
    },
  };
}

/**
 * What a turn's end says of lines over the bound that were not read during
 * it, or null when none was: `who` wrote them ("Pi", "Codex").
 */
export function unreadWords(who: string, dropped: number, maxLineBytes: number = MAX_LINE_BYTES): string | null {
  if (dropped === 0) return null;
  return `${who} wrote ${dropped} line${dropped === 1 ? "" : "s"} during the turn over the gateway's bound of ${boundWords(maxLineBytes)}, not read: ` +
    `what ${dropped === 1 ? "it" : "they"} said (a tool's end, perhaps) is not known.`;
}
