# ADR-0083: A route makes a channel or a series once; the agent's tools ensure one

## Status

Proposed; accepted when the change that implements it (#299) is merged.
Builds on [ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)
(the answer is a schema) and
[ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (its refusals). Supersedes nothing.

## Context

A person making a new channel or series from the studio (#299) asks for a
unit that is not there yet. If the name is taken, they must be told: a
"New channel" form that quietly lands on an existing channel, and fills in what
it lacks, has changed someone's channel without their knowing.

The agent's `pva_create_channel` and `pva_create_series` ask something else.
They make sure a unit is there before work goes on: a second call is a
success, the files that exist are listed as existing, what is missing is
filled in, and nothing is written over. The smoke harness
(`tools/smoke-blender-harness.mjs`) and `/video create`
(`studio/agent/src/slash-commands.ts`) call them on a unit that may be there,
and rely on that.

A first change for #299 made both share one implementation that refused a
taken name, which broke the tools' callers.

`POST /api/films` makes a film through `@studio/film`'s `createFilm`, which
ensures a film as the tools do: for a film that is there it answers 201 with
the files in `existingFiles`.

## Decision

A route that makes a unit for a client makes it once. `POST /api/channels`
and `POST /api/channels/:channel/series` refuse a taken name with 409
`name-taken`, saying what the library's listing shows at that name
(`details.takenBy`). They make the unit's folder and every file in it
exclusively, so a unit another writer is making at the same moment is found
and refused too.

The agent's tools ensure a unit. `pva_create_channel` and `pva_create_series`
keep their v0.7.0 behaviour, their answer shape and their definitions: an
existing unit is a success.

The two keep separate code, because the routes' rules are the gateway's.
What is a channel or a series is what the listing shows, a name is the
engine's slug, and a pipeline is read by the runtime's own reading of a
declaration. None of these reach the agent's package without a dependency it
does not have.

A making that is refused keeps nothing it wrote, and removes nothing it did
not write. It removes its own files, then its own folders, each only when
empty. A folder something else wrote into stays, and the refusal names it.

## Consequences

- A client can tell "made" (201) from "was there" (409). It never changes a
  unit it did not mean to.
- The tools and the routes answer a second making differently. That is
  deliberate: one ensures, the other creates.
- **Inconsistency, not changed here:** `POST /api/films` answers 201 with
  `existingFiles` for a film that is there, which is the tools' rule on a
  route. A route that makes a film should refuse a taken name as these two
  do. That is left to a follow-up, because it changes an answer clients read
  today. (Done by [ADR-0125](0125-making-a-unit-takes-a-request-key.md), for a
  scene and a shot too.)
- Also left to a follow-up:
  - The tools apply a style after making a unit, and do not check it first.
    When it fails, they do not take the unit back.
  - The tools' slug rule accepts `a--b`, which the routes refuse.
