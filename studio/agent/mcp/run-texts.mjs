// ---------------------------------------------------------------------------
// The parameters of a run that are too long for its line, kept as files (ADR-0105)
// ---------------------------------------------------------------------------
// A line of the journal keeps so much of what was sent (contracts
// `boundedParams`). What is longer is a text somebody wrote, and is kept as the
// prompt is: a file of the unit, whose versions are the history's, written
// when the run starts, as its own change, whatever becomes of it. The line
// says which. An asset's prompt has its own file already, which the run
// writes itself (generations.ts); another parameter's is beside it, by its
// name; and a run that makes no asset by name has its own under prompts/runs/.
//
// Plain JavaScript: the gateway keeps a person's by it, and the agent's
// wrapper its own.
// ---------------------------------------------------------------------------

import { boundedParams, promptPathOf } from "@studio/contracts/src/generation-assets.mjs";
import { placeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { assetsAsked } from "./made-assets.mjs";

const EXTENSION = ".txt";
/** How long a file another change holds is waited for: a run is not kept from its work for it. */
const WAIT_MS = 5_000;

/** Which file each text left out of a run's parameters is kept in, by its place; `prompt` for one the run writes itself. */
export function filesOfTexts(tool, params, run, places) {
  const asked = assetsAsked(tool, params);
  const taken = new Set();
  return new Map(places.map((at) => {
    const own = asked.find((one) => one.textAt === at && one.asset !== null);
    if (own) return [at, { path: promptPathOf(own.asset), prompt: true }];
    // The item of a list it is in, else what the call says for all: the first asset's.
    const of = asked.find((one) => one.at !== "$" && at.startsWith(`${one.at}.`)) ?? asked[0];
    const inside = of && at.startsWith(`${of.at}.`) ? at.slice(of.at.length + 1) : at.slice(2);
    const name = inside.replace(/\[(\d+)\]/g, ".$1").replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 100);
    const base = of && of.asset !== null ? promptPathOf(of.asset).slice(0, -EXTENSION.length) : `prompts/runs/${run}`;
    let path = at === "$" ? `${base}.params.json` : `${base}.${name}${EXTENSION}`;
    for (let n = 2; taken.has(path.toLowerCase()); n += 1) path = `${base}.${name}.${n}${EXTENSION}`;
    taken.add(path.toLowerCase());
    return [at, { path, prompt: false }];
  }));
}

/**
 * A run's parameters as its lines say them, what is too long for one kept
 * first in the unit at `dir`: each in `left`, with the file that has it.
 * Never throws: one that cannot be kept is said with no file, and `warn` is
 * told.
 */
export async function keepTexts(dir, { tool, params, run }, by) {
  const { params: kept, left, texts } = boundedParams(params);
  if (left.length === 0) return { params: kept };
  const files = filesOfTexts(tool, params, run, left.map(({ at }) => at));
  const lost = new Set();
  for (const { at } of left) {
    const { path, prompt } = files.get(at);
    if (prompt) continue;
    try {
      await placeOutputs(dir, [{ path, content: texts.get(at) }], { ...by, waitMs: WAIT_MS });
    } catch (error) {
      lost.add(at);
      by.warn?.(`${at} of ${tool} is too long for the journal, and is not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { params: kept, left: left.map((one) => (lost.has(one.at) ? one : { ...one, path: files.get(one.at).path })) };
}
