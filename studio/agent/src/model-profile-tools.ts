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
import { MEDIA_KINDS, MODEL_PROVIDERS, type MediaKind, type ModelChoice, type ModelList, type ModelPrice, type ModelProfile, type ModelProvider } from "@studio/contracts/src/model-profile.mjs";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { libraryRootNow } from "./integration-host.js";
import { readModels } from "./model-profiles.js";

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

/** Where a model stands in the stage asked about, in a few words; nothing when no stage was. */
const standingText = ({ standing }: { standing?: ModelProfile["standing"] }): string | null =>
  !standing ? null : standing.standing === "on-trial" ? "on trial in this stage" : `proven in this stage on ${standing.on!.slice(0, 10)}, ${standing.from === "shipped" ? "by what Sergio ships" : "in this library"}`;

const inputText = ({ name, kind, role, required }: ModelProfile["inputs"][number]) => `${name}${required ? "" : "?"}: ${kind}${role ? ` (${role})` : ""}`;

function modelLines(model: ModelProfile): string {
  const { origin, hides } = model.runs;
  return [
    `- ${model.id}${origin && origin !== "built-in" ? ` (${origin}'s${hides ? `, in place of ${hides}'s` : ""})` : ""}${model.description ? `: ${model.description}` : ""}`,
    `    takes ${model.inputs.map(inputText).join(", ") || "no text or file"}; makes ${model.outputs.map(({ kind, role }) => `${kind}${role ? ` (${role})` : ""}`).join(", ")}`,
    `    ${priceText(model.price)}; runs on ${model.where.places.join(", ")}${model.verifiedOn ? `; last ran well: ${model.verifiedOn}` : ""}`,
    `    fits: ${model.roles?.join(", ") || "no work a tool asks for"}`,
    ...(model.standing ? [`    ${standingText(model)}`] : []),
    ...(model.notFound ? [`    ⚠️ do not use it: ${model.notFound.message}, on ${model.notFound.on}`] : []),
    ...(model.deprecation ? [`    ⚠️ deprecated: ${model.deprecation.message}`] : []),
  ].join("\n");
}

/** The kinds of work, each with how many of the models listed fit it and who asks for it. */
const roleLines = (roles: ModelList["roles"], models: ModelList["models"]): string[] => [
  "", "The kinds of work a tool asks a model for (role):",
  ...roles.map(({ id, description, askedBy = [] }) =>
    `- ${id}: ${description} ${models.filter((m) => m.roles?.includes(id)).length} of these fit. Asked by ${[...new Set(askedBy.map(({ tool }) => tool))].join(", ") || "no tool"}.`),
];

/** The model a unit's work would be done by now, and why; what else would do; what each tool makes of it. */
function choiceLines({ role, unit, binding, refused, usable, why, wouldDo, tools, standing, chosenBy }: ModelChoice): string[] {
  const where = [unit.channel, unit.series, unit.episode].filter(Boolean).join("/");
  const by = { call: "the call", tool: "the tool", unit: "the unit says so", pipeline: "its pipeline says so", default: "the studio's default" };
  return [
    binding ? `In ${where}, ${role} is done by ${binding.model ?? "the voice worker"}: ${by[binding.rule]}${binding.from ? ` (${binding.from})` : ""}.${binding.note ? ` ${binding.note}.` : ""}` : `In ${where}, nobody does ${role} unasked: ${refused!.reason}.`,
    ...(chosenBy ? [`  chosen by ${{ person: "a person", agent: "the agent", unknown: "whom, nothing recorded says" }[chosenBy]}`] : []),
    ...(standing ? [`  ${standingText({ standing })}`] : []),
    ...(binding && usable !== true ? [`  ${usable === false ? "⚠️ it cannot be used here now" : "not known whether it can be used now"}: ${why}`] : []),
    ...(binding ? [`  would do too: ${wouldDo.map((one) => `${one.model}${one.usable === false ? ` (not here: ${one.why})` : ""}`).join(", ") || "no other"}`] : []),
    ...tools.map((one) => `  ${one.tool}, ${one.when}: ${one.said}`),
    "",
  ];
}

export function describeModels({ models, roles, unusable, choice }: ModelList): string {
  return [
    ...(choice ? choiceLines(choice) : []),
    `${models.length} model${models.length === 1 ? "" : "s"}. ? marks what may be left out.`,
    ...models.map(modelLines),
    ...unusable.map(({ id, origin, file, problems }) => `- ${id} (${file ?? origin}): ❌ unusable — ${problems.join("; ")}`),
    ...(roles.length > 0 ? roleLines(roles, models) : []),
  ].join("\n");
}

export function registerModelProfileTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: LIST_MODELS_TOOL,
    label: "List Models",
    description:
      "List the models the studio knows, whoever runs them (fal.ai, ComfyUI, the ChatGPT plan, the local voice, ElevenLabs, World Labs Atlas): what each takes and makes, " +
      "what it costs and where it runs. Filter by provider, by what it takes, by what it makes, or by role: a kind of work a tool asks a model for, as clip-from-first-frame. That a model fits a role says that its types do, and is no advice to use it for that work. Give `id` for one in full, with its parameters, limits and files. " +
      "With `channel`, that channel's or film's own ComfyUI workflows too. With `channel` and `role` (and `series`, `episode`: a film's scene and shot), it says first which model would do that work in that unit now, by whose choice, what else would do, and which tools follow the choice. With `pipeline`, `stage` and `role`, it says of each whether it is proven in that stage (a person approved what it made there, and when) or on trial. It reads the studio's declarations and asks no provider: that a model is here does not say that its key or server " +
      "is (pva_capability_status), what a call costs (pva_estimate_cost), or that it was ever tried in this kind of production: the skills say which tool to use for what.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "A channel's or a film's slug: also its own ComfyUI workflows" })),
      provider: Type.Optional(StringEnum(MODEL_PROVIDERS as unknown as [ModelProvider, ...ModelProvider[]], { description: "Only this provider's" })),
      series: Type.Optional(Type.String({ description: "With channel and role: the series, or the film's scene (_ for the film itself), whose choice is asked" })),
      episode: Type.Optional(Type.String({ description: "With series: the episode, or the film's shot (_ for the scene, or the film, itself)" })),
      input: Type.Optional(StringEnum(MEDIA_KINDS as unknown as [MediaKind, ...MediaKind[]], { description: "Only those that take this" })),
      output: Type.Optional(StringEnum(MEDIA_KINDS as unknown as [MediaKind, ...MediaKind[]], { description: "Only those that make this" })),
      role: Type.Optional(StringEnum(MODEL_ROLES.map(({ id }) => id) as [string, ...string[]], { description: "Only those whose types fit this kind of work" })),
      pipeline: Type.Optional(Type.String({ description: "With stage and role: the pipeline whose stage is asked about" })),
      stage: Type.Optional(Type.String({ description: "With pipeline and role: the stage in which each model is proven, or on trial" })),
      id: Type.Optional(Type.String({ description: "Only this one, in full, by the id the list gives" })),
    }),
    async execute(_toolCallId, { id, channel, series, episode, provider, input, output, role, pipeline, stage }) {
      if ((series !== undefined && (channel === undefined || role === undefined)) || (episode !== undefined && series === undefined)) throw new Error("series and episode say in which unit a role's model is asked for: give them with channel and role");
      if ((pipeline === undefined) !== (stage === undefined) || (stage !== undefined && role === undefined)) throw new Error("pipeline and stage say where a role's models are proven: give both, with role");
      const found = await readModels(libraryRootNow(), {
        ...(series !== undefined ? { series } : {}), ...(episode !== undefined ? { episode } : {}),
        ...(channel !== undefined ? { channel } : {}), ...(provider !== undefined ? { provider } : {}), ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}), ...(role !== undefined ? { role } : {}), ...(pipeline !== undefined ? { pipeline } : {}), ...(stage !== undefined ? { stage } : {}),
      });
      if (id === undefined) return { content: [{ type: "text" as const, text: describeModels(found) }], details: found };
      const one: ModelList = { models: found.models.filter((m) => m.id === id), roles: [], unusable: found.unusable.filter((m) => m.id === id) };
      if (one.models.length + one.unusable.length === 0) throw new Error(`there is no model "${id}"${channel === undefined ? " (a channel's own workflows are listed with channel)" : ""}`);
      const full = one.models.map((model) => `\n${JSON.stringify(model, null, 2)}`).join("");
      return { content: [{ type: "text" as const, text: `${describeModels(one)}${full}` }], details: one };
    },
  });
}
