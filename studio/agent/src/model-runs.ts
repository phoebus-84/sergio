// Which models a tool can send its request to, as each tool says it beside
// itself while its module loads (`picks`, tool-roles.ts). It imports no module
// of this workspace: the tools and the list of models import each other, and
// what is read while they load must be there whichever is loaded first.

import type { ModelWorker } from "@studio/contracts/src/model-choice.mjs";
import type { ModelProfile } from "@studio/contracts/src/model-profile.mjs";

/** Why a tool cannot use a model, or null when it can. */
export type Runs = (model: ModelProfile | ModelWorker) => string | null;

/** A fal profile's id in the list. */
export function falId(profile: { profileId: string }): string {
  return `fal:${profile.profileId}`;
}

/** A tool that can send its request only to these. */
export function runsOnly(...ids: string[]): Runs {
  return (model) => (ids.includes(model.id) ? null : `this tool can use only ${ids.join(" or ")}`);
}

/** Why a picture tool cannot draw with a model, or null: its two providers' it can. */
export function drawsHere(model: { id: string; provider: string }): string | null {
  return model.provider === "fal" || model.provider === "codex" ? null : "this tool draws with fal or the ChatGPT plan alone: a ComfyUI workflow is run by pva_comfyui_run, which names it";
}
