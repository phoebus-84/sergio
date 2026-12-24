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
step out and looks for the message quoted under it. If you change a step in the code,
change it here. The commands are run from the root of the repository, after `bun install`
and `npm run build`.

## How much it is

| The way in | Files | Lines |
|---|---|---|
| [A picture model at fal](#a-picture-model-at-fal) | 3 | 17 |
| [A ComfyUI workflow](#a-comfyui-workflow) | 3 | 23 |
| [A checkpoint of the local voice](#a-checkpoint-of-the-local-voice) | 3 | 12 |
| [A voice model of ElevenLabs](#a-voice-model-of-elevenlabs) | 2 | 2 |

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
`pva_comfyui_run` runs the workflow its call names, whatever is chosen.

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

- **A model at fal that makes anything but a picture from words.** The request of a clip, a
  sound or a 3D model is made by a tool written for it. The profile, the name and the kinds of
  work are the four steps above, with its own `operation`; the tool is an
  [integration](../contributing.md#adding-an-integration), as `integrations/wan/` is. Until
  there is one the model is listed and no tool can use it.
- **Another model of the ChatGPT plan.** `packages/codex-image/src/model-profiles.ts` has one
  entry, for the default: a second is a second entry, written whole.
- **A new task of World Labs Atlas.** Its request is typed in the package
  (`packages/worldlabs-atlas/src/`), and `location-tools.ts` sends it.
- **A local program that is not the voice worker, or a provider with no package.** The provider
  has a name in the contracts (`ModelProvider` in `model-profile.schema.json`, and `PLACE` in
  `model-choice.mjs`), a package that exports `modelProfiles`, a line in `model-list.ts` and
  one in `model-window.ts`, and a tool that asks it: see
  [Adding a capability](../contributing.md#adding-a-capability).
- **The word in `model-names.json`** is chosen by a person: a word too common would find
  models where there are none.
- **The line in `model-roles.json`** repeats what is computed, on purpose: it is what a
  reviewer reads.
