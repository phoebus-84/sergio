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
  - `sound`: `{ voice?, music?, effects?, ambience? }`, each by kind, a
    choice of its own: `voice` none, synthetic (a preset speaker), cloned
    (a person's voice, with their consent), recorded (`VoiceSource`);
    `music`, `effects` and `ambience` (the place's continuous sound, which
    the film-sound skill lays as a track of its own) none, code, generated,
    stock, own (`SoundSource`). The words name a kind, not what the studio
    can make of it today, which is:
    - voice: synthetic, `pva_synthesize_speech` (a preset speaker of the
      local Qwen3-TTS worker by default; the operator's ComfyUI speech
      workflows, or ElevenLabs, when the operator asks); cloned, the same
      tool with an enrolled voice or a reference recording and its owner's
      consent record; recorded, the footage log.
    - code: music in Strudel (`pva_music_render`); effects and ambience as
      Strudel's designed sounds or `pva_synthesize_sound`'s procedural
      kinds (wind, sea, rain, fire, steam, birds, thunder, applause,
      whoosh, shimmer).
    - generated: music by the ComfyUI `ace-step-v1-music` workflow
      (`pva_comfyui_run`), which the comfyui package lists as not yet run
      on a real server. **No model in the studio makes effects or ambience
      today**: `pva_synthesize_sound` and `pva_synthesize_nonverbal_audio`
      are deterministic synthesis, which is `code`. The word is kept so a
      person can say what they mean; the film-sound skill has the agent say
      the departure when it cannot take that way.
    - stock: the archive providers of `@av/archive-media` (Freesound,
      Commons, the Internet Archive, Openverse audio; ccMixter and Jamendo
      for music), each file with its licence.
    - own: the person's files, ingested.
  - `direction`: the person's directing notes, free text of at most 4000
    characters, as a scene's summary and a shot's notes are.
- **Read part by part, a scene's before the film's, and the sound field
  by field.** A scene's own part, else the film's; a shot reads its
  scene's. Picture and direction are whole parts (`mostly` is one of the
  picture's own `sources`). The sound is not: voice, music, effects and
  ambience are separate choices, so each field is the scene's when the
  scene says it, else the film's; a scene that says only its music keeps
  the film's voice. `approachInForce(film, scene)` in `src/film.mjs` is the
  one reader, for the engine and the browser. What does not hold its
  schema, or says nothing (an empty mapping, a direction of blanks, also
  when written by hand), is read as not given; the manifest's problems say
  where it does not hold.
- **Answered with the unit.** Each node of a film's tree and each answer of
  a unit's manifest (`UnitManifestAnswer`) holds `approach`
  (`ApproachInForce` in library-answers.schema.json): `picture` and
  `direction` each `{ value, from }` (`from`: `film` or `scene`) or null;
  `sound` field by field (`SoundInForce`), `{ voice, music, effects,
  ambience }`, each `{ value, from }` or null, and `sound` null only when no
  field is given anywhere:

  ```json
  { "picture": { "value": { "sources": ["footage", "graphics"], "mostly": "footage" }, "from": "film" },
    "sound": { "voice": { "value": "recorded", "from": "film" }, "music": { "value": "none", "from": "scene" },
               "effects": null, "ambience": null },
    "direction": null }
  ```

  The unit's `manifest` still holds its own `approach` as its file has it,
  so a window can show a scene's part as "as the film" and offer to make it
  its own.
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
  where every other field is replaced whole and `approach` alone is merged:
  part by part, and inside `picture` and `sound` field by field. A part or
  a field given replaces it (`sources` given replaces the sources), null
  removes it (`picture: { mostly: null }` takes back the source used most),
  one not named stays; a part left with no field goes, and `approach: null`
  removes the block. Both descriptions say so, where a caller reads them. A
  direction is trimmed, and a part that says nothing is not written. What
  does not hold is refused with the problem located
  (`$.approach.picture.mostly`), 422 `bad-manifest` in the gateway's one
  shape ([ADR-0079](0079-the-gateway-refuses-in-one-shape)), and nothing is
  written. A change is journaled as any manifest change: `manifest-changed`
  with the key `approach`.
- **A break of the contracts, said whole, on v1alpha1.** A new optional
  field of the film's and the scene's manifests, and a new **required**
  field, `approach`, of the closed answers that hold a unit (`ShotNode`,
  `SceneNode`, `FilmTree`, `UnitManifestAnswer`). So:
  - a reader of 0.11 refuses a manifest that carries an approach (the
    compatibility policy calls an optional field of a closed record
    breaking for an old strict reader);
  - a client that validates answers with the 0.11 schemas refuses **every**
    0.12 tree and manifest answer, also for a film with no approach, since
    each now carries `approach` and the records are closed.

  The `gaze` precedent (a character's optional field, added on v1alpha1)
  was an optional manifest field alone; this is more. The decision stays:
  the contracts move to 0.12.0, the resources stay `studio.video/v1alpha1`
  (an alpha, whose clients are this repository's), and `approach` is
  required in the answers so a reader meets one shape, with nulls, rather
  than a field that may be missing. The pull request that carries it is
  marked breaking (`!`), as are its commits a client must update for.

## What this does not decide

- **A series and a channel.** *Decided, 27 December 2026, by
  [ADR-0119](0119-a-series-says-how-it-is-made-and-an-episode-corrects-it.md):* a
  series has one, an episode corrects it for itself, a channel has none. What was
  written here: they may get the same block later. An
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
  `ApproachInForce`; a field added to the sound is read field by field, as
  `ambience` was, and is an addition to `SoundInForce`.
- A window built on the 0.11 schemas must update to read a 0.12 tree or
  manifest answer at all.
