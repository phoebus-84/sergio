# ADR-NNNN: Characters, casts and places are read as the engine casts them, following no link

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0052](0052-a-character-is-a-record-and-takes-any-form.md) (characters, forms and casts),
[ADR-0057](0057-atlas-builds-location-sets-behind-world-capabilities.md) (a place's sets),
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md) (an answer is a schema) and
[ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md) (a level its owner linked is a
level). Supersedes nothing.

## Context

A client that shows a channel's characters, who is cast in a series or what places a film has
could only list folders and read `character.yaml`, `cast.yaml`, `form.json` and `set.json` by the
file routes. It would have judged for itself which character an id means from a series, which release
is current and whether what a role pins still stands, beside the engine that judges it for its tools.

What it would read is written by anyone: the agent, a person's hand, another program. A record may be
a link, a pipe or 50 MB long, and there may be thousands.

## Decision

1. **Three answers, read only**, to a person's credential and the agent's alike:
   `GET {level}/characters`, `GET {level}/cast` and `GET /api/films/:film/places`
   (`character-answers.schema.json`). `{level}` is a channel or a film, or a channel's series.
   A film's scene answers too, because casting there looks in the scene and then in the film.
   A channel casts nobody: its `cast` is refused `404 no-cast`.
2. **The engine's judgement, once.** Which owners a level looks in, which character is meant, what is
   current and what state a role is in are `@studio/cast`'s functions, which the agent's tools call.
   They are parted from the reading of the files (`judgeRole`, `findCharacterBy`, `treeOf`), so that
   the gateway hands them what it read in its own way. A second judgement is not to be written.
3. **A nearer character takes the whole place of one above it**, and says which it hides; the two are
   never merged. One whose record is broken hides nothing, since a casting passes it over.
4. **No link is followed.** Below the level's own folder, every step of every path is looked at. A
   link, a pipe or a device is named in `problems` and not read. The agent's tools do follow a link
   there, so where one stands in the way of the judgement the answer is *not known*: a character is
   `not-read`, a role `not-checked`, never `ready`.
5. **A pin is compared with the files**, at each reading, by the hash of every file of the release. A
   hash is remembered while its file stays the same.
6. **One answer has one ceiling** for each thing it reads: names in a folder, characters, forms,
   releases, files looked at, bytes parsed, bytes hashed. One that is reached is in `limits`, and a
   release past it is `not-checked`. A record over 512 KB is not parsed. What cannot be read is said
   where it is, and fails nothing around it.
7. **A path is relative to the level its entry names in `at`**, whose file routes serve it. No answer
   has a path of the machine.

## Consequences

- A client draws a character, its rig with its clips, a cast and a set with no folder walked and no
  rule of its own.
- A person who keeps a character or a release on another disk through a link sees that it is a link and
  not what it holds, while the agent's tools go on using it. Making the two one rule is ADR-0097's open
  question.
- The first reading of a cast whose releases are large takes as long as hashing them; the later ones do
  not.
- A character past the ceiling cannot be asked for: there is no paging. 500 a level is far above what a
  library has; a client says that there are more.

**Left open:**

- Making, changing and casting by a person, and releasing a form.
- A place at a series' or a channel's level.
- A picture of a 3D file that was released with none.
