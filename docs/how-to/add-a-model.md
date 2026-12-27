# Adding a model

A model is declared in one place, and everything else is read from there: its price,
the kinds of work it can do, where it is offered. This page is the whole of what is
written by hand, for each way a model comes in.

**No model goes in without a reason to try it.** A new one is *on trial* in every
stage until a person has approved what it made there
([ADR-0102](../adr/0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md)): see
[From on trial to proven](#from-on-trial-to-proven). The words used here are in the
[domain language](../context.md).

A voice worker older than this page does not say which checkpoint it loaded: after this change
a voice worker must be updated and restarted, or its takes prove nothing.

A test does what this page says (`tools/test/add-a-model.test.mjs`): it reads the steps
below, follows them on a copy of the code with these made-up models, then leaves each
step out and looks for the message quoted under it. Where a way takes its other steps from another,
those are followed too, and left out there. If you change a step in the code,
change it here. The commands are run from the root of the repository, after `bun install`
and `npm run build`.

## How much it is

| The way in | Files | Lines |
|---|---|---|
| [A picture model at fal](#a-picture-model-at-fal) | 3 | 17 |
| [A clip at fal](#a-clip-at-fal) | 6 | 52 |
| [Music or a voice at fal](#music-or-a-voice-at-fal) | 6 | 50 |
| [A 3D model at fal](#a-3d-model-at-fal) | 6 | 50 |
| [A ComfyUI workflow](#a-comfyui-workflow) | 3 | 23 |
| [A checkpoint of the local voice](#a-checkpoint-of-the-local-voice) | 3 | 12 |
| [A voice model of ElevenLabs](#a-voice-model-of-elevenlabs) | 2 | 2 |
| [A model of the ChatGPT plan](#a-model-of-the-chatgpt-plan) | 3 | 3 |
| [A task of World Labs Atlas](#a-task-of-world-labs-atlas) | 9 | 90 |

The files that a command writes are not counted: the list of tools, the agent's `package.json`, `bun.lock`, `docs/map.md`.
Whatever the way, `npm run check` is run before pushing.
[A provider, or a local program](#a-provider-or-a-local-program) is a package, with a list of what it has.

A ComfyUI workflow of one library's own is one file, in the library, and none here.
What is more than this is in [What is not mechanical](#what-is-not-mechanical).

## A picture model at fal

For an endpoint that draws a still picture from words. Its page at fal says its
parameters and its price: copy them as they are there, with the day you read the price.

**Step 1. The profile.** In `packages/fal-media/src/profiles.ts`, above the line `Object.freeze(PROFILES);`, add:

```ts
export const paperLantern: EndpointProfile = registered({
  profileId: "acme/paper-lantern@v1",
  endpointId: "acme/paper-lantern",
  operation: "text-to-image",
  contractVersion: "v1",
  parameterSchema: [
    { name: "prompt", type: "string", required: true, description: "What the picture shows." },
    { name: "aspect_ratio", type: "enum", required: false, defaultValue: "16:9", enumValues: ["16:9", "1:1"], description: "The picture's shape." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The same seed draws the same picture again." },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: [{ kind: "image", aspects: { parameter: "aspect_ratio" } }],
  capabilities: { supportedAspectRatios: ["16:9", "1:1"], supportsSeed: true, supportsReferenceImages: false, maxReferenceImages: 0, supportsNegativePrompt: false, defaultImageSize: "16:9" },
  pricing: { rule: { per: "request", amount: 0.04 }, currency: "USD", source: { readOn: "2026-12-24", from: "https://fal.ai/models/acme/paper-lantern" } },
});
```

`inputs` says which parameters carry a text or a file, and what for; `outputs` what comes
back. The kinds of work it can do are worked out from those two. The shape, the seed and
the steps are sent under the names written here; one that offers a `resolution` of 2K is asked
for that, and for a PNG and one picture where it takes them.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/paper-lantern@v1": [
```

Without its `pricing`, `npm run build --workspace @av/fal-media` says:

```text
Property 'pricing' is missing
```

**Step 2. The build.** The rest of the studio reads the package as built. Run:

```bash
npm run build --workspace @av/fal-media
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/paper-lantern@v1": [
```

**Step 3. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

A word that is in its id: by it the checks see a model named where it should not be, in the
code or in a pipeline's stage. A model of a family that is there already needs none.

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
fal:acme/paper-lantern@v1
```

**Step 4. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "fal:acme/paper-lantern@v1": ["still-from-prompt"],
```

They are computed, and written here so that a person sees them in review. If the check
says another list than the one you expect, the profile's `inputs` or `outputs` are wrong.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "fal:acme/paper-lantern@v1": [
```

**Its price** is the rule in `pricing`: by `request`, `second`, `megapixel` or `token`, with
what changes it. By `megapixel` it also needs `size`, which says the parameter that sets the
size and the pixels behind each of its names ([ADR-0089](../adr/0089-a-fal-price-is-a-rule-in-the-models-profile.md)). The
estimate a person sees and what is reserved on the budget are both read from it.

## A clip at fal

For an endpoint that makes a clip, from words, from the picture it opens on, or from either.
A picture's request is made by the picture tools, whichever model draws; a clip's model has a
tool of its own, called after it. That tool is not written: `falWork` reads from the profile
what it takes, what it costs and what it says of its price, sends the files, and keeps the
clip beside its record. It looks at what came before it says it is made: an empty file, or one that is no clip, is
put nowhere, and the request is named, since it may be charged. Of two calls at once for one name, the second is refused.

**Step 1. The profile.** In `packages/fal-media/src/profiles.ts`, above the line `Object.freeze(PROFILES);`, add:

```ts
export const lanternClip: EndpointProfile = registered({
  profileId: "acme/lantern/clip@v1",
  endpointId: "acme/lantern/clip",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: [
    { name: "prompt", type: "string", required: true, description: "What happens, and how the camera moves." },
    { name: "image_url", type: "string", required: false, description: "The picture it opens on; without one it is made from the words alone." },
    { name: "duration", type: "integer", required: false, defaultValue: 5, min: 3, max: 10, description: "How long, in seconds." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The same seed makes the same clip again." },
  ],
  inputs: { prompt: { kind: "text" }, image_url: { kind: "image", role: "first-frame" } },
  outputs: [{ kind: "video", seconds: { parameter: "duration" } }],
  capabilities: { supportedAspectRatios: [], supportsSeed: true, supportsReferenceImages: true, maxReferenceImages: 1, supportsNegativePrompt: false, defaultImageSize: "auto" },
  pricing: { rule: { per: "second", amount: 0.06, seconds: { parameter: "duration" } }, currency: "USD", source: { readOn: "2026-12-24", from: "https://fal.ai/models/acme/lantern/clip" } },
});
```

An endpoint that takes only words has `text-to-video` for its `operation`, and no `image_url`;
one that must have the picture says it `required`. A picture it closes on is an input whose
role is `last-frame`. A parameter that ends in `_url` is a file, and the tool asks for it by its path:
`image_url` is `imagePath`.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/lantern/clip@v1": [
```

Without its `pricing`, `npm run build --workspace @av/fal-media` says:

```text
Property 'pricing' is missing
```

**Step 2. The build.** Run:

```bash
npm run build --workspace @av/fal-media
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/lantern/clip@v1": [
```

**Step 3. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
fal:acme/lantern/clip@v1
```

**Step 4. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "fal:acme/lantern/clip@v1": ["clip-from-prompt", "clip-from-first-frame"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "fal:acme/lantern/clip@v1": [
```

**Step 5. Its tool's package.** Make `integrations/lantern-clip/package.json`:

```json
{
  "name": "@integration/lantern-clip",
  "version": "0.1.0",
  "license": "AGPL-3.0-only",
  "private": true,
  "type": "module",
  "description": "Lantern through fal.ai: a clip from words, or from words and the picture it opens on.",
  "exports": { ".": "./src/index.ts" },
  "dependencies": { "@av/fal-media": "workspace:*", "@av/integration": "workspace:*" }
}
```

Left out, `npm run check:integrations` says:

```text
integrations/lantern-clip: it has its code in src/ and no package.json, so it is no integration
```

**Step 6. Its tool.** Make `integrations/lantern-clip/src/index.ts`:

```ts
import { falWork, lanternClip } from "@av/fal-media";
import { defineIntegration, type UnitToolCall } from "@av/integration";

const work = falWork(lanternClip, { capability: "video.generate", folder: "assets/video/lantern" });

export default defineIntegration({
  id: "lantern-clip",
  version: "0.1.0",
  keys: ["FAL_KEY"],
  tools: [{
    name: "pva_generate_lantern_clip",
    label: "Generate a Lantern Clip",
    description: `Make a clip with Lantern through fal.ai, from words or from the picture it opens on. Paid, on the unit's spend ledger: ${work.terms}. Check pva_budget_status first.`,
    unit: "budgeted",
    parameters: work.parameters,
    price: work.price,
    modelRoles: { asks: {
      "from the prompt": { role: "clip-from-prompt" },
      "from an opening picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } },
    } },
    execute: (params: Record<string, unknown>, call: UnitToolCall) => work.make(params.imagePath ? "from an opening picture" : "from the prompt", params, call),
  }],
});
```

`asks` says the kinds of work of step 4, each with the parameter that gives its file; `folder`
is where the clips go in the unit, under `assets/`: what is made elsewhere proves no model. The name begins `pva_`.

Left out, `npm run check:integrations` says:

```text
integrations/lantern-clip: its description could not be loaded
```

**Step 7. The list of tools.** Run:

```bash
npm run integrations:generate
```

It writes `studio/agent/src/integrations.generated.ts` and the agent's `package.json`.

Left out, `npm run check:integrations` says:

```text
studio/agent/src/integrations.generated.ts and studio/agent/package.json are stale: run `npm run integrations:generate`
```

**Step 8. The link.** Run:

```bash
bun install
```

It links the new package and writes `bun.lock`: commit it with the two of step 7.

Left out, `cd studio/agent && npx vitest run tests/model-words.test.ts` says:

```text
Cannot find package '@integration/lantern
```

**Step 9. What the agent is told it can call.** In `docs/running.md`, above the line ``- **An earlier result put back:** `pva_choose_generation`.``, add:

```md
- **Lantern:** `pva_generate_lantern_clip`: a clip from words, or from the picture it opens on.
```

Left out, `cd studio/agent && npx vitest run tests/extension.test.ts` says:

```text
say what each is for in docs/running.md, Tools the agent can call
pva_generate_lantern_clip
```

**Step 10. The code map.** Run:

```bash
npm run docs:generate
```

It writes the new package's line in `docs/map.md`, from its `description`: commit it too.

Left out, `npm run docs:check` says:

```text
docs/map.md is stale: run
```

The price in the description is the profile's (`work.terms`). A price known only by measuring
what is given, or after the call, stops `falWork`: that model's tool is written by hand, as
`avatar-tools.ts` is.

## Music or a voice at fal

For an endpoint that makes one sound file: music from words, or a text said by a voice.

**Step 1. The profile.** In `packages/fal-media/src/profiles.ts`, above the line `Object.freeze(PROFILES);`, add:

```ts
export const lanternSong: EndpointProfile = registered({
  profileId: "acme/lantern/song@v1",
  endpointId: "acme/lantern/song",
  operation: "text-to-audio",
  contractVersion: "v1",
  parameterSchema: [
    { name: "prompt", type: "string", required: true, description: "The music: its instruments, its mood, its pace." },
    { name: "duration", type: "integer", required: false, defaultValue: 30, min: 5, max: 180, description: "How long, in seconds." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The same seed makes the same music again." },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: [{ kind: "audio", role: "music", seconds: { parameter: "duration" } }],
  capabilities: { supportedAspectRatios: [], supportsSeed: true, supportsReferenceImages: false, maxReferenceImages: 0, supportsNegativePrompt: false, defaultImageSize: "auto" },
  pricing: { rule: { per: "request", amount: 0.02 }, currency: "USD", source: { readOn: "2026-12-24", from: "https://fal.ai/models/acme/lantern/song" } },
});
```

The answer is read as `audio` or `audio_file`. Look on the endpoint's page what it calls its file: one with
another name needs a line in `SoundProfileContract` (`packages/fal-media/src/contracts/v1.ts`).

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/lantern/song@v1": [
```

**Step 4. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "fal:acme/lantern/song@v1": ["music-from-words"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "fal:acme/lantern/song@v1": [
```

**Step 6. Its tool.** Make `integrations/lantern-song/src/index.ts`:

```ts
import { falWork, lanternSong } from "@av/fal-media";
import { defineIntegration, type UnitToolCall } from "@av/integration";

const work = falWork(lanternSong, { capability: "music.generate", folder: "assets/music" });

export default defineIntegration({
  id: "lantern-song",
  version: "0.1.0",
  keys: ["FAL_KEY"],
  tools: [{
    name: "pva_generate_lantern_song",
    label: "Generate Lantern Music",
    description: `Make music from words with Lantern through fal.ai. Paid, on the unit's spend ledger: ${work.terms}. Check pva_budget_status first.`,
    unit: "budgeted",
    parameters: work.parameters,
    price: work.price,
    modelRoles: { asks: {
      "from the prompt": { role: "music-from-words" },
    } },
    execute: (params: Record<string, unknown>, call: UnitToolCall) => work.make("from the prompt", params, call),
  }],
});
```

Left out, `npm run check:integrations` says:

```text
integrations/lantern-song: its description could not be loaded
```

The other steps are those of [A clip at fal](#a-clip-at-fal), with `acme/lantern/song` for `acme/lantern/clip`, `lantern-song` for `lantern-clip`, `pva_generate_lantern_song` for `pva_generate_lantern_clip`, `music from words` for `a clip from words, or from words and the picture it opens on`, `music from words` for `a clip from words, or from the picture it opens on`.

**`pva_music` does not list it.** That tool lists pieces written as code and what a ComfyUI workflow made. A song made this way
is a file of the unit with its record beside it, in `assets/music/`; the unit's journal, which `pva_journal` reads, says when it
was put there.

**A voice** is the same with another role: `speech` for the output's, `speech.synthesize` for the
capability, `speech-from-text` for the kind of work, and a folder such as `assets/voice`. What it says is
a file of the unit: `pva_register_take` makes it a take of the narration, and `pva_align_take`
times its words. `pva_synthesize_speech` speaks with its own providers alone.

**A sound effect** is no kind of work yet (`studio/contracts/src/model-roles.json` has speech and music): its
model would be listed as fit for nothing, and its tool could not say what it asks. The kind of
work comes first, and is a decision of the contracts.

## A 3D model at fal

For an endpoint that makes a 3D model from a picture.

**Step 1. The profile.** In `packages/fal-media/src/profiles.ts`, above the line `Object.freeze(PROFILES);`, add:

```ts
export const lanternModel: EndpointProfile = registered({
  profileId: "acme/lantern/model@v1",
  endpointId: "acme/lantern/model",
  operation: "image-to-3d",
  contractVersion: "v1",
  parameterSchema: [
    { name: "image_url", type: "string", required: true, description: "The picture: one subject, whole, on a plain ground." },
    { name: "texture", type: "enum", required: false, defaultValue: "standard", enumValues: ["none", "standard"], description: "Its textures; they set the price." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The same seed makes the same model again." },
  ],
  inputs: { image_url: { kind: "image", role: "source" } },
  outputs: [{ kind: "model3d", role: "model", formats: ["glb"] }, { kind: "image", role: "preview" }],
  capabilities: { supportedAspectRatios: [], supportsSeed: true, supportsReferenceImages: true, maxReferenceImages: 1, supportsNegativePrompt: false, defaultImageSize: "auto" },
  pricing: { rule: { per: "request", amount: { parameter: "texture", amounts: { none: 0.1, standard: 0.2 } } }, currency: "USD", source: { readOn: "2026-12-24", from: "https://fal.ai/models/acme/lantern/model" } },
});
```

The answer is read as `model_mesh`, with `rendered_image` for the preview when there is one: an
endpoint with other names needs its lines in `ModelProfileContract`.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "fal:acme/lantern/model@v1": [
```

**Step 4. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "fal:acme/lantern/model@v1": ["model-from-picture"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "fal:acme/lantern/model@v1": [
```

**Step 6. Its tool.** Make `integrations/lantern-model/src/index.ts`:

```ts
import { falWork, lanternModel } from "@av/fal-media";
import { defineIntegration, type UnitToolCall } from "@av/integration";

const work = falWork(lanternModel, { capability: "model.generate", folder: "assets/models" });

export default defineIntegration({
  id: "lantern-model",
  version: "0.1.0",
  keys: ["FAL_KEY"],
  tools: [{
    name: "pva_generate_lantern_model",
    label: "Generate a Lantern 3D Model",
    description: `Make a 3D model from a picture with Lantern through fal.ai. It has no skeleton. Paid, on the unit's spend ledger: ${work.terms}. Check pva_budget_status first.`,
    unit: "budgeted",
    parameters: work.parameters,
    price: work.price,
    modelRoles: { asks: {
      "from a picture": { role: "model-from-picture", files: { imagePath: "source" } },
    } },
    execute: (params: Record<string, unknown>, call: UnitToolCall) => work.make("from a picture", params, call),
  }],
});
```

Left out, `npm run check:integrations` says:

```text
integrations/lantern-model: its description could not be loaded
```

The other steps are those of [A clip at fal](#a-clip-at-fal), with `acme/lantern/model` for `acme/lantern/clip`, `lantern-model` for `lantern-clip`, `pva_generate_lantern_model` for `pva_generate_lantern_clip`, `a 3D model from a picture` for `a clip from words, or from words and the picture it opens on`, `a 3D model from a picture` for `a clip from words, or from the picture it opens on`.

`pva_generate_model` stays the tool of the model it was written for: it also counts what the file holds and says when it
is heavy, which `falWork` does not. **A rig or a motion** is not this way: what comes back is
read joint by joint in `rig-tools.ts` and `motion-tools.ts`, and another model there is written there.

## A ComfyUI workflow

A workflow runs on the operator's own server, and its price is the machine's time. For one
library alone, put the file of step 1 in its `.render/comfyui/workflows/`, or in a channel's
or a film's `comfyui/workflows/`: that is all, and the steps below are not for you. For
everybody, it is part of the studio:

**Step 1. The workflow.** Make `packages/comfyui/workflows/lantern-local.json`:

```json
{
  "description": "A still picture from words, by Lantern.",
  "kind": "image",
  "inputs": {
    "prompt": { "type": "text", "description": "What the picture shows" },
    "seed": { "type": "seed" },
    "checkpoint": { "type": "model", "default": "lantern.safetensors" }
  },
  "outputs": { "7": "image" },
  "requires": { "models": [
    { "node": "1", "input": "ckpt_name", "folder": "checkpoints", "source": "Hugging Face acme/lantern", "url": "https://huggingface.co/acme/lantern/resolve/main/lantern.safetensors", "sha256": "0000000000000000000000000000000000000000000000000000000000000000" }
  ] },
  "prompt": {
    "1": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "{{checkpoint}}" } },
    "2": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{prompt}}", "clip": ["1", 1] } },
    "3": { "class_type": "EmptyLatentImage", "inputs": { "width": 1024, "height": 1024, "batch_size": 1 } },
    "4": { "class_type": "KSampler", "inputs": { "seed": "{{seed}}", "steps": 8, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1, "model": ["1", 0], "positive": ["2", 0], "negative": ["2", 0], "latent_image": ["3", 0] } },
    "5": { "class_type": "VAEDecode", "inputs": { "samples": ["4", 0], "vae": ["1", 2] } },
    "7": { "class_type": "SaveImage", "inputs": { "images": ["5", 0], "filename_prefix": "{{outputPrefix}}" } }
  }
}
```

`prompt` is the graph as ComfyUI exports it in API format, with an input's
name between double braces where a call gives the value; `sha256` is the file's own. The skill `comfyui-workflows` says how to make one. Write
`verifiedOn` once it has run on a real server, and not before.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "comfyui:lantern-local": [
```

Without its `requires`, `cd packages/comfyui && npx vitest run test/workflows.test.ts` says:

```text
inputs.checkpoint is a model, and no requires.models entry reads it
```

**Step 2. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
comfyui:lantern-local
```

**Step 3. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "comfyui:lantern-local": ["still-from-prompt"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "comfyui:lantern-local": [
```

**Its price and its time.** A run on the operator's own server costs nothing on the ledger. On a
rented machine it costs the time that machine is held: `rented` in the same file is the first guess
(`"rented": { "secondsPerRun": 40, "gpuMemoryGb": 16 }`), and once a run was measured there the
measure is used instead. What a call may set is in `inputs`, under the names it gives them. A
workflow of a clip (`"kind": "video"`), of music or of an edited picture is added by the same three
steps, and `pva_comfyui_run` runs it.

## A checkpoint of the local voice

The voice worker is the one local program that has models. It holds one checkpoint of each
size and kind on each of its two backends, so a new checkpoint takes the place of another,
and what was proven of the other is not proven of it.

**Step 1. The catalogue.** In `packages/voice/src/qwen_tts_worker/models/torch-catalog.json`, in the entry whose `size` is `0.6B` and `profile` is `custom_voice`, write:

```json
{
  "repository": "acme/Lantern-Voice",
  "revision": "0123456789abcdef0123456789abcdef01234567",
  "expected_disk_bytes": 2600000000,
  "verified_files": [
    { "path": "model.safetensors", "size_bytes": 1811626576, "sha256": "1111111111111111111111111111111111111111111111111111111111111111" },
    { "path": "config.json", "size_bytes": 4908, "sha256": "2222222222222222222222222222222222222222222222222222222222222222" },
    { "path": "speech_tokenizer/model.safetensors", "size_bytes": 682293092, "sha256": "3333333333333333333333333333333333333333333333333333333333333333" }
  ]
}
```

The revision is the repository's commit, and the hashes are the files' own: the installer
refuses others, and by them a take's record says which checkpoint spoke. What a checkpoint of its kind takes is in
`model-profiles.json` beside it, and is not written again. `mlx-catalog.json` is the same for
Apple Silicon, with one more file to change:
`packages/voice/tests/fixtures/mlx-catalog-before.json`. The `1.7B` voice of this file is what
a rented machine speaks with: `studio/agent/tests/qwen-rented.test.ts` has its name and
revision written, to be changed with it.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "local:acme/Lantern-Voice": [
```

**Step 2. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
local:acme/Lantern-Voice
```

**Step 3. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, in place of the line of the checkpoint it replaces, write:

```json
  "local:acme/Lantern-Voice": ["speech-from-text"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "local:acme/Lantern-Voice": [
```

Its price is nothing on your own machine, and on a rented one the time that machine is held.
A unit does not choose a checkpoint: it chooses the worker, `local:worker`, which speaks with
the one it holds and says which it was, by its files. That one is then proven.

**Install it, and have it speak.** Update the worker and restart it: it reads the catalogue
when it starts, and one that does not say what it loaded proves nothing. The new checkpoint
goes in the folder of the one it replaces, and the worker speaks with whatever is there. Until it is installed over the other
(`python -m qwen_tts_worker.cli 0.6B --profile custom_voice --replace`), a take is recorded as
of files that are not the catalogue's: the answer says so, and approving it proves nothing.

A line in one of the model's own voices is spoken by the `1.7B` one, unless the worker is told
another folder. This example is the `0.6B`, so the worker is started with it, from the folder
that holds `models/` (`QTW_MODELS_DIR`, when it is set, is that folder instead):

```bash
QTW_MODEL_PATH=models/qwen3-tts-0.6b-customvoice-torch qwen-tts-worker
```

A checkpoint that takes the place of the `1.7B` needs no `QTW_MODEL_PATH`.

## A voice model of ElevenLabs

Its package has a list of the models a line may be spoken with. What each takes, and what
comes back, is the same.

**Step 1. The model.** In `packages/elevenlabs/src/profiles.ts`, below the line `export const OTHER_SPEECH_MODELS: Readonly<Record<string, OtherSpeechModel>> = Object.freeze({`, add:

```ts
  eleven_lantern: { usdPerThousandCharacters: 0.15, description: "Lantern: faster, for long texts." },
```

The name is ElevenLabs' own; the price is what your plan pays, and errs on the dear side.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "elevenlabs:eleven_lantern": [
```

**Step 2. The build.** Run:

```bash
npm run build --workspace @av/elevenlabs
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "elevenlabs:eleven_lantern": [
```

**Step 3. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "elevenlabs:eleven_lantern": ["speech-from-text"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "elevenlabs:eleven_lantern": [
```

It needs no word in `model-names.json`: every name that begins `eleven_` is known.

## A model of the ChatGPT plan

For another model that the plan lets direct a drawing. It takes and makes what the default one
does; the picture tools ask it when a unit or a call names it.

**Step 1. The model.** In `packages/codex-image/src/model-profiles.ts`, above the line `});`, add:

```ts
  "gpt-lantern": "Lantern: a picture drawn, or changed, through a ChatGPT plan, faster.",
```

The name is the plan's own. A plan does not list what it has: whether yours takes it is known by asking it.

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "codex:gpt-lantern": [
```

**Step 2. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
codex:gpt-lantern
```

**Step 3. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "codex:gpt-lantern": ["still-from-prompt", "still-from-references"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "codex:gpt-lantern": [
```

Its price is the plan's: a call is recorded at zero.

## A task of World Labs Atlas

For a task whose price Atlas publishes. The task is typed in the package, and its tool sends it:
a request of Atlas is not described by its parameters alone, so the tool is written. One whose
price is only on the account's rate card belongs in `location-tools.ts`, which reads the
operator's: an integration is not handed it.

**Step 1. The task.** In `packages/worldlabs-atlas/src/types.ts`, below the line `export const ATLAS_TASKS = [`, add:

```ts
  "atlasLantern",
```

Left out, `npm run build --workspace @av/worldlabs-atlas` says:

```text
"atlasLantern"' is not assignable to type
```

**Step 2. The name of its price.** In `packages/worldlabs-atlas/src/pricing.ts`, below the line `export const PRICE_KEYS = [`, add:

```ts
  "atlasLantern",
```

Left out, `npm run build --workspace @av/worldlabs-atlas` says:

```text
'atlasLantern' does not exist in type
```

**Step 3. Its price.** In `packages/worldlabs-atlas/src/pricing.ts`, below the line `export const PUBLISHED_CREDITS: Readonly<Partial<Record<PriceKey, number>>> = {`, add:

```ts
  // "40 credits a picture." (Lantern, 2026-12-24)
  atlasLantern: 40,
```

In credits, with the sentence that says it, its page and the day.

Left out, `cd studio/agent && npx vitest run tests/model-roles.test.ts` says:

```text
Atlas publishes no price for a sketch
```

**Step 4. The profile.** In `packages/worldlabs-atlas/src/model-profiles.ts`, below the line `const TASKS: Readonly<Record<Exclude<PriceKey, "atlasChisel">, Task>> = {`, add:

```ts
  atlasLantern: {
    task: "atlasLantern",
    description: "A sketch of a place, from words.",
    inputs: [{ ...PROMPT, required: true }],
    outputs: [{ kind: "image" }],
    properties: { ...SEED },
  },
```

Left out, `npm run build --workspace @av/worldlabs-atlas` says:

```text
Property 'atlasLantern' is missing in type
```

**Step 5. What its request may hold.** In `packages/worldlabs-atlas/src/fake-provider.ts`, below the line `const REQUEST_FIELDS: Readonly<Record<AtlasTask, readonly string[]>> = {`, add:

```ts
  atlasLantern: [...COMMON, "prompt", "seed"],
```

The made-up Atlas of the tests refuses any other field, as the real one does.

Left out, `npm run build --workspace @av/worldlabs-atlas` says:

```text
Property 'atlasLantern' is missing in type
```

**Step 6. The build.** Run:

```bash
npm run build --workspace @av/worldlabs-atlas
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
-   "atlas:atlasLantern": [
```

**Step 7. What it is called.** In `studio/pipelines/lint/model-names.json`, below the line `"names": [`, add:

```json
    "lantern",
```

Left out, `cd studio/agent && npx vitest run tests/model-names.test.ts` says:

```text
add how these are called to NAMES
atlas:atlasLantern
```

**Step 8. The kinds of work it fits.** In `studio/agent/tests/fixtures/model-roles.json`, below the line `{`, add:

```json
  "atlas:atlasLantern": ["still-from-prompt"],
```

Left out, `cd studio/agent && npx vitest run tests/model-roles-table.test.ts` says:

```text
put what changed in tests/fixtures/model-roles.json, once it is meant
+   "atlas:atlasLantern": [
```

**Step 9. Its tool's package.** Make `integrations/lantern-sketch/package.json`:

```json
{
  "name": "@integration/lantern-sketch",
  "version": "0.1.0",
  "license": "AGPL-3.0-only",
  "private": true,
  "type": "module",
  "description": "Lantern of World Labs Atlas: a sketch of a place, from words.",
  "exports": { ".": "./src/index.ts" },
  "dependencies": { "@av/worldlabs-atlas": "workspace:*", "@av/integration": "workspace:*" }
}
```

Left out, `npm run check:integrations` says:

```text
integrations/lantern-sketch: it has its code in src/ and no package.json, so it is no integration
```

**Step 10. Its tool.** Make `integrations/lantern-sketch/src/index.ts`:

```ts
import { existsSync } from "node:fs";
import { AtlasHttpError, AtlasValidationError, createAtlasClient, estimate, sha256 } from "@av/worldlabs-atlas";
import { defineIntegration, type PriceRequest, type UnitToolCall } from "@av/integration";

const TASK = "atlasLantern";
interface Params { name: string; prompt: string; seed?: number }

function price(): PriceRequest {
  const { priced, usd } = estimate(TASK);
  if (!priced) throw new Error("Atlas publishes no price for a sketch");
  return { capability: "image.generate", provider: "atlas", model: TASK, estimate: { amount: usd, currency: "USD" } };
}

export default defineIntegration({
  id: "lantern-sketch",
  version: "0.1.0",
  keys: ["WLT_API_KEY"],
  tools: [{
    name: "pva_generate_lantern_sketch",
    label: "Generate a Lantern Sketch",
    description: "Sketch a place from words with World Labs Atlas. Paid, on the unit's spend ledger: pva_estimate_cost says how much. Check pva_budget_status first.",
    unit: "budgeted",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$", description: "The picture's name, in assets/images/" },
        prompt: { type: "string", description: "The place" },
        seed: { type: "integer", description: "The same seed draws the same sketch again" },
      },
      required: ["name", "prompt"],
    },
    price,
    modelRoles: { asks: { "from the prompt": { role: "still-from-prompt" } } },
    execute({ name, prompt, seed }: Params, { signal, unit, services }: UnitToolCall) {
      const [picture, record] = [`assets/images/${name}.png`, `assets/images/${name}.provenance.json`];
      // The name is held before anything is paid: of two calls at once for it, one is made.
      return services.files.alone(record, async () => {
        if (existsSync(await services.paths.inside(record))) throw new Error(`${name} already exists: pick another name`);
        const binding = services.models.own("from the prompt", `atlas:${TASK}`);
        const client = createAtlasClient({ env: { WLT_API_KEY: await services.keys.get("WLT_API_KEY") } });
        const body = { prompt, ...(seed === undefined ? {} : { seed }) };
        const idempotencyKey = sha256(JSON.stringify([unit.label, name, body]));
        let reserveId = "";
        const made = await services.money.paid({ ...price(), purpose: `sketch ${name}`, binding }, async (spend) => {
          reserveId = spend.reserveId;
          spend.sending();
          try {
            const run = await client.run(TASK, body, { idempotencyKey, ...(signal ? { signal } : {}) });
            return { value: run, providerRequestId: run.operation.id };
          } catch (e) {
            // Turned away before it was accepted: nothing ran.
            if (e instanceof AtlasValidationError || (e instanceof AtlasHttpError && e.notAccepted && client.tasksSubmitted === 0)) spend.refused();
            throw e;
          }
        });
        const url = made.files.find((file) => file.kind === "image")?.url;
        const content = url ? await services.money.fetch(url, signal) : Buffer.alloc(0);
        if (!content.subarray(1, 4).equals(Buffer.from("PNG"))) throw new Error(`What came is no picture, and may be charged: Atlas's operation ${made.operation.id}`);
        const said = { version: 1, provider: "atlas", binding, reserveId, requestId: made.operation.id, ...body, estimatedCost: price().estimate, outputSha256: sha256(content), completedAt: new Date().toISOString() };
        await services.files.put([{ path: picture, content }, { path: record, content: JSON.stringify(said, null, 2) }]);
        return { content: [{ type: "text" as const, text: `✅ ${picture}` }], details: { outputPath: picture } };
      });
    },
  }],
});
```

The record is what proves the model: it needs the `binding`, the `reserveId`, the hash of what was
made and when. A task that takes pictures sends them first, with `client.uploadFile`, and names them by what that answers.

Left out, `npm run check:integrations` says:

```text
integrations/lantern-sketch: its description could not be loaded
```

**Step 11. The list of tools.** Run:

```bash
npm run integrations:generate
```

Left out, `npm run check:integrations` says:

```text
studio/agent/src/integrations.generated.ts and studio/agent/package.json are stale: run `npm run integrations:generate`
```

**Step 12. The link.** Run:

```bash
bun install
```

Left out, `cd studio/agent && npx vitest run tests/model-words.test.ts` says:

```text
Cannot find package '@integration/lantern
```

**Step 13. What the agent is told it can call.** In `docs/running.md`, above the line ``- **An earlier result put back:** `pva_choose_generation`.``, add:

```md
- **Lantern:** `pva_generate_lantern_sketch`: a sketch of a place from words.
```

Left out, `cd studio/agent && npx vitest run tests/extension.test.ts` says:

```text
say what each is for in docs/running.md, Tools the agent can call
pva_generate_lantern_sketch
```

**Step 14. The code map.** Run:

```bash
npm run docs:generate
```

It writes the new package's line in `docs/map.md`, from its `description`: commit it too.

Left out, `npm run docs:check` says:

```text
docs/map.md is stale: run
```

## A provider, or a local program

It is a package of its own, and no page can count its lines. What it has is the same for each of
them, and `tools/test/provider-packages.test.mjs` looks for every row in every provider there is:
one that lacks something fails there, by the provider's name and the row's.

| What | Where |
|---|---|
| A name | `ModelProvider` in `studio/contracts/schemas/v1alpha1/model-profile.schema.json`, then `npm run bindings:generate --workspace @studio/contracts` |
| A place where its models run | `PLACE` in `studio/contracts/src/model-choice.mjs` |
| A package | `packages/<name>/package.json`, named `@av/<name>`, in the root `workspaces` and in the `components` of `compose.config.json`, `"standalone": true` |
| Its models, in the one shape | `src/model-profiles.ts`, whose `modelProfiles` its `index.ts` exports: what each takes and makes, its price with the day it was read, where it runs |
| A test of them | `test/model-profiles.test.ts` |
| A page of its own | `README.md` |
| A boundary | nothing of `studio/` is imported (`npm run check:boundaries`) |
| Its line in the list | an import and a line in `gatherModels`, `studio/agent/src/model-list.ts` |
| Whether it can be used here | its line in `hereNow`, `studio/agent/src/model-window.ts`: a key that is set, or what has to be asked |
| Who asks it | a tool that says its `modelRoles` or its `ToolRoles`, and `MODEL_PACKAGES` in `studio/agent/tests/asking-tools.ts`, by which a tool that asks it and does not say so is found |

A package that is not TypeScript, as the voice worker is, exports files instead: its
catalogue and its `model-profiles.json`, which `model-list.ts` reads, and its tests are Python's.
Beyond the rows, by hand: its client, with a made-up provider for its tests, its errors, the key it reads from the
environment and what `pva_capability_status` says of it. See
[Adding a capability](../contributing.md#adding-a-capability).

## How it reaches a stage

Nothing has to be added to a pipeline. A stage says which kinds of work it asks
(`asks: [still-from-prompt]`), and every model that fits is offered for them. Which one does
the work is chosen by a person, for a channel, a series, a film or one unit, in its
`pipeline.yaml`:

```yaml
models:
  still-from-prompt: fal:acme/paper-lantern@v1
```

`pva_list_models { role, pipeline, stage, channel, series, episode }` shows it, on trial or
proven, and which tools follow the choice; `pva_estimate_cost` what a call of it would cost.
`pva_comfyui_run` runs the workflow its call names, whatever is chosen, and a tool that is one
model's own (a clip's, a sound's, a 3D model's above) uses that one.

An episode and a film's shot are the same here: a tool made as above works in either, and names it by
`channel`, `series` and `episode`.

**Where a pipeline names a model.** A model is tried in a specific pipeline before it is offered. The
places that name one, nearest first, are the `models` of a unit's `pipeline.yaml` (an
episode's, else its series', else its channel's; a shot's, its scene's, the film's), the `models` of a
pipeline's manifest (`studio/pipelines/pipelines/<pipeline>.yaml`, or the library's own), and
`model-defaults.json`. To try one, name it in the `pipeline.yaml` of one series or one episode. A stage names none, only the
work it `asks`; and a film's or a scene's `approach` says where pictures and sound come from (generated,
drawn, filmed), and never by which model.

The studio's own default, in `studio/pipelines/model-defaults.json`, is what every unit
that chose nothing gets, and a pipeline can say its own in `models`. Neither is part of
adding a model: change one only for a model that is proven there. Three mistakes, and what is
said of them:

**An id that is not there.** In `studio/pipelines/model-defaults.json`, write `fal:acme/paper-lantern@v2` for `still-from-prompt`. Then `npm run check:pipelines` says:

```text
model-defaults.json says fal:acme/paper-lantern@v2 for still-from-prompt, and there is no such model
```

**A model of other work.** In `studio/pipelines/model-defaults.json`, write `fal:acme/paper-lantern@v1` for `clip-from-prompt`. Then `npm run check:pipelines` says:

```text
model-defaults.json says fal:acme/paper-lantern@v1 for clip-from-prompt, and it does other work: it does not make a video
```

**A model named in a stage's words.** In `studio/pipelines/pipelines/series-production.yaml`, write `Pictures by Lantern` for `Pictures`. Then `npm run check:pipelines` says:

```text
names a model ("Lantern"): say the kind of work in asks, and the model, when this pipeline has one of its own, in models
```

## From on trial to proven

1. A person chooses the model for a unit, or runs it from the application.
2. It makes something in a stage that asks for that work, and the unit's journal says what
   it cost.
3. The person approves the stage's result. The answer says which model that proved, or
   which link of the evidence is missing; the library keeps the pairing in `.pairings/`.

An approval by the agent proves nothing, and neither does a call made only to try. Only a
stage that a person accepts can prove a model: [ADR-0102](../adr/0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md)
has the list, and says why a shot's clips and a score cannot yet. Being on trial stops nobody
today.

What one library has proven can ship with Sergio, for a model that is part of it
(`vpr pairing list`, then `vpr pairing ship <id>`: [Running the agent](../running.md)).
`npm run check:pipelines` holds that list to the models and the stages there are. A new
revision of a model, or a change to the stage, is on trial again.

## What is not mechanical

- **A tool that a person can run from the application.** The steps above give a tool to the agent. That a person may
  run it too is decided apart, once its code was read: a line in `studio/agent/mcp/operator-tools.ts` says why, one in
  `made-assets.json` beside it says where it puts what it makes and which parameters are its name and its text, and
  `studio/agent/tests/kept-outputs.test.ts` has its case. Until then its prompt is in the record beside what it made, and
  not in the unit's `prompts/`.
- **What the producer has to know to choose it**: a line in its skill, when a model is worth asking for.
- **A model at fal whose price turns on what is measured, a rig, a motion**: each has a tool written for it.
- **A provider or a local program**: the table above is what is held, and not how it is written.
- **The word in `model-names.json`** is chosen by a person: a word too common would find
  models where there are none.
- **The line in `model-roles.json`** repeats what is computed, on purpose: it is what a
  reviewer reads.

## What no test says

- A voice worker's `verified` is believed: a worker on another machine is trusted for what it says it loaded.
- The commands that install and start a voice checkpoint were not run with real weights.
- The live voice job (*Official Qwen CPU*) runs only by hand or by a label.
- Nothing above asks a provider: that an endpoint is there, takes these parameters and costs this is what its
  page said on the day that was read. The first real call is what tries it.
- `bun install` is not run by the test, which has no network: it makes the link that the install makes.
