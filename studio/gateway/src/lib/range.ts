// One range of a file's bytes, as a media element asks for it: a file in place
// (routes/editor.ts) and a kept version of one (routes/workspace-files.ts)
// are both played from the middle by it.

/**
 * Parse a single-range `Range` header against a known size.
 *
 * Only the one-range form is honoured, which is what media elements send.
 * Returns "unsatisfiable" for a range that starts past the end so the caller
 * can answer 416 rather than streaming nothing and looking like a stall.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;

  let start: number;
  let end: number;

  if (rawStart === "") {
    /* `bytes=-500` means the last 500 bytes. */
    const wanted = Number(rawEnd);
    if (wanted === 0) return "unsatisfiable";
    start = Math.max(size - wanted, 0);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }

  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}
