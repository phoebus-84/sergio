# ADR-0096: A model is resolved by its role, and the choice is recorded

## Status

Proposed; accepted when the change that implements it is merged.
The second half of the second layer of [ADR-0091](0091-a-model-is-a-profile.md):
[ADR-0092](0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md) says what kind of
work a tool asks for, and this says which model does it. Widens the series'
picture provider of
[ADR-0086](0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md) to
every kind of work. Supersedes nothing.

## Context

Each tool picked its model in its own way: a constant, a parameter, a setting only
pictures had. Nothing said, for an episode, which model would be used and why; what
was made kept a model's name and never the reason; a run's record had a place for
its providers that was always empty. To give a series another model for one kind of
work, a person had to have it named in every call, or the tool had to be changed.

## Decision

**One resolver chooses**, a pure function (`chooseModel`, in the contracts). It is
asked for a role and takes the first of these that says a model:

1. **call**: the call names it, by the parameter that always did (`provider`,
   `model`, `engine`, `quality`, a workflow's name);
2. **tool**: the tool is one model's own, as the three clip tools are;
3. **unit**: `models` in the unit's `pipeline.yaml`, the nearest first: the
   episode's, its series', its channel's; in a film the shot's, its scene's, the
   film's;
4. **pipeline**: `models` in the pipeline the unit runs, then in the one it extends;
5. **default**: `studio/pipelines/model-defaults.json`.

```yaml
models:
  still-from-prompt: codex:<model>
  speech-from-text: elevenlabs:text-to-speech
```

**What is chosen and cannot be taken is refused, with why and with what would do.
The next is never taken in its place.** That holds for a model that is not there,
one that does other work, one the tool cannot send a request to, and one whose key
is not set. A refusal of the resolver is the tool's: none catches it to go on with
another. Before, a `pipeline.yaml` that did not parse drew the picture with the
default.

It holds too for what may be hiding the choice, since guessing past it would use,
and may pay, a model nobody chose:

- a `pipeline.yaml` that is there and cannot be read, or does not parse: every kind
  of work asked there is refused, naming the file;
- a pipeline's manifest that cannot be read or does not parse: whatever is left to
  that pipeline. When its text does not say which pipeline it is, it may be any, and
  whatever the unit has not chosen itself is refused;
- a name in `models` that is no kind of work: only the kind of work it may be
  misspelt, which the refusal names. What is said well beside it counts.

A name in `models` that is like no kind of work refuses none: it is named, with those
there are, when the file is written and in the `note` of what is taken past it.

**What a unit's files hold and nobody follows is said where it is paid.** While a file
of the unit's, or of its pipeline's, has a name in `models` that is no kind of work,
or names a pipeline that is not there, every tool that asks a model for the unit says
it: before anything is reserved, in its answer or its refusal, and in the estimate of
the call, with the model that call uses and why, whoever chose it. It is put round
the tools where they are registered, so that none can leave it out.

**A refusal never says back what a file holds.** It says which file, by its place in
the library, the line, and why in the studio's words, of a closed list for a text that
does not parse: never the system's words, a place on the machine, or the reader's,
which quote the text. A wrong name is said only when it has the shape of an id and not
of a key (`nameable`, in the contracts), and is otherwise the one at that line: a file
may have a secret pasted in the wrong place, and an answer goes into records. For the
same reason a value of `image.provider` that cannot be a model's name is refused, where
it was sent to fal as one. A file over 4 MiB is refused unread: none that says a model
is near it, and reading one would hold up whoever asks.

**A pipeline that is not there refuses nothing.** A unit that names a pipeline there
is none of, or what is no pipeline's name, gets the default, as before: its stages
cannot run, and a picture asked by hand is not stopped for it. The binding's `note`,
the window's read and a refusal for want of a model say that it is not there.

**A provider's name alone names no model.** `provider: fal` on a picture, or
`elevenlabs` on a line or on its timing, says who, so the unit's choice is still
read: one of that provider's is taken or refused as any, a file that cannot be read
refuses, and when the choice is another provider's the call has the named one's
default. A call that names a model (`model`, `engine`, `quality`, a workflow) is
taken without reading the file. `qwen` is the worker's name too when no machine is
rented; on a rented one it names its checkpoint, and is such a call. A line for the
ComfyUI server has the workflow its voice needs.

**A default is said for every role, and is null where nothing chose one.** Eight
are. Which tool makes a clip was always the caller's choice, and a default there
would be a choice nobody made. A role whose default is null is refused until the
unit, or a call, names a model.

**`image.provider` keeps working** in a series' and a channel's file, for the two
kinds of still. In one file, `models` goes before it; nearer goes before farther,
whichever of the two says it.

**The choice is recorded** as a `ModelBinding`: the role, the rule and where it was
said, who runs the model, its id, and where it ran. It is in the record beside
everything a model makes, in a take's voice and its timing, and in the run's record
for each role its stages ask. `declared: false`, with a `note`, says what is not
known: a fal model no profile declares, which a call and `image.provider` may still
name as they always could, and whose picture's answer now says so; and the
checkpoint the voice worker holds, which it says itself or does not. A record made
before has no binding, and still reads.

**The line that closes a paid call says the binding too**, whether it worked or
not: a call that failed made nothing to say it, and the journal is then the only
place that can answer which model failed. A call refused by its provider, given up
while it ran, or collected later has it. The reservation's line does not: it is what
is asked before, and is as it was. A rented machine's lines do not either: the money
is the machine's, and what is made on it says its model. A call refused before
anything is reserved writes no line, and its refusal names the model.

**A stage asks roles** (`asks`) and names no model. `check:pipelines` holds that: a
stage whose capability a model does says for which work; every role exists; no
stage's words name a model; every role has its default, and each default is a model
that is there and does that work.

**What a stage asks is no part of what its approval is of.** A person's approval, and
their leave to retry, are signed with the hash of what the stage was (`planHashOf`, in
the contracts). `asks` says of a stage what it did already, so it is left out of that
hash, there and for every caller, and an approval given before this still stands. All
else a stage says still counts: changed, it asks again. The keys that count and those
that do not are two closed lists, and a key on neither counts, and fails a test until
someone decides. An approval signed by an engine between this decision and its mend,
with `asks` in the hash, is not kept and is asked again: that engine was never in a
release, and holding two hashes would let every reader accept either for good.

Measured on the 87 stages of the built-in pipelines, each version by its own code: from
`v0.8.0` to the step before this one no hash moved; with `asks` hashed these 16 did, by
that key alone; without it, none. It holds for every stage, those that ask nothing
among them, such as a series' `spec`: a key added to any is to be decided on.

| Pipeline | Stage, and who accepts it |
|---|---|
| `narrated-illustrated-video` | `narration` (nobody), `illustrations` (a person) |
| `fairy-tale-adaptation` | `narration` (nobody), `illustrations` (a person) |
| `repository-documentation` | `narration` (nobody), `illustrations`, `architecture-diagram` (a person) |
| `series-production` | `takes`, `pictures` (a person) |
| `film-project` | `score` (a person) |
| `film-project-auto` | `score` (nobody) |
| `film-scene`, `film-scene-auto` | `sound` (nobody) |
| `film-shot`, `film-shot-directed` | `media` (a person) |
| `film-shot-auto` | `media` (nobody) |

**One read tells a window all of it**: `GET /api/models` and `pva_list_models`,
asked with a unit and a role, answer `choice`: the model, by whose word, whether it
can be used here, what else would do, and each tool that asks for that work with
what it makes of the choice. A tool that is one model's own does not follow it, and
the answer says so: a setting is never shown as if it did something it does not.
Where a tool uses the choice only when its call says something besides (an ElevenLabs
voice's id, the voice a workflow is for, the operator's go-ahead for a refined
splat), the read says on what it depends and not that it uses it.

## Consequences

- With nothing chosen, every tool sends and reserves what it did. A record of 52
  ways of asking, taken from the code before, holds it to the byte.
- A model that does a role a tool already sends requests for is chosen in a file.
  A model with a request of another shape still needs its tool to learn it.
- The choice says that types fit. That a model is good enough for a kind of
  production is not known here: a proven pairing will say it.
- The unit's choice of who speaks is a person's, written down. A provider is still
  never tried after another one fails.
- The voice worker's aligner has no profile. The worker is what is chosen
  (`local:worker`), and the timing says the name it answered.
- An integration's tool is one model's own. One that follows the choice will need
  to be handed it.
- The runtime reads the models through the agent's workspace, by name, when a run is
  resolved. If it cannot, the run's record says so for each role. It costs a resolve
  0.2 s, for the providers' declarations and the TypeScript loader: the door it opens
  loads no tool.
- ElevenLabs takes models the studio does not declare. A line asked with one is bound
  as that one, `declared: false`, and not as the model that is declared.

## Left open

- **A text that looks like a name can still be said back.** After a provider's prefix
  (`fal:`), a random text with nothing that marks it as a key may be named: one of 12
  characters always, one of 16 bytes in base64url about one time in three. So may a
  short word in the place of a kind of work. What is known of a key is how services
  begin theirs and how long a run of letters and digits is; a text with neither is a name.
- **The record of 52 ways of asking hides what is random in it.** The revision ids that
  the steps of a film's place carry are made anew at each run, and the comparison puts a
  mark in their place, as it does for ids: that one is sent is held, and not which.
