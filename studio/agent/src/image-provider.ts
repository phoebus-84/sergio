// ── Who draws a picture ────────────────────────────────────────────────────
//
// `image.generate` has two providers: fal.ai, metered per image, and an OpenAI
// ChatGPT/Codex plan, billed as a subscription. Which one a series uses is an
// editorial and budget decision, so it lives in that series' pipeline.yaml
// rather than in code. It is said as every model is (`models`, by kind of
// work: ADR-0096), or under the older key, which still holds for the two
// kinds of still, in a series' and a channel's file:
//
//   image:
//     provider: openai-codex          # or openai-codex/<routing model>
//     provider: <owner>/<model>       # anything else is a fal model id
//
// This module owns the mapping from that string to a model, and the studio
// side of getting a credential. @av/codex-image deliberately knows none of it.
// ---------------------------------------------------------------------------

import { DEFAULT_ROUTING_MODEL } from "@av/codex-image";
import { listProfiles } from "@av/fal-media";
import type { SaidModel } from "@studio/contracts/src/model-choice.mjs";
import { nameable } from "@studio/contracts/src/nameable.mjs";
import DEFAULTS from "@studio/pipelines/model-defaults.json" with { type: "json" };
import { modelFor, nameOf, type CallModel } from "./model-choice.js";
import { drawsHere } from "./model-runs.js";

/** The kinds of work the older key speaks for. */
export const STILL_FROM_PROMPT = "still-from-prompt";
export const STILL_FROM_REFERENCES = "still-from-references";

/** The OpenAI subscription provider, as Pi's model registry names it. */
export const CODEX_PROVIDER = "openai-codex";

export type ImageProvider =
  | { kind: "fal"; model: string }
  | { kind: "codex"; model: string };

/** The fal model a picture is drawn with when only fal is named: the studio's default for a still, by the name fal has for it. */
export const DEFAULT_FAL_MODEL = DEFAULTS[STILL_FROM_PROMPT].replace(/^fal:/, "").replace(/@[^@/]*$/, "");
/** The routing model of the plan, when only the plan is named. */
export const DEFAULT_CODEX_MODEL = DEFAULT_ROUTING_MODEL;

/**
 * Parse a configured provider string.
 *
 * Anything not prefixed `openai-codex` is a fal model id, which keeps every
 * existing pipeline.yaml working unchanged.
 */
export function parseProvider(configured: string | undefined): ImageProvider {
  const value = (configured ?? "").trim();
  if (!value) return { kind: "fal", model: DEFAULT_FAL_MODEL };

  if (value === CODEX_PROVIDER || value.startsWith(`${CODEX_PROVIDER}/`)) {
    const model = value.slice(CODEX_PROVIDER.length + 1);
    return { kind: "codex", model: model || DEFAULT_CODEX_MODEL };
  }
  // "openai" alone is ambiguous between the plan and the metered API, and
  // guessing wrong bills someone. Name the provider explicitly.
  return { kind: "fal", model: value };
}

/** A provider's model as a choice: the profile that declares it or, as a picture could always be asked of any, the name alone. */
export function pictureModel({ kind, model }: ImageProvider): Pick<CallModel, "model" | "undeclared"> {
  if (kind === "codex") return { model: `codex:${model}`, undeclared: "the studio declares no such routing model of the plan: whether the plan has it is not known" };
  const profile = listProfiles().find((p) => p.endpointId === model);
  return { model: `fal:${profile?.profileId ?? model}`, undeclared: "the studio has no declaration of this model: its price and its limits are not known" };
}

/** What a series' or a channel's file says under the older key, for the stills it speaks for. */
export function olderPictureChoice(role: string, doc: Record<string, unknown>, file: string, lineOf: (keys: string[]) => number | undefined = () => undefined): SaidModel | null {
  if (role !== STILL_FROM_PROMPT && role !== STILL_FROM_REFERENCES) return null;
  const { image, providers } = doc as { image?: { provider?: unknown }; providers?: { imageGeneration?: unknown } };
  const value = image?.provider ?? providers?.imageGeneration;
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return null;
  const keys = image?.provider !== undefined && image.provider !== null ? ["image", "provider"] : ["providers", "imageGeneration"];
  const from = `${file} (${keys.join(".")})`;
  // What cannot be a model's name is sent to nobody, and not said back (nameable.mjs).
  if (typeof value !== "string" || !nameable(`fal:${value.trim()}`, "model")) {
    const line = lineOf(keys);
    return { rule: "unit", from, problem: `${line === undefined ? "it" : `the value at line ${line}`} is not the name of a provider or a model` };
  }
  return { rule: "unit", from, ...pictureModel(parseProvider(value)) };
}

/** Which of the two draws, of a model chosen for a picture. */
export function pictureProvider(chosen: Parameters<typeof nameOf>[0]): ImageProvider {
  return { kind: chosen.binding.provider === "codex" ? "codex" : "fal", model: nameOf(chosen) };
}

/** Who draws from a prompt for a series, or its channel, when a call names nobody. Throws, saying why, when what is chosen cannot. */
export function resolveImageProvider(libraryRoot: string, channel: string, series?: string): ImageProvider {
  return pictureProvider(modelFor(libraryRoot, { role: STILL_FROM_PROMPT, unit: { channel, ...(series ? { series } : {}) }, runs: drawsHere }));
}
