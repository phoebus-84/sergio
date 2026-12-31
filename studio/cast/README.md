# @studio/cast

Characters on disk, and a production's cast (ADR-0052).

A character is a record apart from how it appears. It lives in the
`characters/` folder of what owns it — a channel, one of its series, or a
film — and takes any number of *forms*: a rigged 3D model, a 2D puppet, a
sheet of sprites, a drawing made by code, reference pictures, a photograph,
a dot, a sound, a voice and nothing else.

```text
<owner>/characters/<id>/
  character.yaml          who it is, its voice, its forms and their releases
  character.md            who it is and what never changes about it
  backstory.md            where it comes from, what it wants
  performance.md          how it moves, speaks and plays a scene
  forms/<form>/<release>/ one way it appears, as released: never edited

<series or film>/cast.yaml   each role: a character, the form it wears, the release it pins
```

## What is here

| Module | |
|---|---|
| `owners` | where a character lives and which production casts it; a series looks in itself, then in its channel; `castsAsked` whose casts a role is looked for in: a film's scene has its own, then the film's |
| `characters` | `createCharacter` (writes what is missing, overwrites nothing), `readCharacter`, `listCharacters`, `updateCharacter` held to the contract; `changedCharacter` says what a change makes of a character, and reads no file |
| `kept` | `inCharacter` does any of these in the history of the channel, the series or the film; `makeCharacter` and `writeCharacter` are a person's: never over what is there, only over what was read, and through no link |
| `forms` | `releaseForm` records a folder with the hash of its tree and never the same release twice; `verifyRelease`; `checkCharacter` says everything wrong with a character as it is on disk |
| `casting` | `findCharacter` finds the character a production names (itself, then what is above it, or `owner/id`); `recast` and `withoutRole` say what a cast becomes when a role is given or taken out, and read no file; `writeCast` writes it, kept in the history; `castRole` and `uncastRole` do both for the agent's tool; `resolveCast` says of each role of one cast.yaml whether what it pins is there and is what it was; `castSeen` is the cast a shot is filmed with, each role with whose it is, chosen by `rolesSeen`, which the gateway's `GET {level}/cast` calls too; `checkAsks` holds a script's requests to what the forms can do |

## Places

The places of a channel and of its series are here too (ADR-0133), read by the same thread
and written as a cast is: `places` has `judgePlaces`, which of the places of one id is used
and which a level sees; `findPlace` and `listPlaces`, by it, as the agent's tools read them; `newPlace`
and `patchedPlace`, which read no file; `writePlace`, the one writer of a `location.yaml`,
kept in the history; `createPlace` and `updatePlace`, both together. A film's places have no record, and are
none of this module's.

## What a role's state means

| State | |
|---|---|
| `ready` | what the role pins is on record and is what it was |
| `behind` | as ready; the character has a newer release than the one pinned |
| `on-paper` | the character has no form, or the form has nothing released |
| `unpinned` | a form with releases and none pinned: cast the role again |
| `broken` | the character, the form or the release is not there, or is not what was pinned |

The contract — the manifests' shape and what a form's `can` means — is
`@studio/contracts/src/character.mjs`. This module knows the disk; it does not
know how to play a form. Playing a `.blend`, a sprite sheet or an SVG component
is the job of the kit or the tool that knows the medium.

```bash
npm test --workspace @studio/cast
```
