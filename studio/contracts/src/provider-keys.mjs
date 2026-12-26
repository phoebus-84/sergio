// ---------------------------------------------------------------------------
// The providers' keys the engine reads (#238)
// ---------------------------------------------------------------------------
// One list of the names, each with the provider it is for and what it is
// used for: the agent's readers take their names from here (config.ts's
// ARCHIVE_ENV_KEYS, the ElevenLabs and fal readers), and the gateway lists
// them at GET /api/keys, saying only whether each is set. A reusable package
// (`packages/*`) cannot import this module and names its own; the gateway's
// test test/provider-keys.test.ts reads the engine's source and fails when
// it reads a key's name this list lacks.
//
// Only names: a key's value is never kept, answered or logged.
// ---------------------------------------------------------------------------

/** The archives' and stock libraries' keys, in the order the archive client is given them (ADR-0046). */
export const ARCHIVE_KEY_NAMES = Object.freeze([
  "FREESOUND_API_KEY",
  "FREESOUND_API_TOKEN",
  "PEXELS_API_KEY",
  "PIXABAY_API_KEY",
  "UNSPLASH_ACCESS_KEY",
  "COVERR_KEY",
  "SMITHSONIAN_KEY",
  "JAMENDO_CLIENT_ID",
  "MAPILLARY_TOKEN",
]);

/** fal.ai's key, as the agent's tools read it. */
export const FAL_KEY_NAME = "FAL_KEY";
/** ElevenLabs' key. */
export const ELEVENLABS_KEY_NAME = "ELEVENLABS_API_KEY";
/** World Labs Atlas' key (ADR-0057). */
export const ATLAS_KEY_NAME = "WLT_API_KEY";

const archive = (name, provider, purpose) => ({ name, provider, purpose });

/**
 * Every key the engine reads, by name. `provider` names whose key it is;
 * `purpose` says what the engine does with it, for a person to read.
 */
export const PROVIDER_KEYS = Object.freeze([
  { name: FAL_KEY_NAME, provider: "fal", purpose: "Images, video, 3D models, rigs and motion generated on fal.ai" },
  { name: "FAL_API_KEY", provider: "fal", purpose: "fal.ai's key under its other name: read by the fal client when FAL_KEY is not set" },
  { name: ELEVENLABS_KEY_NAME, provider: "elevenlabs", purpose: "Speech synthesised by ElevenLabs, and the words of a take aligned by it" },
  { name: "OPENAI_API_KEY", provider: "openai", purpose: "Images generated or edited through the OpenAI Images API, when the ChatGPT subscription is not used" },
  { name: "AVG_CODEX_TOKEN", provider: "openai-codex", purpose: "The ChatGPT/Codex subscription's token, for images outside Pi" },
  { name: ATLAS_KEY_NAME, provider: "worldlabs", purpose: "A film location's 3D set, built by World Labs Atlas" },
  { name: "RUNPOD_API_KEY", provider: "runpod", purpose: "Renting a RunPod machine for a batch of work" },
  { name: "Runpod_Api_Key", provider: "runpod", purpose: "RunPod's key under the name RunPod's own tools use: read before RUNPOD_API_KEY" },
  archive("FREESOUND_API_KEY", "freesound", "Sounds searched and downloaded from Freesound"),
  archive("FREESOUND_API_TOKEN", "freesound", "Freesound's key under its other name: read when FREESOUND_API_KEY is not set"),
  archive("PEXELS_API_KEY", "pexels", "Stock photographs and video searched on Pexels"),
  archive("PIXABAY_API_KEY", "pixabay", "Stock pictures, video and sound searched on Pixabay"),
  archive("UNSPLASH_ACCESS_KEY", "unsplash", "Stock photographs searched on Unsplash"),
  archive("COVERR_KEY", "coverr", "Stock video searched on Coverr"),
  archive("SMITHSONIAN_KEY", "smithsonian", "Open-access pictures searched in the Smithsonian's collections"),
  archive("JAMENDO_CLIENT_ID", "jamendo", "Music searched on Jamendo"),
  archive("MAPILLARY_TOKEN", "mapillary", "Street-level pictures and sequences from Mapillary"),
  { name: "ANTHROPIC_API_KEY", provider: "anthropic", purpose: "The model the agent runs on, when it is Claude: read by the agent's runtime (the Claude Agent SDK, Pi), not by Sergio's own code" },
].map((entry) => Object.freeze(entry)));

/** The names of PROVIDER_KEYS, in its order. */
export const PROVIDER_KEY_NAMES = Object.freeze(PROVIDER_KEYS.map((entry) => entry.name));

/** The providers whose key the gateway can check without the provider doing any work: fal alone. */
export const CHECKABLE_PROVIDERS = Object.freeze(["fal"]);

/** Keys no code of Sergio's reads: the harness has them, from its own environment. */
const HARNESS_KEY_NAMES = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"];

/**
 * The keys the agent also reads from the .env file SERGIO_ENV_FILE names
 * (else the .env of the folder it runs in), when its environment has none:
 * config.ts's studioEnvironment. They are every key Sergio's own code reads.
 */
export const ENV_FILE_KEY_NAMES = Object.freeze(PROVIDER_KEY_NAMES.filter((name) => !HARNESS_KEY_NAMES.includes(name)));

/** One key under two names. */
const TWO_NAMES = [["FAL_KEY", "FAL_API_KEY"], ["Runpod_Api_Key", "RUNPOD_API_KEY"], ["FREESOUND_API_KEY", "FREESOUND_API_TOKEN"]];

/**
 * What of a .env's values (`parseEnvFile`) is taken beside the environment
 * `env`: a name `env` does not set, even to nothing, of a key it does not hold
 * under its other name. The environment is the person's, and comes first.
 * @param {Record<string, string | undefined>} env
 * @param {Map<string, string>} file
 * @returns {Map<string, string>}
 */
export function besideEnvironment(env, file) {
  return new Map([...file].filter(([name]) => env[name] === undefined && !TWO_NAMES.some((names) => names.includes(name) && names.some((other) => env[other]))));
}

/**
 * The values a .env text gives the names in `names`, as the agent reads
 * them: `NAME=value` or `export NAME=value`, a value in matching quotes
 * unquoted, the last line for a name kept. A name the text gives no line is
 * absent. Never log what this answers.
 * @param {string} text
 * @param {Iterable<string>} names
 * @returns {Map<string, string>}
 */
export function parseEnvFile(text, names) {
  const wanted = new Set(names);
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || !wanted.has(match[1])) continue;
    let value = match[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}
