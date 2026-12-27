// For the tests of a step a process is stopped in (generation-results.test.mjs,
// and the gateway's generations-choose.test.ts): undoes a step, or chooses a
// result, in a process of its own that kills itself just before the nth of the
// renames that put the step's files in place. Its arguments: the library, the
// unit as JSON, what is asked as JSON, and n, from 1; and `locked` for its
// locks to stay, as a killed process leaves them. `{ dir, put }` asks for files
// to be put in a folder together, as a tool's first result is.

import fsp from "node:fs/promises";
import { rmSync, readdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const [root, unit, asked, n, locked] = process.argv.slice(2);
const call = fsp.rename;
let count = 0;
fsp.rename = async (from, to) => {
  // One made ready beside its place, given it; not a kept content, a record of the step, or a lock.
  if (/\.sergio-write$/.test(from) && !/[\\/](?:journal|\.revisions|\.locks)[\\/]/.test(to) && ++count === Number(n)) {
    // Its locks would lapse with their lease: as if that time had passed.
    if (!locked) for (const name of readdirSync(path.join(root, ".locks"))) if (name.endsWith(".lock")) rmSync(path.join(root, ".locks", name));
    process.kill(process.pid, "SIGKILL");
    await new Promise(() => {});
  }
  return call(from, to);
};
syncBuiltinESMExports();
const { chooseResult, undoStep } = await import("../../src/generation-results.mjs");
const history = { root, unit: JSON.parse(unit), origin: "human" };
const what = JSON.parse(asked);
const { changeOutputs } = await import("../../src/unit-outputs.mjs");
const done = await (what.put ? changeOutputs(what.dir, what.put.map((one) => ({ path: one.path, put: { content: Buffer.from(one.put.content) } })), { origin: "agent", correlationId: "run_killed" }, "result") : what.step ? undoStep(history, what.step) : chooseResult(history, { ...what, makes: () => false }));
process.stdout.write(JSON.stringify(done));
