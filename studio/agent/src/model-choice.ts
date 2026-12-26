// ---------------------------------------------------------------------------
// Which model a tool uses (ADR-0096)
// ---------------------------------------------------------------------------
// A tool that asks a model asks here, by the kind of work (its role), and is
// answered with the model and the record of why it: the call's, the tool's
// own, the unit's, its pipeline's or the default (chooseModel, in the
// contracts). A tool holds no model's id: what it can send a request to it
// says with `runs`, and what is chosen by default is data, in
// @studio/pipelines/model-defaults.json.
//
// It reads files and asks nobody. A key that is not set is said by the tool
// where it needs it (`notHere`), and by the window's read before.
// ---------------------------------------------------------------------------

import { chooseModel, wouldDo, type ModelBinding, type ModelRefusal, type SaidModel } from "@studio/contracts/src/model-choice.mjs";
import { SELF, UnitNameError, episodePath, projectKind } from "@studio/contracts/src/layout.mjs";
import { guardUnitNames } from "@studio/contracts/src/unit-address.mjs";
import type { ModelProfile, ModelProvider } from "@studio/contracts/src/model-profile.mjs";
import { PAIRINGS_DECIDE } from "@studio/contracts/src/model-pairings.mjs";
import { modelsPassedOver, modelsSaidFor, type ModelUnit } from "@studio/runtime/models";
import DEFAULTS from "@studio/pipelines/model-defaults.json" with { type: "json" };
import { gatherModels } from "./model-list.js";
import { builtInPipelines, heldToPairings } from "./model-pairings.js";
import { modelAsked } from "./models-asked.js";
import { olderPictureChoice } from "./image-provider.js";
import type { Runs } from "./model-runs.js";

export type { ModelBinding, ModelUnit };

/** The studio's own model for each kind of work; null where nothing is chosen until somebody does. */
export const MODEL_DEFAULTS: Readonly<Record<string, string | null>> = DEFAULTS;

/** What a call says of its model: one, named by a parameter (`from`). */
export type CallModel = Omit<Extract<SaidModel, { model: string }>, "rule">;

export interface ModelAsk {
  role: string;
  /** Whom the work is for; absent, nothing of a library is read. */
  unit?: ModelUnit | undefined;
  call?: CallModel | undefined;
  /** Of a tool that is one model's: that model. */
  own?: { tool: string; model: string };
  runs?: Runs;
  /** Not to be told to the call in progress: who asks tells it once it knows which one it uses. */
  quiet?: boolean;
}

export interface Chosen {
  binding: ModelBinding;
  /** Null for one no profile declares, and for a worker's. */
  profile: ModelProfile | null;
}

/** Nothing was chosen, or what was cannot be used: the sentence says why, and what would do. */
export class ModelRefused extends Error {
  constructor(readonly refusal: ModelRefusal) {
    super(refusal.reason);
    this.name = "ModelRefused";
  }
}

/** What is said of the model for a kind of work, but by a call: the unit's, its pipeline's, the default. `note`: what was passed over before it. */
export function saidFor(role: string, unit?: { libraryRoot: string } & ModelUnit, pipeline?: string): { choices: SaidModel[]; note?: string } {
  const { said, ...not }: ReturnType<typeof modelsSaidFor> = unit ? modelsSaidFor(unit.libraryRoot, unit, role, {
    builtin: builtInPipelines(), older: (doc, file, lineOf) => olderPictureChoice(role, doc, file, lineOf), ...(pipeline ? { pipeline } : {}),
  }) : { said: [] };
  const byDefault = MODEL_DEFAULTS[role];
  return { choices: byDefault ? [...said, { rule: "default", model: byDefault }] : said, ...not };
}

/** The unit a tool's parameters name, as a model is chosen for it: a source's work is its channel's. */
export const unitOf = (p: { channel?: string | undefined; series?: string | undefined; episode?: string | undefined; source?: string | undefined }): ModelUnit | undefined =>
  p.channel === undefined ? undefined : { channel: p.channel, ...(p.source === undefined && p.series !== undefined ? { series: p.series, ...(p.episode !== undefined ? { episode: p.episode } : {}) } : {}) };

/** What the files of the unit a call names hold that no choice follows (modelsPassedOver); nothing for a call that names no unit well, which its tool refuses. A film's tools name it `film`. */
export function passedOver(libraryRoot: string, params: Readonly<Record<string, unknown>>): string[] {
  const { film, channel = film, series, episode, source } = params as Record<string, string | undefined>;
  const named = film === undefined ? unitOf({ channel, series, episode, source }) : { channel: film };
  if (!named || Object.values(named).some((name) => typeof name !== "string")) return [];
  try {
    // Held here as at every door (ADR-0097), for one who asks past them.
    guardUnitNames(named);
    // A film's tool asked by a channel's name asks of no film's unit: what the project says is said.
    const unit = film !== undefined && projectKind(libraryRoot, film) === "film" ? { channel: film, series: SELF, episode: SELF } : named;
    if (unit.series !== undefined && unit.episode !== undefined) episodePath(libraryRoot, unit.channel, unit.series, unit.episode);
    return modelsPassedOver(libraryRoot, unit, { builtin: builtInPipelines() });
  } catch (error) {
    if (error instanceof UnitNameError) return [];
    throw error;
  }
}

const providerOf = (id: string) => id.slice(0, id.indexOf(":")) as ModelProvider;

/** The model for a kind of work. Throws ModelRefused: what was chosen is never replaced by another. */
export function modelFor(libraryRoot: string, { role, unit, call, own, runs, quiet }: ModelAsk): Chosen {
  // Who asks by its call, or is one model's, reads nothing else.
  const { choices: said, note } = call || own ? { choices: [] } : saidFor(role, unit ? { libraryRoot, ...unit } : undefined);
  const choices: SaidModel[] = [
    ...(call ? [{ ...call, rule: "call" as const }] : []),
    ...(own ? [{ rule: "tool" as const, from: own.tool, model: own.model }] : []),
    ...said,
  ];
  const named = choices[0]?.model;
  const channel = unit ? { channel: unit.channel } : {};
  const ask = (provider?: ModelProvider) => chooseModel({ role, choices, note, ...gatherModels(libraryRoot, { ...channel, ...(provider ? { provider } : {}) }), ...(runs ? { runs } : {}) });
  let answer = ask(named ? providerOf(named) : undefined);
  // Only a refusal names what would do, whoever runs it.
  if (answer.refused && named) answer = ask();
  if (answer.refused) throw new ModelRefused(answer.refused);
  // Off: what is on trial is said, and refused to nobody (ADR-0102).
  const held = PAIRINGS_DECIDE ? heldToPairings(libraryRoot, unit, answer.binding) : null;
  if (held) throw new ModelRefused(held);
  if (!quiet) modelAsked(answer.binding);
  return { binding: answer.binding, profile: answer.profile };
}

/** The model of each kind of work a run asks, as chosen for its unit now, or why none is: for the run's record. */
export function chooseModels(libraryRoot: string, unit: ModelUnit, roles: readonly string[], pipeline?: string): { role: string; binding?: ModelBinding; refused?: ModelRefusal & { role: string } }[] {
  const { models, unusable } = gatherModels(libraryRoot, { channel: unit.channel });
  return roles.map((role) => {
    const { binding, refused } = chooseModel({ role, ...saidFor(role, { libraryRoot, ...unit }, pipeline), models, unusable });
    return { role, ...(binding ? { binding } : {}), ...(refused ? { refused: { role, ...refused } } : {}) };
  });
}

/** Why any of these cannot be what a file says, each in a sentence: a model that is not there, or that does other work. For a file that is about to be written. */
export function badModels(libraryRoot: string, said: Readonly<Record<string, string>>, channel?: string): string[] {
  const { models, unusable } = gatherModels(libraryRoot, channel === undefined ? {} : { channel });
  return Object.entries(said).flatMap(([role, model]) => {
    const { refused } = chooseModel({ role, choices: [{ rule: "unit", from: "models", model }], models, unusable });
    return refused ? [refused.reason] : [];
  });
}

/** The model chosen cannot be used on this machine: said with what would do in its place, which nobody takes unasked. */
export function notHere(libraryRoot: string, { binding: { role, rule, from, model, provider } }: Chosen, why: string, unit?: ModelUnit): ModelRefused {
  const { models } = gatherModels(libraryRoot, unit ? { channel: unit.channel } : {});
  const others = wouldDo({ role, models, but: model, here: (m) => (m.provider === provider ? why : null) });
  return new ModelRefused({
    code: "not-here", rule, ...(from ? { from } : {}), ...(model ? { model } : {}),
    reason: `${model ?? "the voice worker"}, chosen for ${role}, cannot be used here: ${why}${others.length > 0 ? `. Of the other models there are, these would do the work: ${others.join(", ")}` : ""}`,
  });
}

/** The name a chosen model's provider knows it by. */
export const nameOf = ({ binding, profile }: Chosen): string => profile?.runs.name ?? (binding.model ?? "").replace(/^[a-z]+:/, "");

/** The same choice, now that it is known where the work ran. */
export const ranOn = (binding: ModelBinding, ...where: NonNullable<ModelBinding["where"]>): ModelBinding => ({ ...binding, where: where as ModelBinding["where"] & {} });

/** What an answer says of a model nobody declares; nothing of any other. */
export const undeclaredLine = ({ role: _role, declared, model, note }: ModelBinding): string[] => (declared || model === undefined ? [] : [`⚠️ ${model}: ${note}`]);
