# ADR-0120: Characters, casts and places are read as the engine casts them, following no link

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
   A film's scene answers too, because casting there looks in the scene and then in the film: for a
   character, and for a role. A scene's cast is its own roles and those of the film that it does not cast
   itself, each with the level that casts it (`castAt`); the tools that film a role choose it by the same
   function (`rolesSeen`).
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
   same is accepted and refused, in the same words. There are three kinds of line. A record of up to 16 KB
   has a quick one, 0.1 s each, for an answer that has had no slow one: a person's asks have theirs, and
   the agent's another. The rest go to the middle one, two threads, with a time by their length; what that
   gives up is begun again in the last one, one thread. In the middle and the last a person's asks and the
   agent's are served in turn, by the credential that asked. An ordinary record of up to 16 KB takes 1 to
   15 ms.
   **What a text cost is remembered** by its SHA-256, the latest 500. One that took over 50 ms goes to the
   middle line the next time, and one the middle gave up to the last. What came of it, the record or its
   first problems, is kept and given again when it is of 16,000 characters at most: 8 million characters
   in all, and some 40 MB of memory. One that could not be read in its time or its memory is tried again
   after a minute, and the answer says so. An answer waits 10 s for its turns, and reads for 10 s, 5 s for
   one record. A thread that does not begin in 10 s, or ends, is one record not read. A thread has 512 MB,
   more than was measured of any text of that length: 39 shapes, 400 MB for the dearest, which was still
   reading when its 5 seconds were over; one that takes more is one record not read. The length with every
   alias written out is measured before a record is held to its schema, and what its merges would copy
   before it is built, whether they are written as YAML 1.1 has them or by their tag.

   **What is left.** A person's list waits for nothing the agent asks in its quick line, and behind one
   read of the agent's at a time in the others. People's clients can still hold back each other, and the
   agent its own asks: three or more clients of one credential, each asking for a new slow text every
   time, can leave records of an ordinary list of that credential not read.
   They are said as `not-read`, with `waiting` in `limits`, and never as not there.

   **Where this is not what the tools say.** They have no such limits but one, so for a record past the others
   the answer is *not known* where a tool goes on, or calls it broken: a `character.yaml` over 256 KB, a
   record that takes over 5 s or more memory than a thread has, one whose turn did not come,
   and one that, with its aliases written out, is over 1 MB, or whose merges copy over 500,000 nodes. Under Bun, which allows deeper nesting than
   Node, a deeply nested record can be read here that a tool run by Node refuses.
   The one they have is of a `cast.yaml`: over 256 KB, or no regular file, they do not read it either, and
   they write none that long. A scene's that is there and
   cannot be read is never taken for none, or the film's roles would stand for its own.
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
  one that is kept. Five threads at most work at once in the process; one that is
  being ended can still be there for a moment beside them.
- A character past the ceiling cannot be asked for: there is no paging. 500 a level is far above what a
  library has; a client says that there are more.

**Left open:**

- Making, changing and casting by a person, and releasing a form.
- A place at a series' or a channel's level: [ADR-0133](0133-a-channel-and-a-series-have-places-of-their-own.md).
- A picture of a 3D file that was released with none.
