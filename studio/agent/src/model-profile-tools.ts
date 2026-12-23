// ---------------------------------------------------------------------------
// pva_list_models: which models there are, whoever runs them (ADR-0091)
// ---------------------------------------------------------------------------
// The one read of every provider's declarations (model-profiles.ts), with the
// same answer the gateway gives at GET /api/models. It reads files: no
// provider is asked, nothing is written, reserved or spent.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { MEDIA_KINDS, MODEL_PROVIDERS, type MediaKind, type ModelList, type ModelPrice, type ModelProfile, type ModelProvider } from "@studio/contracts/src/model-profile.mjs";
import { libraryRootNow } from "./integration-host.js";
import { listModels } from "./model-profiles.js";

export const LIST_MODELS_TOOL = "pva_list_models";

const PER = { "thousand-characters": "a thousand characters", minute: "a minute of sound", run: "a run", view: "a view" } as const;

function priceText(price: ModelPrice): string {
  switch (price.basis) {
    case "rule": return price.usual === null ? "its price is not known before the call" : `${price.usual} ${price.currency} with its defaults${price.unverified ? " (not verified)" : ""}`;
    case "rate": return `${price.amount} ${price.currency} ${PER[price.per]}${price.from === "operator" ? ", the operator's price" : ""}${price.estimate ? ", an estimate" : ""}`;
    case "machine-time": return "free but for the machine's time";
    case "subscription": return "covered by the operator's plan";
    case "not-known": return `price not known: ${price.reason}`;
  }
}

const inputText = ({ name, kind, role, required }: ModelProfile["inputs"][number]) => `${name}${required ? "" : "?"}: ${kind}${role ? ` (${role})` : ""}`;

function modelLines(model: ModelProfile): string {
  const { origin, hides } = model.runs;
  return [
    `- ${model.id}${origin && origin !== "built-in" ? ` (${origin}'s${hides ? `, in place of ${hides}'s` : ""})` : ""}${model.description ? `: ${model.description}` : ""}`,
    `    takes ${model.inputs.map(inputText).join(", ") || "no text or file"}; makes ${model.outputs.map(({ kind, role }) => `${kind}${role ? ` (${role})` : ""}`).join(", ")}`,
    `    ${priceText(model.price)}; runs on ${model.where.places.join(", ")}${model.verifiedOn ? `; last ran well: ${model.verifiedOn}` : ""}`,
    ...(model.notFound ? [`    ⚠️ do not use it: ${model.notFound.message}, on ${model.notFound.on}`] : []),
    ...(model.deprecation ? [`    ⚠️ deprecated: ${model.deprecation.message}`] : []),
  ].join("\n");
}

export function describeModels({ models, unusable }: ModelList): string {
  return [
    `${models.length} model${models.length === 1 ? "" : "s"}. ? marks what may be left out.`,
    ...models.map(modelLines),
    ...unusable.map(({ id, origin, file, problems }) => `- ${id} (${file ?? origin}): ❌ unusable — ${problems.join("; ")}`),
  ].join("\n");
}

export function registerModelProfileTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: LIST_MODELS_TOOL,
    label: "List Models",
    description:
      "List the models the studio knows, whoever runs them (fal.ai, ComfyUI, the ChatGPT plan, the local voice, ElevenLabs, World Labs Atlas): what each takes and makes, " +
      "what it costs and where it runs. Filter by provider, by what it takes or by what it makes; give `id` for one in full, with its parameters, limits and files. " +
      "With `channel`, that channel's or film's own ComfyUI workflows too. It reads the studio's declarations and asks no provider: that a model is here does not say that its key or server " +
      "is (pva_capability_status), what a call costs (pva_estimate_cost), or that it was ever tried in this kind of production: the skills say which tool to use for what.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "A channel's or a film's slug: also its own ComfyUI workflows" })),
      provider: Type.Optional(StringEnum(MODEL_PROVIDERS as unknown as [ModelProvider, ...ModelProvider[]], { description: "Only this provider's" })),
      input: Type.Optional(StringEnum(MEDIA_KINDS as unknown as [MediaKind, ...MediaKind[]], { description: "Only those that take this" })),
      output: Type.Optional(StringEnum(MEDIA_KINDS as unknown as [MediaKind, ...MediaKind[]], { description: "Only those that make this" })),
      id: Type.Optional(Type.String({ description: "Only this one, in full, by the id the list gives" })),
    }),
    async execute(_toolCallId, { id, channel, provider, input, output }) {
      const found = listModels(libraryRootNow(), {
        ...(channel !== undefined ? { channel } : {}), ...(provider !== undefined ? { provider } : {}), ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}),
      });
      if (id === undefined) return { content: [{ type: "text" as const, text: describeModels(found) }], details: found };
      const one: ModelList = { models: found.models.filter((m) => m.id === id), unusable: found.unusable.filter((m) => m.id === id) };
      if (one.models.length + one.unusable.length === 0) throw new Error(`there is no model "${id}"${channel === undefined ? " (a channel's own workflows are listed with channel)" : ""}`);
      const full = one.models.map((model) => `\n${JSON.stringify(model, null, 2)}`).join("");
      return { content: [{ type: "text" as const, text: `${describeModels(one)}${full}` }], details: one };
    },
  });
}
