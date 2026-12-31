# ADR-0134: A person makes and changes a character by the functions the agent does

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0052](0052-a-character-is-a-record-and-takes-any-form.md) (a character is a record, and a release is
never edited), [ADR-0120](0120-characters-casts-and-places-are-read-as-the-engine-casts-them.md), whose reading it
writes on, and [ADR-0129](0129-a-person-casts-by-the-functions-the-agent-does.md), which did this for a cast. Amends
[ADR-0118](0118-a-series-and-a-channel-have-a-history-of-their-own-files.md): a film's characters had no
history.

## Context

The agent makes a character with `pva_create_character` and changes it with `pva_update_character`. A person
could do it from an application only by writing `character.yaml` as a text. What a change replaced was kept in a
channel and in a series, and not in a film. And what a client read of a character did not say the state it was
read at, nor whose likeness it is, so it could not send a change back safely.

## Decision

1. **`POST {level}/characters` makes one and `PATCH {level}/characters/:id` changes one**, of the level itself: a
   channel, a series, a film or a film's scene. They are a person's: the agent's credential is refused, and has its
   tools. They answer the character as `GET {level}/characters` says it.
2. **What a change makes of a character is written once**, in `@studio/cast` (`changedCharacter`), and reads no
   file. The tool hands it what it read, and the gateway what a `HeldReading` read, with that reading's ceilings and
   no link followed.
3. **A change names the state it was made on.** Each character read has its `revision`, and a change sends it back as
   `expectedRevision`: one made on another state is refused 409 with the revision there is. A making names none, and
   never overwrites: an id that is taken is refused, whatever is there. A text that is there without a
   record, `character.md` for one, stays.
4. **One door writes a character** (`inCharacter`), for a person and for the agent, its releases included. What is
   replaced is kept, and what is written together is one step, undone whole. It is so in a film and a scene now, in the
   journal of the film or of the scene; there an agent's turn may be open, and what a person writes is told from what
   the agent wrote by itself. A change that says the same writes nothing.
5. **A person changes** the name, the summary, the nature, the status, the voice, the likeness, the tags, the default
   form, and of a form it has the title, the description and the release a new casting takes. `null` takes away. A
   likeness is sent whole, with what permits it: there is none without a permission. A voice is its key, and what else the record
   says of the voice stays, for the agent's tool too. A release's own record is in no request.
6. **What is not a character is left as it is.** Nothing is written over a `character.yaml` that cannot be read as
   one, or with a byte that is not UTF-8, nor through a link. One that would be longer than one that is read (256 KB) is refused.
7. **`character.yaml` is changed for the agent by its tools alone**, as `cast.yaml` is (ADR-0129). It says what was
   released, by a hash of its files, which is what "a release is never edited" stands on. The doors know it by its
   place, whatever name or link leads there: the file routes refuse the agent's credential, and so does any tool that writes there without
   saying that it keeps a character. Its place is held whole, as a cast's and a place's are (ADR-0133): no folder is made there either. A person's credential writes it as any file. It goes with a series or a scene that the agent
   renames, sets aside or deletes. Its texts, and the files of a form that is being made, stay the agent's to write.
8. **A release's folder is held by its hash**, and by no door: it may be any folder of the character, and the agent puts
   its files there before it records them. No tool writes in one that is on record. A file of it changed by the file
   routes is kept as any is, and until it is put back the release is not what was released: every role that has it reads `broken`.
9. **A series has its own copy of its channel's character by one act**, `POST {level}/characters/:id/copy`, a person's; a
   film's scene, of its film's. The rule of who is found stays `findCharacter`'s: the whole of the
   series' own hides the whole of the channel's, with its voice and its other forms. So the copy is whole: the record to the
   letter, the texts and files it names, and its releases. A release is a folder inside its character's own, and its record
   cannot name one elsewhere, so the files are copied and each release is held to its hash as it is. What a role pinned is
   then in the copy too, under the same hash. It is made aside and given its place by one rename, on the state of the other
   that the person read; never over anything. It is refused whole where a release is not what was released.
   The history says it as one step, and `copiedFrom`, in the line of the record, what it is a copy of.
10. **A person publishes a rig or a model of a unit by the agent's own tool**, `pva_release_model`, on the list of the tools a
    person runs (ADR-0085). Of its parameters `character` is an id alone for a person: of the unit's series or its channel, or of the
    film or the scene; one that names an owner too is refused, whoever that is. The agent keeps what it had. The exam, the
    sheet and the rule of the clips are the tool's, for both. A release is made in the staging of the level whose the character
    is, hashed there, and given its folder and its record at once: both, or neither. One that would say what the newest release of
    the form says, file by file, is not made again, for the agent too: the answer names the one there is. The gateway runs
    it in a process of its own (ADR-0093), since it reads and hashes tens of megabytes several times. It writes nothing in the unit: its
    files are lines of the level whose the character is, and the step is undone there.

## Costs

- **A copy takes the space of every release of the character again**, all versions of all forms, where the disk cannot share the
  blocks of a file with its copy (APFS, Btrfs and XFS can; ext4 and NTFS cannot). A rig is tens of megabytes, and a character with ten
  releases some hundreds. A shared channel carries both.
- One of more than 2 GiB, its releases and the files its record names together, is not copied: that is what one reading compares.
- The files are read once more to be hashed, twice in all: the request lasts as long as that takes.

## Consequences

- `SeenCharacter` has two more required fields, `revision` and `likeness`. The schema is closed: **a client pinned to
  an earlier version of the contracts refuses `GET {level}/characters`** when there is a character in it, and moves
  with the engine. And the other way about: a validator of this version refuses the list of an earlier engine, which lacks them.
- A character made in a series with the id of one of its channel's hides that one there, as `hides` says; the roles
  that name it by that id are then the series' own.
- A retired character stays cast where it was: the status says it to people, and nothing reads it as a refusal.
- A film's journal has lines it had not: a character made, changed or released there.
- The comments a person wrote in a `character.yaml` are lost when it is changed, as they were. The text that had them is among
  the file's versions.
- An episode has no characters of its own. A change here is one for every episode whose series sees the character;
  what is filmed stays as it is, and a role keeps the release it pinned.
- `voiceProfile: null` of `pva_update_character` takes the voice's key away, and no more its sound or its note.
- A person adds no form, nor what a form can do: that comes with a release.
- A client that writes `character.yaml` with the gateway's token is refused, 403 `operator`; so is one that moves or
  deletes the folder of a character, or the folder of them all, or makes a character of a folder that has a record. A person does it.
- Each look the doors take at a library lists the folder of each character too. What did not change since is not listed again.
- A character is not deleted by a route of its own. A making undone leaves its folder, empty, which is no character.

- A copy whose process is killed before it has its place is not there at all: what was made aside is swept by the next that makes something
  aside in that level, 30 seconds later or more. One killed right after is there whole, and the journal has no line of it: it is not
  undone, and a person deletes it.
- Later changes of the channel's character do not arrive in a series' copy, and nothing brings one to the other. To go back to the
  channel's, the copying is undone, or a person deletes the series' folder.
- A role that names the channel's as `owner/id` keeps that one.
- `FileChangedData` of a journal may have `copiedFrom`. The schema is closed: a client pinned to an earlier version refuses a journal
  with such a line.

- A run of the release that is killed between the folder and the record, which follow each other with nothing read between, leaves a
  folder that no record names. The next release takes the number after it, and no role can have it.
- What an earlier version was making as it was killed, `.<release>.making-<process>` beside a form's releases, is swept by nothing: the
  name alone does not prove that its process has ended, on a machine that may be another. It is in no record, and a person removes it.
- A character whose folder is on another disk than the rest of its level is refused a release, with that said.
- A run begins some seconds later than the agent's call does, for its process.

**Left open:** overriding one form alone; recording a form of another medium by a person.
