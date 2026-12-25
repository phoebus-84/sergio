// For the tests of what writes in a library: every place a writer writes at,
// found by letting it write, is then kept by a person, and by the engine, and
// it is let write again. Each time in a library made anew.

import fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { askedThrough, atTheDoors } from "../../src/doors.mjs";

/** The engine's own folders, which no writer is asked to leave. */
const ENGINES = /(^|\/)(\.locks|\.revisions|\.making|\.cache|\.render|journal)(\/|$)/;

/** Every file and link below `root`, with what it says. */
function said(root, dir = root, all = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, entry.name);
    const named = relative(root, at).split(sep).join("/");
    if (ENGINES.test(named)) continue;
    if (entry.isDirectory()) said(root, at, all);
    else all[named] = entry.isSymbolicLink() ? `-> ${fs.readlinkSync(at)}` : fs.readFileSync(at, "latin1");
  }
  return all;
}

const as = (by, root, work) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));

/**
 * `make()` answers the root of a new library, whose `project` is a channel, or
 * a film; `only`, of the places it writes at, those asked for here; `run(root)` lets the writer write there. Answers each place it writes
 * at (`file`, `kept` by whom, and `by` whom it was then asked), how it was
 * refused (`code`; null when it was not), whether what is there is `whole`, and
 * what else was changed all the same (`beside`).
 */
export async function everyPlace({ make, project, run, film = false, only = /./ }) {
  const first = await make();
  const before = said(first);
  await as("human", first, () => run(first));
  const after = said(first);
  const places = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file] && only.test(file)).sort();
  const answers = [];
  for (const file of places) {
    for (const [kept, by, link] of [
      ["a person", "agent", film ? `${project}/settings.yaml` : `${project}/series/kept/settings.yaml`],
      ["the engine", "human", film ? `${project}/scenes/kept/shots/kept/journal/events.jsonl` : `${project}/series/kept/episodes/kept/journal/events.jsonl`],
    ]) {
      const root = await make();
      const at = join(root, link);
      fs.mkdirSync(dirname(at), { recursive: true });
      fs.rmSync(at, { force: true });
      fs.symlinkSync(join(root, file), at);
      const before = said(root);
      const refused = await as(by, root, () => run(root)).then((answer) => (answer?.isError ? answer : null), (error) => error);
      const after = said(root);
      const beside = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((each) => each !== file && before[each] !== after[each]).sort();
      answers.push({ file, kept, by, beside, code: refused?.code ?? (refused ? String(refused.message ?? refused.content?.[0]?.text) : null), whole: after[file] === before[file] });
    }
  }
  return answers;
}
