// ---------------------------------------------------------------------------
// How much is said of what is wrong with a document
// ---------------------------------------------------------------------------
// A file made by hand, or by a program, can be wrong in as many places as it
// has bytes. Each said, an answer is many times the file, and a tool's words
// fill what the agent can read. So the first few are said, each up to a
// length, and the rest is counted. Reads no file: the browser may use it.
// ---------------------------------------------------------------------------

/** The most said of one approach; of one record, in entries and in bytes as JSON; and of one entry's message and path, in bytes. */
export const PROBLEMS_SAID = Object.freeze({ each: 5, most: 16, bytes: 8192, message: 400, path: 120 });

/** `text` as it is up to `bytes` of UTF-8, else its start and an ellipsis within them. */
export function clipped(text, bytes) {
  // No character is less than a byte: a text of any length is cut before it is encoded.
  const start = new TextEncoder().encode(text.slice(0, bytes + 1));
  if (start.length <= bytes && text.length <= bytes) return text;
  return `${new TextDecoder().decode(start.subarray(0, bytes - 3), { stream: true })}…`;
}

/** Characters that a reader does not see, or that end a line or turn its direction: a key can hold any. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/** `text` on one line, with every such character written as its escape (`\u000a`), up to `bytes`. */
export const oneLine = (text, bytes) =>
  clipped(text.slice(0, bytes + 1).replace(UNSEEN, (each) => `\\u${each.charCodeAt(0).toString(16).padStart(4, "0")}`), bytes);

const short = (problem) => ({
  ...problem,
  message: oneLine(problem.message, PROBLEMS_SAID.message),
  ...(problem.path === undefined ? {} : { path: oneLine(problem.path, PROBLEMS_SAID.path) }),
});

/** What a check adds its problems to (schema-lite's `check`): it keeps the first few, short, and counts the others. */
export class FewProblems {
  problems = [];
  left = 0;
  push(problem) {
    if (this.problems.length < PROBLEMS_SAID.each) this.problems.push(short(problem));
    else this.left += 1;
  }
}

/** The problems of one record as an answer says them, in the order given: up to so many, and so many bytes; `left`, with those left out before, how many more there are. */
export function recordProblems(all, left = 0) {
  const problems = [];
  let bytes = 2;
  for (const each of all) {
    const problem = short(each);
    bytes += new TextEncoder().encode(JSON.stringify(problem)).length + 1;
    if (problems.length === PROBLEMS_SAID.most || bytes > PROBLEMS_SAID.bytes) break;
    problems.push(problem);
  }
  return { problems, left: left + all.length - problems.length };
}

/** Problems in one sentence, with how many more there are. */
export const inWords = (problems, left = 0) =>
  `${problems.map(({ path, message }) => `${path} ${message}`).join("; ")}${left > 0 ? `; and ${left} more` : ""}`;
