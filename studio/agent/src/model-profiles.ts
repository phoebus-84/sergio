// ---------------------------------------------------------------------------
// The models the studio can reach, as they are asked for (ADR-0091)
// ---------------------------------------------------------------------------
// What pva_list_models and GET /api/models answer: the providers' models
// (model-list.ts) by the question asked, the kinds of work with the tools
// that ask for each, and, for a unit and a kind of work, which model would be
// chosen there now and why (ADR-0096).
//
// It reads files, and whether a key is set: no provider is asked.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { join } from "node:path";
import { SELF, episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import type { ModelList, ModelQuery } from "@studio/contracts/src/model-profile.mjs";
import { MODEL_ROLES, modelRole } from "@studio/contracts/src/model-roles.mjs";
import { gatherModels } from "./model-list.js";
import { modelChoice } from "./model-window.js";
import { standingsIn } from "./model-pairings.js";
import { rolesAsked } from "./tool-roles.js";

/** Every model there is, by the question asked. Throws only on a channel or film, or a kind of work, that is not there. */
export function listModels(libraryRoot: string, question: ModelQuery = {}): ModelList {
  const { channel, provider, input, output, role } = question;
  if (role !== undefined && !modelRole(role)) throw new Error(`there is no kind of work "${role}": it is one of ${MODEL_ROLES.map(({ id }) => id).join(", ")}`);
  if (channel !== undefined) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(channel) || channel.includes("..")) throw new Error(`"${channel}" is not a slug`);
    if (!existsSync(join(libraryRoot, channel))) throw new Error(`there is no channel or film ${channel} in the library`);
  }
  const { models, unusable } = gatherModels(libraryRoot, { ...(channel !== undefined ? { channel } : {}), ...(provider !== undefined ? { provider } : {}) });
  return {
    models: models.filter((model) =>
      (role === undefined || model.roles!.includes(role)) && (input === undefined || model.inputs.some((i) => i.kind === input)) && (output === undefined || model.outputs.some((o) => o.kind === output))),
    // Whatever was asked: a window draws what can be made from one answer.
    roles: rolesAsked(),
    unusable,
  };
}

/** The same, and for a unit and a kind of work the model that would be chosen there now, with what else would do; of a pipeline's stage, which are proven in it (ADR-0102). Throws NoSuchStage on one that is not there, or does not ask the work. */
export async function readModels(libraryRoot: string, question: ModelQuery = {}): Promise<ModelList> {
  const list = listModels(libraryRoot, question);
  const { channel, series, episode, role } = question;
  if (channel === undefined || role === undefined) return inStage(libraryRoot, question, list);
  // A name misspelt would be answered with what is chosen above it.
  for (const [name, at] of [[series, () => seriesPath(libraryRoot, channel, series!)], [episode, () => episodePath(libraryRoot, channel, series!, episode!)]] as const) {
    if (name === undefined || name === SELF) continue;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || name.includes("..")) throw new Error(`"${name}" is not a slug`);
    if (!existsSync(at())) throw new Error(`there is no ${[channel, series, ...(name === series ? [] : [episode])].join("/")} in the library`);
  }
  return inStage(libraryRoot, question, { ...list, choice: await modelChoice(libraryRoot, { channel, ...(series !== undefined ? { series } : {}), ...(episode !== undefined ? { episode } : {}) }, role) });
}

/** The list, and its choice, with where each model stands in the stage asked about. */
function inStage(libraryRoot: string, { pipeline, stage, role, channel, series, episode }: ModelQuery, { choice, ...list }: ModelList): ModelList {
  if (pipeline === undefined || stage === undefined || role === undefined) return { ...list, ...(choice ? { choice } : {}) };
  const unit = channel === undefined ? undefined : { channel, ...(series !== undefined ? { series } : {}), ...(episode !== undefined ? { episode } : {}) };
  const { standing, unusable } = standingsIn(libraryRoot, { pipeline, stage, role, unit });
  const models = list.models.map((model) => ({ ...model, standing: standing(model.id, model.revision) }));
  const chosen = choice?.binding && { ...choice, standing: choice.binding.model === undefined ? { standing: "on-trial" as const } : standing(choice.binding.model, choice.binding.revision) };
  return { ...list, models, unusable: [...list.unusable, ...unusable()], ...(choice ? { choice: chosen ?? choice } : {}) };
}
