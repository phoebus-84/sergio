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
is not set. It holds too for a file that does not parse, and for a kind of work
misspelt: either may be hiding the choice, and guessing past it would use, and may
pay, a model nobody chose. Before, a `pipeline.yaml` that did not parse drew the
picture with the default.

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

**A stage asks roles** (`asks`) and names no model. `check:pipelines` holds that: a
stage whose capability a model does says for which work; every role exists; no
stage's words name a model; every role has its default, and each default is a model
that is there and does that work.

**One read tells a window all of it**: `GET /api/models` and `pva_list_models`,
asked with a unit and a role, answer `choice`: the model, by whose word, whether it
can be used here, what else would do, and each tool that asks for that work with
what it makes of the choice. A tool that is one model's own does not follow it, and
the answer says so: a setting is never shown as if it did something it does not.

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
  resolved. If it cannot, the run's record says so for each role.
