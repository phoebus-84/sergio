// ---------------------------------------------------------------------------
// YAML read as `parse` reads it, in time that grows with the text
// ---------------------------------------------------------------------------
// The parser holds each key of a mapping against every key before it, so what
// a long mapping costs grows with the square of its keys. Here the parser is
// asked not to, and the keys of each mapping are held against a set, by the
// parser's own rule: two scalars of the same value. What is accepted, what is
// read and what is refused, with its words, are those of `parse`; a table of
// texts holds the two side by side (tests/linear-yaml.test.ts).
//
// One thing is not: a text can merge a mapping into many others, by the bare key
// `<<` of YAML 1.1 or by the tag of a merge in any YAML, and the parser copies
// it, and all that is in it, into each as it builds what it read. What it would
// build is counted first, and over BUILT_MOST it is not built (MergesTooMany).
// ---------------------------------------------------------------------------

import { LineCounter, YAMLParseError, isAlias, isCollection, isMap, isPair, isScalar, isSeq, parse, parseDocument, type Document } from "yaml";

/** Comparisons under which the parser's own reading is asked for the words of its refusal. */
const CHEAP = 500_000;

/** The most nodes that are built of a text with its merges: twice as many as the longest text without one can hold. */
export const BUILT_MOST = 500_000;

/** A text whose merges copy more than is built. */
export class MergesTooMany extends Error {
  constructor() {
    super("its merges copy more than a record may hold");
    this.name = "MergesTooMany";
  }
}

/** What `parse(text)` of the YAML parser gives, or throws; or MergesTooMany. */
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
  if (merges(doc) && nodesBuilt(doc) > BUILT_MOST) throw new MergesTooMany();
  return doc.toJS();
}

const MERGE = "tag:yaml.org,2002:merge";
/** Whether something of the document can merge: it is of YAML 1.1, where the bare key does, or it names the tag, by whatever handle, which adds it to those of its schema. */
const merges = (doc: Document): boolean => doc.schema?.tags.some((tag) => tag.tag === MERGE) === true;

/** How many nodes the parser builds of a document: each once, however often an alias names it, but what a merge copies each time. */
export function nodesBuilt(doc: Document): number {
  // The parser's own rule: a key that its tag made a merge, whatever its word; and the bare word where the tag is a default one.
  const byWord = doc.schema?.tags.some((tag) => tag.tag === MERGE && tag.default) === true;
  const isMerge = (key: unknown): boolean => isScalar(key) && ("addToJSMap" in key || (byWord && (key.type === undefined || key.type === "PLAIN") && key.value === "<<"));

  const named = new Map<string, unknown>();
  /** What each alias stands for: what had its name where it was met. */
  const means = new Map<unknown, unknown>();
  const known = new Map<unknown, number>();
  const knownInList = new Map<unknown, number>();
  const meant = (node: unknown): unknown => {
    if (!isAlias(node)) return node;
    if (!means.has(node)) means.set(node, named.get(node.source));
    return means.get(node);
  };
  const copied = (value: unknown): number => {
    of(value);
    const source = meant(value);
    if (!isSeq(source)) return of(source);
    let sum = knownInList.get(source);
    if (sum === undefined) knownInList.set(source, sum = source.items.reduce((all: number, item) => all + of(meant(item)), 0));
    return sum;
  };
  const of = (node: unknown): number => {
    if (isAlias(node)) {
      meant(node);
      return 1;
    }
    if (!isCollection(node)) {
      if (isScalar(node) && node.anchor) named.set(node.anchor, node);
      return 1;
    }
    const before = known.get(node);
    if (before !== undefined) return before;
    // What is inside itself has no end.
    known.set(node, Infinity);
    if (node.anchor) named.set(node.anchor, node);
    let sum = 1;
    for (const item of node.items) sum += !isPair(item) ? of(item) : isMerge(item.key) ? copied(item.value) : of(item.key) + of(item.value);
    known.set(node, sum);
    return sum;
  };
  return of(doc.contents);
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
