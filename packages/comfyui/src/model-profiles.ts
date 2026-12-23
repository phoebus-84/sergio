// A declared workflow in the shape every provider's models are read in: what
// it takes, what it makes, what it can be told, its price and where it runs.
// Nothing is declared here: it is the workflow's own file, read another way.
// The shape is the reader's, who holds this to its own type.

import { installPlan } from "./install.js";
import { INPUT_ROLES, isFileInput, requiredModels, type DeclaredWorkflow, type InputDeclaration, type WorkflowEntry } from "./workflows.js";

/** A value a graph is given, as a property of a JSON Schema. */
function propertyOf(d: InputDeclaration): Record<string, unknown> {
  const type = { integer: "integer", seed: "integer", number: "number", boolean: "boolean" }[d.type as string] ?? "string";
  const min = d.min ?? (d.type === "seed" ? 0 : undefined);
  return {
    type,
    ...(d.type === "choice" && d.options ? { enum: [...d.options] } : {}),
    ...(min !== undefined ? { minimum: min } : {}),
    ...(d.max !== undefined ? { maximum: d.max } : {}),
    ...(d.default !== undefined ? { default: d.default } : {}),
    ...(d.description ? { description: d.description } : {}),
  };
}

/** Whether a run without it is refused: a seed not given is picked. */
const needed = (d: InputDeclaration) => d.default === undefined && !d.optional && d.type !== "seed";

/** A usable workflow as a model; null for one with errors, whose `problems` say why. */
export function modelProfileOf(entry: WorkflowEntry) {
  const { name, origin, shadows, workflow } = entry;
  if (!workflow) return null;
  const inputs = Object.entries(workflow.inputs ?? {});
  const media = inputs.filter(([, d]) => isFileInput(d) || d.type === "text");
  const settings = inputs.filter(([, d]) => !isFileInput(d) && d.type !== "text");
  const required = settings.filter(([, d]) => needed(d)).map(([input]) => input);
  const files = requiredModels(workflow).filter((m) => m.file !== null).map((m) => ({
    file: m.file!,
    ...(m.folder ? { folder: m.folder } : {}),
    ...(m.source ? { source: m.source } : {}),
    ...(m.url ? { url: m.url } : {}),
    ...(m.sha256 ? { sha256: m.sha256 } : {}),
  }));
  const { packs = [], pip = [] } = workflow.requires ?? {};
  const { secondsPerRun, gpuMemoryGb, notes } = workflow.rented ?? {};
  return {
    id: `comfyui:${name}`,
    provider: "comfyui" as const,
    runs: { kind: "workflow" as const, name, origin, ...(shadows ? { hides: shadows.origin } : {}) },
    description: workflow.description,
    inputs: media.map(([input, d]) => ({
      name: input,
      kind: d.type as "text" | "image" | "audio" | "video",
      required: needed(d),
      ...(d.role && INPUT_ROLES.includes(d.role) ? { role: d.role } : {}),
      ...(typeof d.default === "string" ? { default: d.default } : {}),
      ...(d.description ? { description: d.description } : {}),
    })),
    // A sound is speech or music by the workflow's kind; of any other, nobody says what it is.
    outputs: Object.values(workflow.outputs).map((kind) => ({
      kind, ...(kind === "audio" && (workflow.kind === "speech" || workflow.kind === "music") ? { role: workflow.kind } : {}),
    })),
    parameters: {
      type: "object" as const,
      properties: Object.fromEntries(settings.map(([input, d]) => [input, propertyOf(d)])),
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false as const,
    },
    price: {
      basis: "machine-time" as const,
      ...(secondsPerRun ? { secondsPerRun } : {}),
      ...(gpuMemoryGb ? { gpuMemoryGb } : {}),
      ...(notes ? { notes } : {}),
    },
    where: {
      // Rented only when the installer can put everything it needs on a machine that has nothing.
      places: ["own-server" as const, ...(installable(name, workflow) ? ["rented" as const] : [])],
      ...(files.length > 0 ? { files } : {}),
      ...(packs.length > 0 ? { packs: packs.map((p) => (typeof p === "string" ? { name: p } : { name: p.name, repo: p.repo, ...(p.ref ? { ref: p.ref } : {}) })) } : {}),
      ...(pip.length > 0 ? { pip: [...pip] } : {}),
    },
    ...(workflow.verifiedOn ? { verifiedOn: workflow.verifiedOn } : {}),
  };
}

const installable = (name: string, workflow: DeclaredWorkflow): boolean => installPlan([{ name, workflow }]).problems.length === 0;
