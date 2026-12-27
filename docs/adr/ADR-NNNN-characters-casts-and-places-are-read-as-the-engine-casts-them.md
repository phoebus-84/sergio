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
6. **One answer has a ceiling for each thing it reads and for each list it says**: names in a folder and
   in all of them, characters, forms, releases, the lists of a record, files looked at, bytes read, bytes
   hashed, problems, and its own length. A folder is listed once in an answer. One that is reached is in
   `limits`, with where it was first and how many were left out, and a release past it is `not-checked`.
   What cannot be read, or is not of the kind it should be, is said where it is, and fails nothing around
   it.
7. **YAML is read apart from the process that answers.** Some short texts take their parser seconds. A
   record goes to a thread of `@studio/cast` (`readRecord`), which reads as the tools do: the keys of a
   mapping are looked up where the parser compares each with all, and a table of texts holds that the
   same is accepted and refused, in the same words. There are three lines. A record of up to 16 KB has a
   thread for its like, half a second each; a longer one, or one of an answer that has had a slow one, two
   others, and a time by its length; what is slow in either is begun again in the last line, one thread.
   A text that was slow is remembered by its hash, the latest 500 of them, and goes to the last line at
   once; one found broken there is answered from that memory, and one that could not be read is for a
   minute. So an ordinary list is read whatever else is asked over and over. An answer waits 10 s for its
   turns, and reads for 10 s, 5 s for one record. A thread that does not begin, or ends, is one record not
   read. A thread has 512 MB; the dearest text known of the longest that is read takes under 400 MB in its
   5 seconds. The length with every alias written out is measured before a record is held to its schema,
   which looks at what an alias stands for each time.

   **Where this is not what the tools say.** They have no such limits, so for a record past one of them
   the answer is *not known* where a tool goes on, or calls it broken: a `character.yaml` or a `cast.yaml`
   over 256 KB, one that takes over 5 s or more memory than a thread has, one whose turn did not come,
   and one that, with its aliases written out, is over 1 MB. Under Bun, which allows deeper nesting than
   Node, a deeply nested record can be read here that a tool run by Node refuses.
8. **The work ends with who asked.** Every look, listing, reading and hash takes the request's signal.
9. **A path is relative to the level its entry names in `at`**, whose file routes serve it. No answer
   has a path of the machine.

## Consequences

- A client draws a character, its rig with its clips, a cast and a set with no folder walked and no
  rule of its own.
- A person who keeps a character or a release on another disk through a link sees that it is a link and
  not what it holds, while the agent's tools go on using it. Making the two one rule is ADR-0097's open
  question.
- The first reading of a cast whose releases are large takes as long as hashing them; the later ones do
  not.
- A YAML record over 64 KB has a thread begun for it, which takes a fraction of a second; a shorter one shares
  one that is kept.
- A character past the ceiling cannot be asked for: there is no paging. 500 a level is far above what a
  library has; a client says that there are more.

**Left open:**

- Making, changing and casting by a person, and releasing a form.
- A place at a series' or a channel's level.
- A picture of a 3D file that was released with none.
