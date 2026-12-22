# ADR-0084: What replaces a file keeps what it replaced, whoever does it and whatever its size

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0065](0065-a-text-file-is-written-and-read-through-the-gateway-in-one-way.md) (what
is kept, and how a restore is written) and
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (what a `file-changed`
line says, and what it offers to undo). Builds on
[ADR-0077](0077-one-file-one-key.md) (a file's one key and store).

## Context

A person undoes from the history: an entry says what to ask to put back what it
changed. It could only for some files. One over 8 MiB, the limit of a text, was
replaced or deleted with its size recorded and its content gone, and a restore over one
destroyed it. An upload kept nothing. A delete undone could not be done again. An
episode's journal offered no undo at all. In a studio the files that matter most, a
picture, a voice, a clip, are the large and the uploaded ones.

Keeping the previous content, writing the file and journaling the change were three
steps in the gateway's routes, under a lock in the gateway's memory. The agent's tools
write the same units from another process, and could reach neither.

## Decision

**What replaces or deletes a file of a unit keeps what the file held, whoever does it
and whatever its size and type, and the journal's line names what was kept.**

- **One function.** `@studio/contracts/src/file-history.mjs` writes, restores and
  deletes: it takes the file's lock, checks the revision, keeps the previous content,
  puts the new one in place whole and appends the line. It takes bytes, or a file
  already on disk, moved in. The gateway's routes call it, and keep, write or journal a
  file's content themselves nowhere else. It is in the contracts because the gateway
  and the agent both depend on them, and the journal's writer and the spend ledger,
  with its lock, are there already; a workspace of its own would have held this alone.
- **Any size.** The previous content is copied on disk (a reflink where the file system
  has one, a streamed copy elsewhere) and hashed as a stream, never read whole into
  memory. A file that cannot be kept is not changed: the change fails. 8 MiB stays the
  limit of a text read or written as one.
- **A restore is a change.** It keeps what it replaces, and is written through a
  temporary file and a rename.
- **From nothing.** A line whose change found nothing at the path says `fromNothing`.
  The undo of a `restored` line that says so is a delete guarded by the revision the
  line left (`DeleteFile`), so a delete can be undone and done again.
- **One change at a time, across processes.** A file's lock is in memory, as before,
  and a file in the library's `.locks/`, by the means of the spend ledger: made with
  `wx`, holding until a time, renewed while held, taken by another once it lapses. A
  folder's holds what is in it. It is a lock among the engine's processes on one
  machine, not against an editor, nor between two machines sharing a folder.
- **A step.** The lines of one request share its correlation id. A client undoes the
  step by asking the undo of each entry that has it, newest first, under one new id.
  There is no route that undoes a step whole: each undo keeps its own guard, and one
  refused leaves the others made.

## Consequences

- **Nothing bounds what is kept.** `.revisions` is never pruned, and it now holds large
  files: each replacement of a 2 GiB clip can cost 2 GiB (nothing, on a file system
  with reflinks, until the copies differ). The same content kept twice of one file at
  one time is one copy; at two times it is two. What to prune, when and who decides is
  left open, and should be decided before the tools that generate media write through
  this.
- A change of a large file takes the time of its copy, with its lock held.
- A library's root has a `.locks` folder, empty when nothing is being changed. The
  watcher says nothing of it.
- `@studio/contracts` is 0.14.0. An older reader that holds lines to its own schema
  counts one that says `fromNothing` as malformed, as with any new field of a closed
  shape.

**Still outside this rule:**

- the agent's tools and its own writes of files, which call nothing here yet: the next
  change;
- a manifest and a cut, which are changed by their own routes and keep no earlier state;
- the engine's other writers of a unit's files (a render, a stage's outputs, footage
  brought in, an asset selected);
- a folder deleted with what is in it, which keeps none of it, and a move, which has no
  undo;
- a new file (`created`, or written or uploaded where nothing was): the line says it is
  from nothing, and no undo is offered for it yet.
