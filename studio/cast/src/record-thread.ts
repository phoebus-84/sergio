// ---------------------------------------------------------------------------
// The thread that reads the records of characters and casts (record-reader.ts)
// ---------------------------------------------------------------------------
// It is given a text and gives back what @studio/cast's own reading says of
// it, without what no judgement asks: a manifest's `metadata`, and more than
// the first problems. Whatever a text makes the parser throw is a problem of
// that text; what ends the thread itself is the reader's to say.
// ---------------------------------------------------------------------------

import { parentPort } from "node:worker_threads";
import { castFrom } from "./casting.js";
import { characterFrom, type Problem } from "./characters.js";
import { parseLinear } from "./linear-yaml.js";
import { PROBLEMS_SAID, type RecordAsked, type RecordSaid } from "./record-reader.js";

const cut = (text: string): string => (text.length > 500 ? `${text.slice(0, 500)}…` : text);
const some = (problems: readonly Problem[]): Problem[] => problems.slice(0, PROBLEMS_SAID).map((problem) => ({ ...problem, path: cut(problem.path), message: cut(problem.message) }));

function read({ kind, id, text }: RecordAsked): RecordSaid {
  if (kind === "cast") {
    const { cast, problems } = castFrom(() => text, parseLinear);
    if (!cast) return { kind, cast: null, problems: some(problems) };
    const { metadata: _metadata, ...said } = cast;
    return { kind, cast: said, problems: [] };
  }
  const { manifest, problems } = characterFrom("", id, () => text, parseLinear);
  if (!manifest || problems.length > 0) return { kind, manifest: null, problems: some(problems), written: 0 };
  const { metadata: _metadata, ...said } = manifest;
  // What YAML says once and points at many times is written out each time.
  return { kind, manifest: said, problems: [], written: text.includes("&") ? JSON.stringify(said).length : text.length };
}

parentPort?.on("message", (asked: RecordAsked) => {
  let answer: RecordSaid;
  try {
    answer = read(asked);
  } catch (error) {
    const problems = [{ code: "yaml", path: "$", message: cut(error instanceof Error ? error.message : String(error)) }];
    answer = asked.kind === "cast" ? { kind: "cast", cast: null, problems } : { kind: "character", manifest: null, problems, written: 0 };
  }
  parentPort!.postMessage(answer);
});
