# ADR-0128: A tool of a model at fal is its profile and `falWork`

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0074](0074-an-integration-describes-itself-and-is-handed-the-studios-services.md),
[ADR-0089](0089-a-fal-price-is-a-rule-in-the-models-profile.md),
[ADR-0091](0091-a-model-is-a-profile.md),
[ADR-0096](0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded.md) and
[ADR-0102](0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md).

## Context

A picture model at fal is added by its profile: the picture tools ask any that
fits. A clip, music or a 3D model needed a tool of its own, some 300 lines that
copied the parameters and the price out of the profile, and a line in several
lists of the tests. What is written twice comes to disagree, and nothing said when
it did.

## Decision

1. **A clip, music, a voice or a 3D model at fal is a profile and `falWork`**
   (`@av/fal-media`). `falWork` reads from the profile the tool's parameters, its
   price and the words for it; it sends the files, reserves, and keeps what comes
   back with its record. What is still written is a small integration that says the
   tool's name, its folder, a sentence and the kinds of work it asks. No request,
   price or record is written again for one model.
2. **It is not for every model.** `falWork` refuses a price known only by measuring
   what is given, or after the call: that tool is written by hand. So are those of a
   rig and a motion, whose files are read joint by joint.
3. **What a fal tool says is held to its profile**: each price in its description and
   its parameters' descriptions, and each value it offers for a parameter the profile
   has by the same name (`studio/agent/tests/model-words.test.ts`).
4. **`integrations/` is out of the count of places that name a model** (the debt of
   ADR-0091). An integration's tool is one model's and is called after it, and goes
   when the model goes: a count that may only go down would have refused every new one.
   This does loosen the check. An integration that names another model in its code or
   its text is no longer found; nor is a price or a value written in the text of a
   tool that is not fal's. What still holds: when a call records its model through
   `models.own`, an id that nobody declares, or that does other work, is refused.
5. **What a model makes goes under `assets/`**, music too. An approval looks for the
   records of what was made in `artifacts/` and `assets/`, and not in `music/`: a model
   whose file goes there cannot be proven by it.
6. **A location tool uses only the Atlas models whose requests it sends.** Each took
   any model of Atlas that did its kind of work, and sent its own task all the same:
   the record would have named a model that was never asked. Another is now refused.

## Consequences

- A new clip is 6 files and 52 lines, and two commands. The page that says them,
  [Adding a model](../how-to/add-a-model.md), is followed by a test on a copy of the code.
- **What it costs.** Each such model is one more tool the agent is shown. That test
  takes about three minutes on four cores, where it took one. A mistake in `falWork`
  is a mistake in every tool made with it. One that needs more than it does, as
  `pva_generate_model` counts what a file holds, is written by hand.
- **One tool for every clip, following the unit's choice, was not taken.** It would
  make models usable that were tried in no pipeline.
- **What is left.** A voice at fal is described on the page, and not followed by the
  test. A sound effect has no kind of work in the contracts, so its model fits nothing.
  A ComfyUI workflow is added as before. The tools written before this one keep their
  own code, and no model is added by this decision.
