// ---------------------------------------------------------------------------
// YAML read as `parse` reads it, in time that grows with the text
// ---------------------------------------------------------------------------
// The parser holds each key of a mapping against every key before it, so what
// a long mapping costs grows with the square of its keys. Here the parser is
// asked not to, and the keys of each mapping are held against a set, by the
// parser's own rule: two scalars of the same value. What is accepted, what is
// read and what is refused, with its words, are those of `parse`; a table of
// texts holds the two side by side (tests/linear-yaml.test.ts).
// ---------------------------------------------------------------------------

import { LineCounter, YAMLParseError, isCollection, isMap, isPair, isScalar, parse, parseDocument, type Document } from "yaml";

/** Comparisons under which the parser's own reading is asked for the words of its refusal. */
const CHEAP = 5_000_000;

/** What `parse(text)` of the YAML parser gives, or throws. */
export function parseLinear(text: string): unknown {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { uniqueKeys: false, lineCounter });
  const { first, comparisons } = repeatedKey(doc);
  if (first !== null) {
    if (comparisons <= CHEAP) return parse(text, { logLevel: "error" });
    const other = doc.errors[0];
    throw other && other.pos[0] < first ? other : repeatedAt(text, first, lineCounter);
  }
  if (doc.errors.length > 0) throw doc.errors[0]!;
  return doc.toJS();
}

/** Where the first key said twice in its mapping is, and how many comparisons the parser would make over all of them. */
function repeatedKey(doc: Document): { first: number | null; comparisons: number } {
  let first: number | null = null;
  let comparisons = 0;
  // With a list of its own and not by calling itself: a text can nest deeper than calls can.
  const left: unknown[] = [doc.contents];
  while (left.length > 0) {
    const node = left.pop();
    if (isPair(node)) left.push(node.key, node.value);
    if (!isCollection(node)) continue;
    if (isMap(node)) {
      const seen = new Set<unknown>();
      comparisons += (node.items.length * node.items.length) / 2;
      for (const { key } of node.items) {
        // No number that is none is the same as another.
        if (!isScalar(key) || Number.isNaN(key.value)) continue;
        if (!seen.has(key.value)) seen.add(key.value);
        else if (key.range && (first === null || key.range[0] < first)) first = key.range[0];
      }
    }
    for (const item of node.items) left.push(item);
  }
  return { first, comparisons };
}

/** The parser's refusal of a key said twice, with the line it is on, as the parser shows it. */
function repeatedAt(text: string, at: number, lines: LineCounter): YAMLParseError {
  const error = new YAMLParseError([at, at + 1], "DUPLICATE_KEY", "Map keys must be unique");
  const { line, col } = lines.linePos(at);
  let from = col - 1;
  let shown = text.substring(lines.lineStarts[line - 1]!, lines.lineStarts[line]).replace(/[\n\r]+$/, "");
  if (from >= 60 && shown.length > 80) {
    const cut = Math.min(from - 39, shown.length - 79);
    shown = `…${shown.substring(cut)}`;
    from -= cut - 1;
  }
  if (shown.length > 80) shown = `${shown.substring(0, 79)}…`;
  if (line > 1 && /^ *$/.test(shown.substring(0, from))) {
    let before = text.substring(lines.lineStarts[line - 2]!, lines.lineStarts[line - 1]);
    if (before.length > 80) before = `${before.substring(0, 79)}…\n`;
    shown = before + shown;
  }
  error.message += ` at line ${line}, column ${col}${/[^ ]/.test(shown) ? `:\n\n${shown}\n${" ".repeat(from)}^\n` : ""}`;
  return error;
}
