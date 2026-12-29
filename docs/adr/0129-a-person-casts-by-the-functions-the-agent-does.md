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
3. **A person names a character by its id**, as their level sees it, its own or that of the level above;
   `owner/id` names one of these two owners as well. Another owner's is cast by the agent. A person
   may send it back for the role that holds it, so that what a client read is what it writes and the role
   moves to another release of the same character; for any other role it is refused, and said what to send.
   **A film's scene is changed in its own cast.** `GET` shows a scene the film's roles too (`castAt`,
   ADR-0120). One of these is given anew for the scene, by a person or the agent, and begins from the film's: its
   name, standing, voice and note stay unless given anew, and are the scene's from then on. While the film's cast
   cannot be read, or has a byte that is not UTF-8, there is nothing to begin from, and the role begins bare. Where the
   film's `cast.yaml` is a link to a good file, the agent's tool follows it and begins from the film's role, and a
   person's change, which follows none, begins bare. The character is sent back as it was
   read, but a bare id is looked for from the scene: where the scene has a character of its own of that id, it is that one,
   as `found` says, and `owner/id` names the film's. To take the role out is the film's, and refused at the scene with
   that said.
4. **Every change names the state it was made on.** `GET {level}/cast` says the `revision` of
   `cast.yaml`, and a change sends it back as `expectedRevision`, null for no file. It is required: one
   made on another state is refused 409 with the revision there is. The agent's tool names none, and
   does its change again on what it then finds.
5. **One function writes a cast** (`writeCast`), through the history: what is replaced is kept, the
   change is a line of the level's journal with who asked, and it is undone, or an earlier cast put
   back, by the routes every file has. In a film and a scene too. A cast that would say the same is not
   written.
6. **What is not a cast is left as it is.** Nothing is written over a `cast.yaml` that cannot be read as
   one, or over one with a byte that is not UTF-8, which would be lost; nor, for a person, where the file is a
   link. What a cast says beside its roles, its note and its metadata, stays. One that would be longer than a
   cast that is read (256 KB), or is nested too deep to be written out, is refused before anything is written,
   whoever casts. For a person the text is written out by the thread that reads records, since a few thousand anchors
   take seconds.
7. **A level whose folder is a link its owner made is cast in as any**, by a person as by the agent: the
   file routes write there, and it is a level (ADR-0097). So one series can have two names. Of two changes
   at once, one by each name, made on one revision, one is made and the other refused 409. The journal is the
   one in the folder, and its line names the level by the name that was asked. A character is looked for from the
   name that was asked: in the series, and then in the channel it was asked under.
8. **`cast.yaml` is changed for the agent by casting alone.** The doors know it by its place, whatever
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
- A bare id is the nearest owner's: sent for a role that holds the channel's character, it gives it to the series' own
  of the same id once there is one. A role that held another owner's and was given to this level's is brought back by an undo or an
  earlier version.
- `!!binary`, `!!set` and whole numbers past 2^53 in the metadata are not kept as they were written.
- The comments a person wrote in a `cast.yaml` are lost when a role is cast, as they were. The text
  that had them is among the file's versions.
- A role whose release was removed from the disk can be cast to it, as with the tool: the answer says
  `broken`.
- An episode has no cast of its own. Its roles are its series', so a change here is one for every
  episode of the series.
- A role taken out leaves the shots filmed with it, and what they say of who played it, as they are, and the
  answer does not name them.
- Nothing marks a role as cast by a person but the journal's line: the agent can cast it again.
- A step in a film or a scene is undone at its unit's address, and one in a series at the series' (ADR-0118).
- A film's characters still have no history (ADR-0118).
- An agent that writes files with a shell is not held by this, as by no door of the engine.

**Left open:** making and changing a character by a person, and releasing a form.
