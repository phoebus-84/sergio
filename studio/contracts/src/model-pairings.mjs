// ---------------------------------------------------------------------------
// Proven pairings: a model tried in a pipeline's stage (ADR-0102)
// ---------------------------------------------------------------------------
// That a model's types fit a kind of work says nothing of how it does it. A
// pairing says that this model, at this revision, did this work in this stage
// of this pipeline, in a real production, and that a person approved the
// result. It is made only by the runtime's review, from the production's own
// records (runtime execution/pairings.ts), and never by a call for its sake.
//
// Two places hold them: the list Sergio ships (pipelines/model-pairings.json)
// and the library's own, `.pairings/`, a file each. Here is what both share:
// a pairing's id, how the library's are read and written, whether a model is
// proven in a stage (`standingOf`), and what may be used (`heldBack`).
//
// A pairing is of the stage as it was: `stagePlan` is the hash an approval is
// signed with. A pipeline that inherits the stage unchanged has the same one
// and shares it; one that overrides it, or a stage edited since, has not.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { engineFolderSync, makeEngineFolderSync } from "./engine-folder-now.mjs";
import { PAIRINGS_DIR } from "./engine-records.mjs";
import { validateModelProfile } from "./model-profile.mjs";
import { canonicalJson } from "./receipt.mjs";
import { readRegularFileSync } from "./regular-file.mjs";

export { PAIRINGS_DIR };

/** What two pairings must agree on to be the same proof. */
const KEY = ["pipeline", "stage", "stagePlan", "role", "model", "revision"];

/** A pairing's id, by what it proves and not by which run proved it: the name of its file. */
export const pairingId = (pairing) =>
  createHash("sha256").update(canonicalJson(KEY.map((key) => pairing[key]))).digest("hex").slice(0, 16);

/** The most a pairing's file is read for. */
const MOST_BYTES = 1024 * 1024;

/** One file of the library's, or why it is none: in words that quote nothing of it. */
function readOne(file, id) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { problem: "it is gone" };
  if (!stat.isFile()) return { problem: "it is a link, or no file" };
  if (stat.size > MOST_BYTES) return { problem: "it is larger than any pairing" };
  let pairing;
  try {
    pairing = JSON.parse(readRegularFileSync(file, { maxBytes: MOST_BYTES }).toString("utf-8"));
  } catch {
    return { problem: "it cannot be read, or is not JSON" };
  }
  const wrong = validateModelProfile("ModelPairing", pairing);
  if (wrong.length > 0) return { problem: `it is no pairing: ${wrong.map(({ path: at, message }) => `${at} ${message}`).join("; ")}` };
  return pairingId(pairing) === id ? { pairing } : { problem: "its name is not the one of what it proves" };
}

/**
 * The library's own pairing of one model in one stage, `null` when it has
 * none, or the `problem` of the file that should be it. It opens that file
 * alone, by its name, so it costs the same however many a library holds.
 */
export function readLibraryPairing(libraryRoot, proves) {
  const id = pairingId(proves);
  const file = `${PAIRINGS_DIR}/${id}.json`;
  let folder;
  try {
    folder = engineFolderSync(libraryRoot, PAIRINGS_DIR);
  } catch (error) {
    return { file: PAIRINGS_DIR, problem: error.code === "ENGINE_FOLDER" ? "it is a link, or no folder, and is not followed" : "it cannot be read" };
  }
  if (folder === null || !lstatSync(path.join(folder, `${id}.json`), { throwIfNoEntry: false })) return null;
  const { pairing, problem } = readOne(path.join(folder, `${id}.json`), id);
  return pairing ? { pairing } : { file, problem };
}

/** Every pairing of the library's own, by id, for who lists them; `problems`, the files that are none and why. A `.pairings` that is a link is not followed. */
export function readLibraryPairings(libraryRoot) {
  const problems = [];
  const pairings = [];
  let folder;
  let names;
  try {
    folder = engineFolderSync(libraryRoot, PAIRINGS_DIR);
    if (folder === null) return { pairings, problems };
    names = readdirSync(folder).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort();
  } catch (error) {
    return { pairings, problems: [{ file: PAIRINGS_DIR, problem: error.code === "ENGINE_FOLDER" ? "it is a link, or no folder, and is not followed" : "it cannot be read" }] };
  }
  for (const name of names) {
    const { pairing, problem } = readOne(path.join(folder, name), name.slice(0, -".json".length));
    if (pairing) pairings.push(pairing);
    else problems.push({ file: `${PAIRINGS_DIR}/${name}`, problem });
  }
  return { pairings, problems };
}

/** A library's pairing as it may be shipped: the provider's id of the request, a text that may be anybody's word, by its digest. */
export function asShipped({ evidence: { requestId, ...evidence }, ...pairing }) {
  return { ...pairing, evidence: { ...evidence, ...(requestId === undefined ? {} : { requestDigest: createHash("sha256").update(requestId).digest("hex") }) } };
}

let written = 0;

/**
 * Keep a pairing in the library: `made`, or not when what it proves is proven
 * there already, whose first evidence stays. Throws when it is not of the
 * shape, when `.pairings` is a link, and when the disk refuses.
 */
export function keepPairing(libraryRoot, pairing) {
  const wrong = validateModelProfile("ModelPairing", pairing);
  if (wrong.length > 0) throw new Error(`not a pairing: ${wrong.map(({ path: at, message }) => `${at} ${message}`).join("; ")}`);
  const id = pairingId(pairing);
  const folder = makeEngineFolderSync(libraryRoot, PAIRINGS_DIR);
  const file = path.join(folder, `${id}.json`);
  const kept = readOne(file, id).pairing;
  if (kept) return { id, made: false, approvedAt: kept.evidence.approvedAt };
  // Whole under a name nobody reads, then given its own: a rename takes the place of a link, and never writes through it.
  const temporary = path.join(folder, `.${id}.${process.pid}.${written++}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(pairing, null, 2)}\n`, { flag: "wx" });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return { id, made: true, approvedAt: pairing.evidence.approvedAt };
}

/** Take back a pairing just kept, whose making could not be said in the journal. */
export function dropPairing(libraryRoot, id) {
  const folder = engineFolderSync(libraryRoot, PAIRINGS_DIR);
  if (folder !== null) rmSync(path.join(folder, `${id}.json`), { force: true });
}

/**
 * Whether a model, at its revision, is proven for a kind of work in a stage:
 * `stages` are the ones it may be proven in, `{ pipeline, stage, stagePlan }`
 * each, `pipeline` the one that declares it. The library's own evidence is
 * named before the one Sergio ships: it is the person's.
 */
export function standingOf({ role, model, revision, stages, shipped, library }) {
  const proves = (pairing) => revision !== undefined && pairing.role === role && pairing.model === model && pairing.revision === revision &&
    stages.some((one) => one.pipeline === pairing.pipeline && one.stage === pairing.stage && one.stagePlan === pairing.stagePlan);
  for (const [from, pairings] of [["library", library], ["shipped", shipped]]) {
    const found = pairings.find(proves);
    if (found) return { standing: "proven", from, on: found.evidence.approvedAt };
  }
  return { standing: "on-trial" };
}

/**
 * Whether what `heldBack` says is refused. Not yet: with no pairing made, it
 * would stop every kind of work with no default. When it is turned on is the
 * owner's decision (ADR-0102, Left open); this is the line that does it.
 *
 * To be decided before it is, as each is refused to an agent the day it is:
 * - every model of the kinds of work that have no default and that a stage
 *   asks: still-from-references, clip-from-prompt, clip-from-first-frame,
 *   clip-between-frames, music-from-words;
 * - the role's default when the call names it, which is then a call's choice;
 * - the model a channel's or a series' file says, or a pipeline: nobody knows
 *   whose choice it is;
 * - what a call names and no pairing can ever prove: a model no profile
 *   declares, the voice worker, a run on a rented machine;
 * - what such a call would cost: pva_estimate_cost chooses as the tool does.
 */
export const PAIRINGS_DECIDE = false;

/**
 * What may be used, in one place: null when the model may be, or the refusal.
 * One proven in the stage, by anyone; one on trial, only when a person named
 * it. `by` is who chose it: person, agent or unknown.
 */
export function heldBack({ role, model, rule, by, standing }) {
  if (standing.standing === "proven") return null;
  if (rule === "default") return null; // A default is used from the start, though on trial: whether it too must be proven first is the owner's to decide.
  if (by === "person") return null;
  return {
    code: "on-trial", rule, ...(model ? { model } : {}),
    reason: `${model ?? "the model chosen"} is on trial for ${role} here: no production of this pipeline's stage has proven it, and ${by === "agent" ? "the agent named it, not a person" : "nothing recorded says that a person chose it"}. ` +
      "It becomes proven when a person runs it from the application in that stage and approves the stage's result; until then, leave the model out to use the one chosen, or ask the person",
  };
}
