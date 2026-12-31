// ---------------------------------------------------------------------------
// The thread that reads the records of characters, casts and places (record-reader.ts)
// ---------------------------------------------------------------------------
// It is given a text and gives back what @studio/cast's own reading says of
// it, without what no judgement asks: a manifest's `metadata`, and more than
// the first problems. How long the record is with its aliases written out is
// measured before it is held to its schema, which looks at what an alias
// stands for each time it is named. Whatever a text makes the parser throw is a
// problem of that text; what ends the thread itself is the reader's to say.
// ---------------------------------------------------------------------------

import { parentPort } from "node:worker_threads";
import { castFrom } from "./casting.js";
import { characterFrom, recordText, type Problem } from "./characters.js";
import { MergesTooMany, parseLinear } from "./linear-yaml.js";
import { placeFrom } from "./places.js";
import { PROBLEMS_SAID, WRITTEN_MOST, type RecordAsked, type RecordSaid, type RecordToWrite, type RecordWritten } from "./record-reader.js";
import { writtenLength } from "./written-length.js";

/** A record of `kind` of which nothing is used. */
const nothing = (kind: RecordAsked["kind"], problems: Problem[], written: number): RecordSaid =>
  (kind === "cast" ? { kind, cast: null, problems, written } : kind === "place" ? { kind, place: null, problems, written } : { kind, manifest: null, problems, written });

const cut = (text: string): string => (text.length > 500 ? `${text.slice(0, 500)}…` : text);
const some = (problems: readonly Problem[]): Problem[] => problems.slice(0, PROBLEMS_SAID).map((problem) => ({ ...problem, path: cut(problem.path), message: cut(problem.message) }));

function read({ kind, id, text, whole = false }: RecordAsked): RecordSaid {
  // Parsed here, and given to the tools' reading as it came out: what it is, or what the parser threw.
  let parsed: () => unknown;
  let written = 0;
  try {
    const doc = parseLinear(text);
    parsed = () => doc;
    written = writtenLength(doc, whole ? undefined : "metadata");
  } catch (error) {
    parsed = () => { throw error; };
    if (error instanceof MergesTooMany) written = Infinity;
  }
  if (written > WRITTEN_MOST) return nothing(kind, [], written);
  if (kind === "place") {
    const { place, problems } = placeFrom(id, () => text, parsed);
    return { kind, place, problems: some(problems), written };
  }
  if (kind === "cast") {
    const { cast, problems } = castFrom(() => text, parsed);
    if (!cast) return { kind, cast: null, problems: some(problems), written };
    const { metadata: _metadata, ...said } = cast;
    return { kind, cast: whole ? cast : said, problems: [], written };
  }
  const { manifest, problems } = characterFrom("", id, () => text, parsed);
  if (!manifest || problems.length > 0) return { kind, manifest: null, problems: some(problems), written };
  const { metadata: _metadata, ...said } = manifest;
  return { kind, manifest: whole ? manifest : said, problems: [], written };
}

parentPort?.on("message", (asked: RecordAsked | RecordToWrite) => {
  const began = performance.now();
  if (asked.kind === "write") {
    const said: RecordWritten = { text: recordText(asked.record) };
    parentPort!.postMessage({ said, took: performance.now() - began });
    return;
  }
  let said: RecordSaid;
  try {
    said = read(asked);
  } catch (error) {
    const problems = [{ code: "yaml", path: "$", message: cut(error instanceof Error ? error.message : String(error)) }];
    said = nothing(asked.kind, problems, 0);
  }
  parentPort!.postMessage({ said, took: performance.now() - began });
});
// What it needs is loaded: a record is waited for from now.
parentPort?.postMessage("ready");
