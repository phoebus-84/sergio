// The two services in the shape every provider's models are read in: what each
// takes, what it makes, what it can be told, its price. The price and the
// model are profiles.ts's; the rest is what speech.ts and alignment.ts send.
// The shape is the reader's, who holds this to its own type.

import { ELEVENLABS_PROFILES, OTHER_SPEECH_MODELS, type OtherSpeechModel } from "./profiles.js";

const { speechSynthesis, forcedAlignment } = ELEVENLABS_PROFILES;

/** By name, each a JSON Schema: one type for the two services, of which one has none. */
type Settings = Record<string, Record<string, unknown>>;

const cloud = () => ({ places: ["cloud" as const] });
const rate = <Per extends string>(amount: number, per: Per, { estimate }: { estimate: true }) => ({ basis: "rate" as const, amount, currency: "USD", per, from: "published" as const, estimate });

/** A model that speaks a text: each takes and makes the same, by its own name and at its own price. */
const speaks = (id: string, name: string, { usdPerThousandCharacters, description }: OtherSpeechModel) => ({
  id: `elevenlabs:${id}`,
  provider: "elevenlabs" as const,
  runs: { kind: "model" as const, name },
  description,
  inputs: [{ name: "text", kind: "text" as const, required: true, description: "What to say." }],
  outputs: [{ kind: "audio" as const, role: "speech", formats: ["wav"] }, { kind: "word-timing" as const }],
  parameters: {
    type: "object" as const,
    properties: {
      voiceId: { type: "string", description: "The voice, by the id the account gives it." },
      languageCode: { type: "string", description: "ISO 639-1, e.g. \"it\"." },
      seed: { type: "integer", description: "The same seed, text and settings ask for the same take again." },
      voiceSettings: { type: "object", default: { ...speechSynthesis.defaultVoiceSettings } },
      outputFormat: { type: "string", pattern: "^pcm_\\d+$", default: speechSynthesis.outputFormat },
    } as Settings,
    required: ["voiceId"],
    additionalProperties: false as const,
  },
  price: rate(usdPerThousandCharacters, "thousand-characters", speechSynthesis),
  where: cloud(),
});

export const modelProfiles = (others: Readonly<Record<string, OtherSpeechModel>> = OTHER_SPEECH_MODELS) => [
  speaks("text-to-speech", speechSynthesis.defaultModel, { usdPerThousandCharacters: speechSynthesis.usdPerThousandCharacters, description: "A text said by a voice of the account, with when each word is said." }),
  ...Object.entries(others).map(([name, model]) => speaks(name, name, model)),
  {
    id: "elevenlabs:forced-alignment",
    provider: "elevenlabs" as const,
    runs: { kind: "endpoint" as const, name: "/v1/forced-alignment" },
    description: "When each word of a known text is said in a recording.",
    inputs: [
      { name: "audioPath", kind: "audio" as const, required: true, role: "source" as const },
      { name: "text", kind: "text" as const, required: true, description: "What is said in it." },
    ],
    outputs: [{ kind: "word-timing" as const }],
    parameters: { type: "object" as const, properties: {} as Settings, additionalProperties: false as const },
    price: rate(forcedAlignment.usdPerMinute, "minute", forcedAlignment),
    where: cloud(),
  },
];
