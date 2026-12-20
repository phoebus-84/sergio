# ADR-0082: A film and a scene say how they are meant to be made, part by part, as a preference

## Status

Proposed; accepted when the change that implements it (#300) is merged.
Builds on
[ADR-0050](0050-a-film-is-produced-at-three-levels) (the film's three
levels and their manifests),
[ADR-0054](0054-styles-are-optional-parametric-templates) (a look is
optional and read from the nearest level that has one) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas)
(an answer a client reads is a schema). Supersedes nothing.

## Context

A shot says where its picture comes from (`source`: footage, stock,
generated, animation, graphics, screen, mixed) and what its sound is
(`sound`: sync, silent, generated). A film and a scene said nothing of the
kind: before any shot existed, the only place a person could say "mostly my
own footage, a bit of archive, titles in code; my voice, music written in
code; handheld and close" was the conversation with the agent. There it was
not kept as the film's, no window could read it, and a stage that ran later,
or another agent, did not see it (#300).

A person creating a film wants to say it at the film's birth, none of it
required, and again for one scene that is made otherwise.

## Decision

- **An optional `approach` on a film's and a scene's manifest**
  (film.schema.json's `Approach`), with three optional parts:
  - `picture`: `{ sources?, mostly? }`, where the pictures are meant to come
    from, in a shot's own words (`PictureSource`: Shot.source's values but
    `mixed`, which is what several sources mean, so a film names them
    instead). `sources` is not empty and names each once; `mostly`, the one
    used most, is one of `sources` when both are given (`mostly-not-a-source`,
    checked by `src/film.mjs`). A test holds the two lists together.
  - `sound`: `{ voice?, music?, effects? }`, each by kind, naming only what
    the studio does or a person brings: `voice` none, synthetic (a preset
    speaker), cloned (a person's voice, with their consent), recorded;
    `music` and `effects` none, code (Strudel; procedural sound), generated
    (a model: a ComfyUI music or audio workflow), stock (an archive, with
    its licence), own (the person's).
  - `direction`: the person's directing notes, free text of at most 4000
    characters, as a scene's summary and a shot's notes are.
- **Read part by part, a scene's before the film's.** A scene's own part,
  else the film's; a shot reads its scene's. `approachInForce(film, scene)`
  in `src/film.mjs` is the one reader, for the engine and the browser. A
  part that does not hold its schema, or says nothing (an empty mapping), is
  read as not given; the manifest's problems say where.
- **Answered with the unit.** Each node of a film's tree and each answer of
  a unit's manifest (`UnitManifestAnswer`) holds `approach`: for each part,
  the value in force and where it comes from (`film` or `scene`), or null
  (`ApproachInForce` in library-answers.schema.json). The unit's `manifest`
  still holds its own `approach` as its file has it, so a window can show a
  scene's part as "as the film" and offer to make it its own.
- **A shot keeps its own `source` and `sound`.** They are what the shot is;
  the approach is what was meant. No shot carries an approach.
- **A preference, not a rule.** No gate, check or tool refuses a shot, a cut
  or a render for departing from it. The skills that plan read it and follow
  it for the most part: the film's development and breakdown, a scene's
  direction, a shot's plan, the film's sound. Each departure is said where
  the plan is written (the breakdown's record, the scene's direction, the
  shot's plan, the sound's record), with its reason.
- **Set at creation, changed through the manifest.** `createFilm` and
  `createScene` take it, and so do their routes (`POST /api/films`,
  `POST /api/films/:film/scenes`) and the agent's creation tools
  (`pva_create_film`, `pva_create_scene`), written once in `@studio/film`. It
  is changed by the manifest's change (`PUT …/manifest`, `pva_update_unit`),
  part by part: a part given replaces that part, a part null removes it, a
  part not named stays, and `approach: null` removes the block. A direction
  is trimmed, and a part that says nothing is not written. What does not hold
  is refused with the problem located (`$.approach.picture.mostly`), 422
  `bad-manifest` in the gateway's one shape
  ([ADR-0079](0079-the-gateway-refuses-in-one-shape)), and nothing is
  written. A change is journaled as any manifest change: `manifest-changed`
  with the key `approach`.
- **Additive to the contracts.** A new optional field of the film's and the
  scene's manifests and a new required field of the answers that hold a
  unit: the contracts' version moves by a minor (0.12.0), the resources stay
  `studio.video/v1alpha1`, as optional fields added to a v1alpha1 manifest
  have so far (a character's `gaze`). The compatibility policy calls an
  optional field of a closed record breaking for an old strict reader; a
  reader of 0.11 refuses a manifest that carries an approach.

## What this does not decide

- **A series and a channel.** They may get the same block later. An
  episode is made by its series' pipelines, a family of its own (a
  template, a spec, its kits), and what "mostly" means there is another
  question; until it is asked, a channel and a series have no approach.
- **Naming a source by id.** The sound part names a kind (cloned, stock),
  not which voice or which piece: whether it should later name a voice of
  `pva_voices`, a music source or a collection by id is left open. The
  bible's Voices section keeps doing that.
- **Enforcement.** Whether a pipeline may one day hold a shot that departs
  from the approach for a person's look is not decided; today nothing does.
- **The browser studio** draws none of it yet.

## Consequences

- A window can draw a film's "New film" form and a scene's details from the
  schema, and show, for each part, whether it is the scene's or the film's.
- An agent that plans reads the person's intent from the film, not from a
  conversation it may not have.
- A part added later (say, `look`) is another optional property of
  `Approach`, read part by part the same way, and an addition to
  `ApproachInForce`.
