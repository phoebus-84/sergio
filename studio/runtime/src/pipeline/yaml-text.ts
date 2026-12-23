// ---------------------------------------------------------------------------
// What is wrong with a YAML text, and where, with nothing of the text (ADR-0096)
// ---------------------------------------------------------------------------
// The reader's own message quotes the lines round the place, and its reason
// the alias, the tag or the handle it stopped at. What is said here is one of
// these sentences, and a place.
// ---------------------------------------------------------------------------

const WHY: readonly (readonly [RegExp, string])[] = [
  [/alias/, "an alias to nothing"],
  [/tag/i, "a tag the studio does not read"],
  [/duplicated mapping key/, "the same key twice"],
  [/anchor/, "an anchor that is not well written"],
  [/tab characters/, "a tab where only spaces indent"],
  [/indentation|implicit key|expected ':' after|whitespace character is expected/, "bad indentation"],
  [/within a (?:flow|single|double)|missed comma|node content/, "a list, a map or a quoted text that does not end"],
  [/escape|hexadecimal|JSON character|non-printable/, "a character that cannot be there"],
  [/directive/i, "a directive the studio does not read"],
  [/more|document separator|end of the stream/, "text after the end of the document"],
  [/nesting|exceeded|too many/i, "it is nested or repeated beyond what the studio reads"],
];

/** Why a YAML text does not parse, and where. */
export function whyNotYaml(error: unknown): string {
  const { reason, mark } = (error ?? {}) as { reason?: string; mark?: { line?: number; column?: number } };
  const why = WHY.find(([shape]) => shape.test(reason ?? ""))?.[1] ?? "it is not YAML";
  return typeof mark?.line === "number" ? `${why} (line ${mark.line + 1}, column ${(mark.column ?? 0) + 1})` : why;
}

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The line a key is on, by the keys that lead to it; that of the last one found, when the text writes it another way. */
export function lineOf(raw: string, keys: readonly string[]): number | undefined {
  const lines = raw.split("\n");
  let found: number | undefined;
  let from = 0;
  for (const key of keys) {
    const written = new RegExp(`(?:^|[\\s{,?-])(["']?)${literally(key)}\\1\\s*:(?:\\s|$)`);
    const at = lines.findIndex((line, index) => index >= from && !line.trimStart().startsWith("#") && written.test(line));
    if (at < 0) break;
    found = at + 1;
    from = at;
  }
  return found;
}

/** A place in a file, as a sentence has it; nothing when it is not known. */
export const onLine = (line: number | undefined): string => (line === undefined ? "" : ` (line ${line})`);
