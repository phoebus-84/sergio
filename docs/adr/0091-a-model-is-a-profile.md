# ADR-0091: A model is a profile, in one shape whoever runs it

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0015](0015-stages-request-capabilities-not-providers.md) (a
stage asks for a capability, and the provider is bound explicitly),
[ADR-0055](0055-comfyui-is-a-generic-local-generation-backend.md) (a workflow
declares what it takes, makes and requires),
[ADR-0074](0074-an-integration-describes-itself-and-is-handed-the-studios-services.md)
(a package knows nothing of the studio) and
[ADR-0089](0089-a-fal-price-is-a-rule-in-the-models-profile.md) (a price is
data in the profile). Supersedes nothing.

## Context

Sergio makes media through six providers: fal, ComfyUI, a ChatGPT plan, the
local voice, ElevenLabs and World Labs Atlas. Each package says what its models
are in its own way. A ComfyUI workflow says what it takes, what it makes, which
files it needs and when it last ran. A fal profile says its parameters and its
price, and not what comes out. The speech workflows say what they save and not
what they take. The rest were constants.

So nothing could answer "which models make a clip from a first frame", and
adding a model meant finding every place that names one: 47 files do, 327
times.

Adding a model is to become mechanical, and a model is never to be used in a
pipeline it was not tried in. Three layers do that:

1. **Profile**: what a model is. What it takes and makes, what it costs, where
   it runs. This record.
2. **Role**: what a stage needs, as a shape a profile satisfies or does not:
   [ADR-0092](0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md).
3. **Proven pairing**: this profile, in this pipeline's stage, was tried, and
   here is the evidence. Next, and then the how-to.

This record decides the first and only names the others.

## Decision

**One shape, `ModelProfile`** (`model-profile.schema.json` in
`@studio/contracts`):

| Field | What it says |
|---|---|
| `id`, `provider`, `runs` | The provider and its own name for the declaration; the endpoint, workflow, checkpoint or model that is run, its version, and, of a workflow, whose it is and whose it hides |
| `inputs` | Each text or medium it takes: its kind, whether it is required, its role where the declaration has one (first frame, voice sample…), and its limits: how many, how long, which shape, which files |
| `outputs` | Each thing it makes: its kind, how many, how long, the sizes, shapes and files it can come in |
| `parameters` | The rest of what it can be told, as a JSON Schema. A name is an input or a parameter, never both |
| `price` | A rule (ADR-0089), a rate, a machine's time, the operator's plan, or not known, with why |
| `where` | The cloud, this machine, the operator's server, a rented one; the files with their hashes, node packs and Python packages it needs there |
| `verifiedOn`, `deprecation` | When it last ran well for real, where the declaration says it; what takes its place |

A field no declaration fills is not in the schema. There is none for a depth or
3D pass, because no model declared here takes one, and none for foley.

**A package declares in its own file and exports profiles.** It has no type of
the studio's and no copy of one: it returns plain values, and
`studio/agent/src/model-profiles.ts`, which gathers them, assigns them to the
contract's type. A field of the wrong type fails the studio's
typecheck once the package is rebuilt; a field the shape has not is not seen by
the compiler, and `model-profiles.test.ts`, which holds every value to the
schema, catches it. A limit is written once: a
fal output names the parameter that holds it, and `defineProfile` refuses an
input or a limit that names no parameter, and a file parameter nobody declared.

**One read.** `pva_list_models` and `GET /api/models` answer the same
`ModelList` from the same function, narrowed by provider, by what goes in and by
what comes out. With a channel or a film named, its own ComfyUI workflows are
in it and hide the library's and the built-in ones, as in
`pva_comfyui_workflows`. A declaration that cannot be used is in `unusable`
with why. The read asks no provider and writes nothing.

**It knows no kind of unit.** A profile and the list are the same for a series'
episode and for a film's shot: neither has a field for a unit, a stage or a
pipeline, and the schema refuses one. The project's slug only says which folder
of workflows to add.

**A model is named where it is declared.** A test reads the strings of every
workspace's code, of `tools/` and `bin/`, Python among them, outside the
declarations, and holds each file to the names it has today and how many times
(`studio/agent/tests/fixtures/model-names-debt.json`). A new name fails, one in
another's place fails, and one taken away asks for the debt to shrink. The next
layers bring it to zero. An id is known by a model's name or by the shape of
fal's ids, so one of neither is not seen. Skills are prose, and data files
declare or choose: neither is read.

### What is not in the list

- **fal's deprecated example**, an endpoint that does not exist.
- **Codex's metered transport**, which the studio does not use and whose price
  nobody wrote.
- **`atlasChisel`**, which its package names and prices, with no typed request.
- **The voice worker's alignment model**, a setting of the worker and not an
  entry of its catalogues.

### Left

- **An instruction's length is held by this machine's worker only**, and the
  profile says so (`limitsAt`). A recording to clone (3–30 seconds), its words
  and the text were too, until the batch on a rented GPU was held to the same
  data before it rents (#326).
- **`fal-ai/flux/fill` stays in the registry** though fal answered that it does
  not exist (ADR-0089). The list says it (`notFound`); no call is refused for it.
- **A workflow linked to a file outside the library** is not read for this list,
  as the files' routes do not read one. `pva_comfyui_workflows` and
  `pva_comfyui_run` read it as before.
- **A workflow's own check did not hold an input's `min` and `max` to be
  numbers** (`checkWorkflow` in `@av/comfyui`), so a workflow of the operator's
  could pass it and break the shape. It does since #325, and refuses such a
  workflow as the list does (`unusable`).

## Risks

- **"Satisfies a role" from types alone is too loose.** Two models that both
  take a first frame and make a clip are not two answers to one shot. That is
  what the proven pairings are for: a role filters, and only a pairing says
  that a model may be used.
- **One shape could change what a tool does.** It does not here: no tool reads
  a profile's new fields yet. The parameters fal is sent, their fingerprints and
  every price are what they were.
- **A declaration can be wrong.** Only a run says that a model works;
  `verifiedOn` is absent where nobody recorded one, as in every fal profile.

## Alternatives considered

- **A package that holds the shared type.** Six packages would depend on it to
  say what the compiler already checks in the one place that gathers them.
- **Deriving the inputs from the parameters' names.** `image_url` is a first
  frame for one endpoint and a person's face for another.
- **One file with every model.** The declaration would leave the code that
  sends the request, and the two would part.

## Consequences

- `pva_comfyui_workflows` and `pva_comfyui_run` read workflows through the same
  code, and changed in one way: a file beside them that is a folder, a link to
  nothing or a declaration of the wrong kind no longer stops the list or the run
  of a good one. It is listed as unusable, and a file that is not JSON is said so
  without the parser's words, which quoted it. The graphs they queue are the same.
- The voice package is Python, so what it exports is JSON: the MLX catalogue,
  moved beside the PyTorch one with the same values, and `model-profiles.json`,
  which says what each kind of checkpoint takes. The worker and the studio read
  the same files.
- A new fal endpoint says what goes in and comes out, or it is not defined.
- A window can draw what can be generated without knowing a provider.
- That a model is listed does not say that its key, its server or its files are
  there: `pva_capability_status` does.
