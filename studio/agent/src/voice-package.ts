// Where the voice worker's package is, and the data of its models.

import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const VOICE_PACKAGE = join(fileURLToPath(new URL("../../../", import.meta.url)), "packages", "voice");
/** The folder of the voice worker's model data: its pinned checkpoints, and what each kind takes. */
export const VOICE_MODELS = join(VOICE_PACKAGE, "src", "qwen_tts_worker", "models");
