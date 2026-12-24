# ADR-0102: A model is proven in a stage by a person's approval of what it made

## Status

Proposed; accepted when the change that implements it is merged.
The third layer of [ADR-0091](0091-a-model-is-a-profile.md), after the roles of
[ADR-0092](0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md) and the choice of
[ADR-0096](0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded.md). Reads
what a run cost by the rule of
[ADR-0089](0089-a-fal-price-is-a-rule-in-the-models-profile.md). Supersedes nothing.

## Context

A role filters models by their types, and two whose types fit are not two answers to
one shot. The owner's rule is that no model is used in a pipeline it was not tried in,
and nothing said which had been: the few real runs on record are of a workflow alone,
in no pipeline.

What a proof needs was recorded, apart: the approval signs the stage and its files by
their hash, the record beside a file says which model made it, the journal says what a
call cost. Nothing joined them. A spend names no stage, a file's record named no spend,
and neither said at which revision the model ran.

## Decision

**A pairing is a pipeline's stage, a kind of work and a model at its revision**, with
the evidence of one real run (`ModelPairing`, in `model-profile.schema.json`): when it
ran and was approved, that a person approved it, the provider's request id where there
is one, what it cost, and the digests of what went in and came out.

**It cannot name a production.** The shape is closed and has no field for a library, a
unit, a file or a person. Each text in it is a constant, a date, a hash, or held to a
pattern no path or sentence fits, and a test walks the schema to hold that. A slug could
still be somebody's in two places, a library's own pipeline and its own workflow: the
list that ships is held to the pipelines and models Sergio has, before it is written and
by `check:pipelines`.

**It is made by a person's approval, and by nothing else.** The one function that
records a decision (`ExecutionService.review`), whichever door asked, reads the whole
chain once its line is written:

1. the files the approval signs, and the takes and timings `takes.json` names by hash;
2. the record of each, by the same hash: its `binding`, with the model's `revision`;
3. the line that settled the `reserveId` that record names, for the same model and work.

Every link holds, or there is no pairing. The approval stands either way, and its answer
says which models it proved and, of any other, the link that is missing (`pairings`). An
agent's approval proves nothing, where a stage lets it approve too.

**So three things are recorded that were not**, from here on: the `revision` in every
binding; the `reserveId` in the record of a picture, a clip, a line by ElevenLabs and a
timing by it; and `revision` in the list of models. A revision is the version the
declaration says, a workflow's file by its hash, or, where a declaration says neither,
the hash of what it declares. A record made before has none and proves nothing.

**A run on the person's own machine or server** settles no line. Its evidence says
`own-machine`, with the seconds where its record has them. The cost is asked for only
where the provider charges, the ChatGPT plan's zero included.

**Two places hold pairings, and a read takes both.** The library's own are in
`.pairings/`, a file each, named by what it proves: a second approval of the same adds
none, and the first evidence stays. A link there is not followed, to read or to write.
The ones Sergio ships are in `studio/pipelines/model-pairings.json`: a maintainer adds
one with `vpr pairing ship <id>`, which copies the library's. **That list is empty.**

**A pairing is of the stage as it was.** It names the pipeline that declares the stage
and the hash an approval is signed with. A pipeline that inherits the stage unchanged
has the same, and shares it; one that overrides it, or a library's own of the same name,
has not; and a stage edited since is proven again, as it is approved again.

**`pva_list_models` and `GET /api/models` say it.** With `pipeline`, `stage` and `role`,
each model and the unit's choice have a `standing`: `proven`, with the approval's date and
`shipped` or `library`, or `on-trial`. The choice says too who made it, `chosenBy`:

| | Who chose |
|---|---|
| The call, or a tool that is one model's | `person` when the application runs it, else `agent` |
| A unit's `pipeline.yaml` | whom the last line of its journal about the file says, while the file is as that line left it; else `unknown` |
| A series' or a channel's file, or a pipeline | `unknown`: they have no journal |
| The default | nobody: it is the studio's |

**What may be used is one function, and nothing applies it yet.** `heldBack` says: a
proven model, by anyone; one on trial, only when a person named it; the role's default,
though on trial, by one line that a later step can remove. `modelFor` asks it only when
`PAIRINGS_DECIDE` is true, and it is false. In this step nobody is refused for want of a
pairing.

**A pairing stays when the approval is later undone.** The run happened and a person
approved it; a rejection after that is of the film, and most often for something else that
changed. To take a proof back, the person removes its file.

**It is in the history**: a line `pairing-made` in the unit's journal, the person's, after
the approval's; and so on the event stream, as every line is (`journal.appended`).

### What it says of a stage

Asked for an episode and `still-from-prompt`, before (and now, when no stage is named):

```text
In a-channel/a-series/ep001, still-from-prompt is done by fal:fal-ai/flux/dev@v1: the studio's default.
…
- fal:fal-ai/flux/dev@v1
    takes prompt: text, negative_prompt?: text; makes image
    0.025 USD with its defaults (not verified); runs on cloud
    fits: still-from-prompt
```

With `pipeline: series-production` and `stage: pictures`:

```text
In a-channel/a-series/ep001, still-from-prompt is done by fal:fal-ai/flux/dev@v1: the studio's default.
  on trial in this stage
…
- fal:fal-ai/flux/dev@v1
    takes prompt: text, negative_prompt?: text; makes image
    0.025 USD with its defaults (not verified); runs on cloud
    fits: still-from-prompt
    on trial in this stage
```

### Measured

The built-in pipelines ask for 41 kinds of work in their stages once inheritance is
resolved, and declare 25: a pairing is made for one of the 25. How many of the 44 declared
models fit each:

| Declared in | Stage | Accepted by | Kinds of work, with the models that fit |
|---|---|---|---|
| `narrated-illustrated-video` | `illustrations` | a person | `still-from-prompt` 5, `still-from-references` 1 |
| `repository-documentation` | `architecture-diagram` | a person | `still-from-prompt` 5 |
| `series-production` | `pictures` | a person | `still-from-prompt` 5, `still-from-references` 1 |
| `series-production` | `takes` | a person | `speech-from-text` 7, `speech-like-a-transcribed-sample` 6, `words-timed` 1 |
| `film-project` | `score` | a person | `music-from-words` 1 |
| `film-shot` | `media` | a person | `still-from-prompt` 5, `still-from-references` 1, `clip-from-prompt` 4, `clip-from-first-frame` 5, `clip-between-frames` 4 |
| `narrated-illustrated-video` | `narration` | nobody | `speech-from-text` 7, `speech-like-a-transcribed-sample` 6 |
| `film-scene` | `sound` | nobody | `speech-from-text` 7, `speech-like-a-transcribed-sample` 6, `music-from-words` 1 |
| `film-project-auto` | `score` | nobody | `music-from-words` 1 |
| `film-shot-auto` | `media` | nobody | the five of `film-shot`'s `media` |

So of the 25, a person accepts 14 and nobody 11. Of the 14, the approval of 8 names its
files by a hash and can prove a model today; the 6 of `score` and `media` cannot (below).

For the 11, the first later stage a person accepts that takes their files, read in the
manifests and not built on:

| Stage | The first a person accepts after it |
|---|---|
| `narrated-illustrated-video` `narration` | `compose`, which takes the narration itself |
| `film-scene` `sound` | `cut`, which takes it; none in `film-scene-auto`, where nobody accepts the cut |
| `film-project-auto` `score` | `review`, through the cut and its render |
| `film-shot-auto` `media` | none |

## Consequences

- With nothing asked of a stage, every tool chooses, sends, reserves and costs what it
  did: no price, parameter or fingerprint moved.
- **What breaks for a client** (the contracts are 0.28.0, their schemas closed): a journal
  has a new kind of line, `pairing-made`; a binding may have `revision`, a picture's record
  and a timing `reserveId`, a model `revision` and `standing`, a choice `standing` and
  `chosenBy`, a decision's outcome `pairings`; a refusal's code may be `on-trial`; and a file
  the routes refuse may be of the record `pairings`.
- The spend an integration is handed has the `reserveId` its record is to name.
- A change to a declaration that says no version (the plan's, ElevenLabs', Atlas', the
  speech workflows'), or to a workflow's file in any byte, is a new revision, on trial again.
- An approval of a stage that asks a model reads every record in the unit's `artifacts/`
  and `assets/`.
- A run whose types did not fit its work, as a call may ask, can be kept as evidence and is
  never shown: a standing is said of models that fit, and the list that ships refuses it.
- An agent's shell can write a file in `.pairings/`, as it can any of the library's: the
  gateway's routes refuse it, and a process of the same user is not held.

## Left open

- **When the rule is turned on is the owner's decision**, and it cannot be before there are
  pairings for what productions use. With the list empty it would refuse an agent every model
  for the five kinds of work a stage asks that have no default: `still-from-references`,
  `clip-from-prompt`, `clip-from-first-frame`, `clip-between-frames` and `music-from-words`.
- **Whether a default must be proven first too** is the owner's as well. It is one line of
  `heldBack`.
- **A call does not say for which stage it is.** The rule holds it to the stages of the
  unit's pipeline that ask that work, and does not hold work none of them asks.
- **What proves the 11 slots nobody accepts.** They stay on trial.
- **The pictures and takes of an episode made from a spec** (5 slots) are read from its files:
  a person can approve them only when the stage was claimed and completed in the journal, which
  the tools that make them do not do.
- **A shot's takes and a score** are files that list others by their path, with no hash. The
  approval does not say which bytes it was of, and hashing them when it is given would prove
  what is there then, not what the person saw. The hashes belong in the list, when the stage
  completes.
- **The voice worker** (`local:worker`) names no profile until it says which checkpoint it
  holds. Then the line it spoke can prove that checkpoint; its aligner has no profile at all.
  Which of the two a unit's choice of the worker would be proven by is not decided.
- **A rented machine** is paid by its lease and not by the run, so what a run on it cost is not
  known, and it proves nothing.
- **A channel's and a series' choice has no journal**, so whose it is cannot be known. And a
  person who saves a unit's file is taken for the one who chose all that is in it.
- **The records of models no pipeline's stage asks for** (a rig, a motion, a place, a picture
  that speaks) do not name their spend yet.
