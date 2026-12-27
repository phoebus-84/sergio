# ADR-NNNN: A series says how it is made, and an episode corrects it for itself

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0082](0082-a-film-and-a-scene-say-how-they-are-meant-to-be-made.md) (a film and a
scene say it), which left a series and a channel open. Builds on
[ADR-0098](0098-a-series-and-its-episodes-from-the-application.md) (an episode's record),
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (what a change replaces is
kept) and [ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (how a route refuses).
Supersedes nothing.

## Context

A film and a scene can say how they are meant to be made: where the pictures come from,
where the sound comes from, the director's notes. A series, the most common way the studio
is used, had no place to say it, and neither had an episode. The agent read a film's by
`pva_film`, which takes no channel: no tool, no context it gathers and no skill of an
episode's stages told it anything of the kind.

## Decision

- **A series says it, an episode corrects it, a channel has none.** What a publication's
  series share is its look and its audience; how each is made differs from one to the next.
  Asked for a channel's, the routes answer 400 `bad-unit`, the code a film's routes use for a
  level asked for what it does not have, and not an empty approach, which would read as one
  nobody has filled in yet.
- **The shape and the rules are the film's, and there is one of each.** `Approach`, what holds
  of it, how a change is merged and what is refused are the contracts' (`src/film.mjs`), for the
  four levels. An episode stands to its series as a scene to its film: picture and direction are
  whole parts, the sound is read field by field, each with where it comes from (`episode`, else
  `series`). Taking a part back, `null`, gives the series' again.
- **It is kept in the file that says what the level is**: `approach` in `series.json` and in
  `episode.json`. The other two files of an episode's record say what it is called, and are
  neither changed nor made for it.
- **What could not be read is not what nobody said.** An episode's answer is made of two files,
  and either may be a pipe, a file of gigabytes, a text in another encoding, half a document or
  a link out of its level. Its own parts are answered all the same; `approachUnread` names the
  level that could not be read, and `problems` the file and why. The agent is told in words not
  to take it as unsaid. A `series.json` that is not there says nothing, and is no problem of the
  episode's. These files are read without waiting, up to 8 MiB, as UTF-8 or not at all: a file in
  another encoding was read with its letters replaced, and a change would have written that back.
- **Each is written by its level's own door.** An episode's change is its record's
  (`PUT …/episodes/:episode/manifest`): with the state it was read in, journaled as
  `manifest-changed` with the key `approach`. A series' (`PUT …/series/:series/manifest`, which
  changes the approach alone) goes through the history function as its files do from the file
  routes: under the file's lock against every process, what it replaces kept and restorable; a
  series is no unit and keeps no journal. Two changes at once, neither naming a state, both hold:
  the later is made again on what the earlier wrote.
- **Who may write is as for a film**: a person, and the agent through its tool, which is told to
  do so only when the person said so or agreed.
- **The agent has two tools for it**, `pva_approach` and `pva_set_approach`, as a style has. The
  film's tools take a film, a scene and a shot, and were not widened: a call would have had to say
  a series in the word for a scene. What it says is also in the context gathered for an episode,
  and the skills of an episode's stages read it.
- **A preference still.** No gate, check, compiler or pipeline reads it. In a series made from
  specs, the template release fixes what it fixes, and the approach chooses among the rest.

## Consequences

- `EpisodeManifestAnswer` has two more required fields, so a client that validates answers must
  update to read any episode's record. A film's and a scene's answers do not change.
- A screen can show each field with where it comes from, change one for one episode, and take the
  change back.
- An episode is not made again when its series' approach changes: nothing pins it, as nothing
  pins a film's.

## Left open

- The series' other words, its title and its description, are said in several files and are not
  changed here.
- An episode's record is guarded from this process alone, as before (ADR-0098): the agent's process
  and the gateway writing one episode in the same instant may lose one of the two.
