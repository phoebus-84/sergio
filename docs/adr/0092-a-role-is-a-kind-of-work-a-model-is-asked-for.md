# ADR-0092: A role is a kind of work a model is asked for, and whether a model fits it is computed

## Status

Proposed; accepted when the change that implements it is merged.
The second layer of [ADR-0091](0091-a-model-is-a-profile.md), its first half: the
role exists and is computed. Which model does it is chosen by
[ADR-0096](0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded.md). Refines
[ADR-0015](0015-stages-request-capabilities-not-providers.md)'s capabilities.
Supersedes nothing.

## Context

A profile says what a model takes and makes. A tool still names its model, so
nothing says what the tool wants: that the clip tool needs a clip from a first
frame, and that five models take one. A capability is too wide to say it:
`video.generate` is a clip from words, from one picture, from two, or a face that
speaks, and no model does all four.

## Decision

**A role is a named kind of work, typed.** It has the capability it refines, what
it gives a model (kinds, each with what it is for, and whether it is always
given) and what it must have from it. The roles are data, declared once in
`studio/contracts/src/model-roles.json`, held to `ModelRole` in
`model-profile.schema.json`.

**A role is declared only when a tool asks for that work today.** There are 21:

| Capability | Roles |
|---|---|
| `image.generate` | `still-from-prompt`, `still-from-references` |
| `image.edit` | `picture-edited` |
| `video.generate` | `clip-from-prompt`, `clip-from-first-frame`, `clip-between-frames`, `picture-that-speaks` |
| `speech.synthesize` | `speech-from-text`, `speech-like-a-sample`, `speech-like-a-transcribed-sample`, `speech-in-a-described-voice` |
| `speech.align` | `words-timed` |
| `speech.isolate` | `voice-isolated` |
| `music.generate` | `music-from-words` |
| `model.generate` | `model-from-picture` |
| `rig.create` | `rig-for-a-model` |
| `motion.generate` | `motion-from-words` |
| `world.reconstruct` | `place-posed`, `place-as-splat` |
| `world.mesh` | `place-as-mesh` |
| `world.render` | `place-seen` |

Two capabilities are new, since the work was there and had no name:
`music.generate` and `speech.isolate`. No provider is bound to them and no
pipeline asks for them.

**Each tool that asks a model says for which role, beside itself**, once for each
time it does (`ToolRoles`; an integration's tool in its description, as
`modelRoles`): the role, which of its parameters names each file it gives and for
what use, and where the rest comes from when no parameter names it.
`studio/agent/src/tool-roles.ts` gathers them.

**Whether a model fits is computed** by one pure function, `satisfies(profile,
role)` in `model-roles.mjs`, from the two declarations. No list of which model
does what is kept by hand. It answers yes, or no with the reasons:

- What the work always gives, the model must take, for the same use. A picture
  nobody says the use of is not a first frame.
- What the model cannot be called without, the work must always give: one for each
  input it needs, lists too.
- A text, or a medium, that the model may do without and says no use of is not the
  one the work is about: it may be what to avoid.
- What the work must have, the model must make, and it may make more.

**What a role may give is optional for the model too.** One that has no place for
it fits, and the answer says what it goes `without`. One that *needs* what the
role only may give does not fit: the call could come without it. That is why
speech like a recording is two roles, with the recording's words and with or
without them: the local voice cannot learn from a recording whose words are not
given.

**Of the limits, only one counts: how many are always given at once.** A role that
always gives two pictures is not done by a model that takes one, and a model that
needs two frames does not do work that may give one. How long, how large, which
shape, which files and the most a list holds are of one call's material: they are
checked when the call is made, as today. A role has no field for them. A
parameter a model requires (a voice's id) is the caller's to choose, and is not
looked at.

**It knows no kind of unit.** A role is the same for a series' episode and for a
film's shot; the schema has no field for one.

**The roles are read in the same answer as the models.** `ModelList` has `roles`:
every role, with the tools that ask for it, whatever the question was; each model
has the `roles` its types fit; and `role` narrows the models. A window that draws
what can be made here needs both, and from one answer they cannot disagree. A
second route and tool would have been a second read of the same two files.

**A table holds the whole.** `studio/agent/tests/fixtures/model-roles.json` has
every model with the roles it fits, so a new model or a changed role is seen in
review. Another test holds the model each tool uses today to the role it asks for.

### What the test found

Ten models that tools use did not fit their role at first, nor did two that no
tool uses. The profiles were wrong, not the roles: they did not say what the
picture of the ComfyUI edit and the one of its clip are for, that its music is
music, nor, of the seven Qwen voices that learn or design one and of the two installed
VoiceDesign checkpoints, which text is the recording's words and which describes
the voice. A workflow may now say an input's `role`.

### What a tool is held to

- **The tools that ask a model are found**, not listed: a test reads the program
  with the TypeScript compiler and follows what each tool's `execute` calls, down
  to a paid or an included call, a POST written in the call to anything but the
  gateway, or a call into a package that runs models. Each one found says its
  roles, or is in `ASK_WITHOUT_ROLE` with why. What it misses: a `fetch` whose
  method is not written in the call (options made elsewhere, or a wrapper's),
  another way of making a request than `fetch`, a function reached through a value
  the compiler cannot follow, and a model run by a program started here or on a
  rented machine.
- **A file a tool takes is given in one of its modes.** A parameter that names a
  file, by how it is called or by what is said of it, must be in a mode with a use
  the role has, or be said to give the model nothing. So a new one fails.
- **A mode that no file parameter tells apart is not derived**: one that a text, a
  choice or a flag starts (`voiceDesign`, `loop`, `provider`), and what a ComfyUI
  workflow is given, whose inputs are open. The tool's own word is all there is for
  those, and a new one that says nothing passes.
- **The model a tool uses today** is written in a table of the test, read from the
  tool's function or constant where it has one. The test holds the table to the
  modes, and the models to their roles.

### What asks a model and has no role

A role makes a medium a production uses. These do not:

- `pva_verify_take`: the voice worker's Whisper writes down what a take says, to
  compare it with its text. It is a check: its words go in the check's record and
  nowhere else, and no profile declares the model. Transcribing a recording for its words would be a role.
- `pva_index_media_meaning` and `pva_find_by_meaning`: SigLIP turns pictures and
  words into numbers to search by. It makes no medium, and there is one model.

The voice worker's own aligner has a role: `pva_align_take` asks for `words-timed`
whoever answers. The aligner is no profile (ADR-0091), so that it fits is not
computed.

## Risk

**"Satisfies" is a filter, not a leave to use.** It compares types, and types are
loose. MiniMax H3's reference-to-video fits `clip-from-prompt`, because every
reference may be left out; the installed VoiceDesign checkpoints fit
`speech-in-a-described-voice`, and the worker does not speak with them; a World
Labs task fits `still-from-prompt`, and nobody has drawn a still for a film with
it. Only a proven pairing, the third layer, lets a stage choose a model.

## What is not there yet

- **The resolver.** Every tool picks its model as it did, and the binding is not
  recorded. That is the other half of this layer.
- **A clip from a 3D pass and a reference**: a stylised scene rendered in three.js
  or Blender, given with a still to a video model. No tool asks for it and no
  model declared here takes it, so there is no role. A profile would need an input
  for the pass: a `video` input with a use the shape has not (`guide`, with which
  pass it is: depth, edges, the render itself). The role would give a text, that
  pass and a `reference` picture, and make a video.
- **A workflow of the operator's** fits a role only when it says what its files are
  for (`role` in its inputs); one that does not is listed, and fits less.

## Alternatives considered

- **More capabilities instead of roles.** A capability is what a pipeline's stage
  asks for and a provider is bound to. One for each way to start a clip would make
  every pipeline choose what only a shot knows.
- **A list of roles in each profile.** It would be kept by hand, by whoever adds
  the model, and would say what they hoped.
- **Reading a picture with no stated use as any use.** A mask would do for a first
  frame.

## Consequences

- A new tool that asks a model, a new file parameter of one, and a role no tool
  asks for each fail a test until they are declared, as far as said above.
- A workflow's file changed for two of the built-in ones: the file's hash in a new
  receipt differs, and the graph that is queued does not.
- `ModelList` has a new required field, so a reader held to contracts 0.20.0
  refuses the answer of a 0.21.0 engine.
