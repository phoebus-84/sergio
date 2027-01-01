// ---------------------------------------------------------------------------
// Which models are proven in a pipeline's stage, and who chose one (ADR-0102)
// ---------------------------------------------------------------------------
// The pairings are the library's own (`.pairings/`) and the ones Sergio ships
// (@studio/pipelines/model-pairings.json); what each is, and the rule of what
// may be used, are the contracts' (model-pairings.mjs). Here they are read
// beside the unit's pipeline: for a window that asks of a stage, for the rule
// once it is turned on, and for the check of the list that ships.
//
// It reads files and asks nobody.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { readHeldSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { PAIRINGS_DIR, heldBack, pairingId, readLibraryPairing, standingOf, type ModelChooser, type ModelStanding, type ProvenIn, type ShippedPairing } from "@studio/contracts/src/model-pairings.mjs";
import { validateModelProfile, type ModelProfile, type UnusableModel } from "@studio/contracts/src/model-profile.mjs";
import { askingStages, type AskingStage, type ModelUnit } from "@studio/runtime/models";
import { gatherModels } from "./model-list.js";
import { runContext } from "./run-context.js";

const BUILT_IN_PIPELINES = join(dirname(createRequire(import.meta.url).resolve("@studio/pipelines/package.json")), "pipelines");

/** The folder of the studio's own pipelines. */
export const builtInPipelines = (): string => process.env.AVG_BUILTIN_PIPELINES || BUILT_IN_PIPELINES;

/** The list Sergio ships, beside its pipelines: none where the pipelines are another's and have none. Throws when it is there and is no such list. */
export function shippedPairings(): ShippedPairing[] {
  let text: string;
  try {
    text = readFileSync(join(builtInPipelines(), "..", "model-pairings.json"), "utf-8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
  const list = JSON.parse(text) as { pairings: ShippedPairing[] };
  const wrong = validateModelProfile("ModelPairings", list);
  if (wrong.length > 0) throw new Error(`the pairings Sergio ships are not of their shape: ${wrong.map(({ path, message }) => `${path} ${message}`).join("; ")}`);
  return list.pairings;
}

/** Whether a model is proven in any of these stages. Of the library's pairings it opens those that would prove it, by their names, and no other. */
function standingAt(libraryRoot: string, asked: { role: string; model: string; revision?: string | undefined; stages: readonly ProvenIn[]; shipped: readonly ShippedPairing[] }, wrong?: (file: string, problem: string) => void): ModelStanding {
  const { role, model, revision, stages } = asked;
  const library = revision === undefined ? [] : stages.flatMap(({ pipeline, stage, stagePlan }) => {
    const read = readLibraryPairing(libraryRoot, { pipeline, stage, stagePlan, role, model, revision });
    if (read?.problem !== undefined) wrong?.(read.file, read.problem);
    return read?.pairing ? [read.pairing] : [];
  });
  return standingOf({ ...asked, library });
}

/** What of a stage was asked that is not there: `none`, no such pipeline or stage; `not-asked`, the stage does not ask that work. */
export class NoSuchStage extends Error {
  constructor(readonly code: "none" | "not-asked", message: string) {
    super(message);
    this.name = "NoSuchStage";
  }
}

export interface InStage { pipeline: string; stage: string; role: string; unit?: ModelUnit | undefined }

/** Whether a model is proven in a stage, for any of them; `unusable`, the files met on the way that should prove one and are no pairing. Throws NoSuchStage. */
export function standingsIn(libraryRoot: string, { pipeline, stage, role, unit }: InStage): { standing: (model: string, revision?: string) => ModelStanding; unusable: () => UnusableModel[] } {
  const read = askingStages(libraryRoot, { unit, pipeline, builtin: builtInPipelines() });
  if (!read) throw new NoSuchStage("none", `there is no pipeline "${pipeline}" that can be read${unit ? " there" : ""}`);
  if (!read.stages.includes(stage)) throw new NoSuchStage("none", `the pipeline ${pipeline} has no stage "${stage}": it has ${read.stages.join(", ")}`);
  const asked = read.asking.find((one) => one.stage === stage);
  if (!asked?.asks.includes(role)) throw new NoSuchStage("not-asked", `the stage ${stage} of ${pipeline} does not ask a model for ${role}: it asks ${asked?.asks.join(", ") ?? "none for any work"}`);
  const shipped = shippedPairings();
  const wrong = new Map<string, string>();
  return {
    standing: (model, revision) => standingAt(libraryRoot, { role, model, revision, stages: [asked], shipped }, (file, problem) => wrong.set(file, problem)),
    unusable: () => [...wrong].map(([file, problem]) => ({ id: PAIRINGS_DIR, origin: "library", file, problems: [`${problem}: it proves nothing`] })),
  };
}

const PIPELINE_FILE = "pipeline.yaml";

/** Who last wrote a unit's pipeline.yaml, when its journal says so of the file as it is now. */
function writerOf(libraryRoot: string, from: string): ModelChooser {
  // An older key is said after the file: "<file> (image.provider)".
  const file = from.split(" (")[0]!;
  if (posix.basename(file) !== PIPELINE_FILE) return "unknown";
  const dir = join(libraryRoot, ...posix.dirname(file).split("/"));
  try {
    const last = parseJournal(readHeldTextSync("journal", join(dir, JOURNAL_RELATIVE_PATH)), { type: "file-changed" })
      .filter(({ data }) => (data.to ?? data.path) === PIPELINE_FILE).at(-1);
    // A file changed since, by a hand no line tells of, is nobody's known.
    if (!last || last.data.revision !== revisionOf(readHeldSync("pipeline", join(dir, PIPELINE_FILE)))) return "unknown";
    return last.data.origin === "human" ? "person" : last.data.origin === "agent" ? "agent" : "unknown";
  } catch {
    return "unknown"; // a channel's or a series' folder, which has no journal; or one that cannot be read
  }
}

/** Who chose a model; undefined of a default, which is the studio's. A call is of whoever runs it. */
export function chosenBy(libraryRoot: string, { rule, from }: Pick<ModelBinding, "rule" | "from">): ModelChooser | undefined {
  if (rule === "default") return undefined;
  if (rule === "call" || rule === "tool") return runContext()?.origin === "human" ? "person" : "agent";
  return rule === "unit" && from !== undefined ? writerOf(libraryRoot, from) : "unknown";
}

/**
 * What the rule says of a model chosen for a unit: null when it may be used.
 * A call does not say for which stage it is, so it is held to those of the
 * unit's pipeline that ask the work. Work that none asks is of no stage: no
 * pairing could be made of it, and it is not held.
 */
export function heldToPairings(libraryRoot: string, unit: ModelUnit | undefined, binding: ModelBinding): ReturnType<typeof heldBack> {
  const { role, model, revision, rule } = binding;
  const stages: AskingStage[] = (unit ? askingStages(libraryRoot, { unit, builtin: builtInPipelines() })?.asking ?? [] : []).filter(({ asks }) => asks.includes(role));
  if (stages.length === 0) return null;
  const standing: ModelStanding = model === undefined ? { standing: "on-trial" }
    : standingAt(libraryRoot, { role, model, revision, stages, shipped: shippedPairings() });
  return heldBack({ role, model, rule, by: chosenBy(libraryRoot, binding) ?? "unknown", standing });
}

/** Why each of these cannot ship, a sentence each: held to the models and the pipelines Sergio has, and to no library's. */
export function badPairings(pairings: readonly ShippedPairing[]): string[] {
  // A folder that is not there: a library's own workflows and pipelines are not Sergio's to ship.
  const nowhere = join(builtInPipelines(), "no-library");
  const { models } = gatherModels(nowhere);
  const seen = new Set<string>();
  return pairings.flatMap((pairing) => {
    const shape = validateModelProfile("ShippedPairing", pairing);
    if (shape.length > 0) return [`a pairing is not whole: ${shape.map(({ path, message }) => `${path} ${message}`).join("; ")}`];
    const { pipeline, stage, stagePlan, role, model, revision } = pairing;
    const id = pairingId(pairing);
    const wrong: string[] = [];
    if (seen.has(id)) wrong.push("it is in the list already");
    seen.add(id);
    const profile: ModelProfile | undefined = models.find((one) => one.id === model);
    if (!profile) wrong.push("Sergio has no such model");
    else {
      if (profile.revision !== revision) wrong.push("the model is at another revision now");
      if (pairing.evidence.spend.basis === "own-machine" && !profile.where.places.some((place) => place === "this-machine" || place === "own-server")) wrong.push("the model does not run on the operator's machine, and its evidence says it did");
      if (!profile.roles!.includes(role)) wrong.push(`the model's types do not fit ${role}`);
    }
    const declared = askingStages(nowhere, { pipeline, builtin: builtInPipelines() })?.asking.find((one) => one.stage === stage);
    if (!declared) wrong.push("Sergio has no such stage that asks a model for work");
    else {
      if (declared.pipeline !== pipeline) wrong.push(`the stage is declared in ${declared.pipeline}, and a pairing is of the pipeline that declares it`);
      if (!declared.asks.includes(role)) wrong.push(`the stage does not ask ${role}`);
      if (declared.stagePlan !== stagePlan) wrong.push("the stage has changed since it was proven");
    }
    return wrong.map((why) => `the pairing ${id} cannot ship: ${why}`);
  });
}
