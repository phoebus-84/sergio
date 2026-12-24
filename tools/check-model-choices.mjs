#!/usr/bin/env node
// Holds what is chosen by default to the models there are (ADR-0096): each
// model in studio/pipelines/model-defaults.json, and in a built-in pipeline's
// `models`, is in the list and does the kind of work it is said for. The
// files' own shape is validate-pipeline.js's to hold. Each pairing Sergio ships
// (model-pairings.json, ADR-0102) is whole, of a model there is that fits the
// work, in a stage that asks it and is as it was when it was proven.
//
//   node --import tsx tools/check-model-choices.mjs

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { load } from "js-yaml";
import { chooseModel } from "@studio/contracts/src/model-choice.mjs";
import { gatherModels } from "../studio/agent/src/model-list.ts";
import { badPairings, shippedPairings } from "../studio/agent/src/model-pairings.ts";

const PIPELINES = resolve(import.meta.dirname, "..", "studio", "pipelines");

/** What is said, wherever it is, and does not hold. */
export function badChoices(folder = PIPELINES) {
  const { models } = gatherModels(join(folder, "no-library"));
  const said = [["model-defaults.json", "default", JSON.parse(readFileSync(join(folder, "model-defaults.json"), "utf-8"))]];
  for (const file of readdirSync(join(folder, "pipelines")).filter((name) => /\.ya?ml$/.test(name)).sort()) {
    said.push([file, "pipeline", load(readFileSync(join(folder, "pipelines", file), "utf-8"))?.pipeline?.models ?? {}]);
  }
  return said.flatMap(([from, rule, choices]) => Object.entries(choices).filter(([, model]) => model !== null)
    .flatMap(([role, model]) => { const { refused } = chooseModel({ role, choices: [{ rule, from, model }], models }); return refused ? [refused.reason] : []; }));
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const shipped = shippedPairings();
  const bad = [...badChoices(), ...badPairings(shipped)];
  for (const reason of bad) console.error(`ERROR ${reason}`);
  if (bad.length > 0) process.exit(1);
  console.log("\u2713 Every default model is there and does its kind of work.");
  console.log(`\u2713 ${shipped.length} pairing${shipped.length === 1 ? "" : "s"} shipped, each of a model and a stage there are.`);
}
