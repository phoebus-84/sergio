// The models this package asks for when the caller names none, and the
// subscription's in the shape every provider's models are read in. The shape
// is the reader's, who holds this to its own type.

/** Routing model for the subscription transport: the backend draws with an image model of its own, which it does not name. */
export const DEFAULT_ROUTING_MODEL = "gpt-6.1-sol";
/** Image model for the API transport. */
export const DEFAULT_API_MODEL = "gpt-image-2";

/** The plan's routing models, each by its own name, with what tells it from the others: the default, then those a unit or a call may name. What each takes and makes is the transport's, and the same. */
export const ROUTING_MODELS: Readonly<Record<string, string>> = Object.freeze({
  [DEFAULT_ROUTING_MODEL]: "A picture drawn, or changed, through a ChatGPT plan. It chooses the shape itself.",
});

/** Of the subscription alone: the API transport is paid for by the picture, and nothing here says at what price. */
export const modelProfiles = (models: Readonly<Record<string, string>> = ROUTING_MODELS) => Object.entries(models).map(([name, description]) => (
  {
    id: `codex:${name}`,
    provider: "codex" as const,
    runs: { kind: "model" as const, name },
    description,
    inputs: [
      { name: "prompt", kind: "text" as const, required: true },
      { name: "inputImages", kind: "image" as const, required: false, role: "reference" as const, count: { min: 0 }, description: "With pictures given, the drawing starts from them." },
    ],
    outputs: [{ kind: "image" as const, count: { min: 1, max: 1 }, formats: ["png", "jpeg", "webp"] }],
    parameters: {
      type: "object" as const,
      properties: { outputFormat: { type: "string", enum: ["png", "jpeg", "webp"], default: "png" } },
      additionalProperties: false as const,
    },
    price: { basis: "subscription" as const },
    where: { places: ["cloud" as const] },
  }
));
