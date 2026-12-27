# ADR-0129: A person casts by the functions the agent does, and a cast is kept as any file is

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0052](0052-a-character-is-a-record-and-takes-any-form.md) (a cast pins a release),
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) (files the agent does not change by
hand) and [ADR-0120](0120-characters-casts-and-places-are-read-as-the-engine-casts-them.md), whose
reading it writes on, and which left casting by a person open. Amends
[ADR-0118](0118-a-series-and-a-channel-have-a-history-of-their-own-files.md): a film's cast had no
history.

## Context

The agent casts with `pva_cast`: it gives a role to a character, pins the release of the form it
wears, and moves it to another release. A person could do none of it from an application, but by
writing `cast.yaml` as a text, with a hash to copy by hand.

A series' cast was kept when it was replaced; a film's and a scene's was not. And the file routes
took any text for a `cast.yaml`, from either credential, while the agent's tool holds what it writes
to the characters and the releases there are.

## Decision

1. **`PUT` and `DELETE {level}/cast/:role`**, for a series, a film and a film's scene, take what
   `pva_cast` takes of a role: the character, the form, the release, and the part's name, standing,
   voice and note. They answer the role as `GET {level}/cast` says it. Moving a role to an earlier
   release is casting it again with that release named. They are a person's: the agent's credential is
   refused, and has its tool.
2. **What a casting makes of a cast is written once**, in `@studio/cast` (`recast`, `withoutRole`),
   and reads no file. The tool hands it what it read, and the gateway what a `HeldReading` read, with
   that reading's ceilings and no link followed. Which character an id means is `findCharacter`'s for
   both: a series' own hides the whole of the channel's.
3. **A person names a character by its id alone**, as their level sees it. Another owner's
   (`owner/id`) is cast by the agent, and is shown and left as it is here.
4. **Every change names the state it was made on.** `GET {level}/cast` says the `revision` of
   `cast.yaml`, and a change sends it back as `expectedRevision`, null for no file. It is required: one
   made on another state is refused 409 with the revision there is. The agent's tool names none, and
   does its change again on what it then finds.
5. **One function writes a cast** (`writeCast`), through the history: what is replaced is kept, the
   change is a line of the level's journal with who asked, and it is undone, or an earlier cast put
   back, by the routes every file has. In a film and a scene too. A cast that would say the same is not
   written.
6. **What is not a cast is left as it is.** Nothing is written over a `cast.yaml` that cannot be read as
   one, nor, for a person, where it or its level's folder is a link.
7. **`cast.yaml` is changed for the agent by casting alone.** The doors know it by its place, whatever
   name or link leads there, as they know a reference picture's record: the file routes refuse the
   agent's credential, and so does any tool that writes there without saying that it casts. A person's
   credential writes it as any file. A series or a scene that the agent renames, sets aside or deletes takes its cast with
   it; a folder that would become one with a cast in it is a person's to bring.

## Consequences

- `CastRead` has one more required field, `revision`. The schema is closed: **a client pinned to an
  earlier version of the contracts refuses `GET {level}/cast`**, and moves with the engine.
- An application moves a role to v2 and back in one request each, and shows what changed since it read.
- A client that writes `cast.yaml` with the gateway's token is refused, 403 `operator`.
- `castRole` and `uncastRole` of `@studio/cast` answer a promise, and `inCast` is gone.
- The comments a person wrote in a `cast.yaml` are lost when a role is cast, as they were. The text
  that had them is among the file's versions.
- A role whose release was removed from the disk can be cast to it, as with the tool: the answer says
  `broken`.
- An episode has no cast of its own. Its roles are its series', so a change here is one for every
  episode of the series.
- A level whose folder is a link is read, and is not cast in by a person, though the agent's tool does.
- An agent that writes files with a shell is not held by this, as by no door of the engine.

**Left open:** making and changing a character by a person, and releasing a form.
