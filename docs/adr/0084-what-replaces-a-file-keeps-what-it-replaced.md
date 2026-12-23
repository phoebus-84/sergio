# ADR-0084: What replaces a file keeps what it replaced, whoever does it and whatever its size

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0065](0065-a-text-file-is-written-and-read-through-the-gateway-in-one-way.md) (what
is kept, and how a restore is written) and
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (what a `file-changed`
line says, and what it offers to undo). Builds on
[ADR-0077](0077-one-file-one-key.md) (a file's one key and store). Extended by
[ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md): what the agent
writes by itself in a turn is in the history too. What to prune of what is kept is
settled by [ADR-0094](0094-a-person-frees-the-space-of-what-is-kept.md).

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
- **A holder that lost its lock changes nothing.** A process frozen past its lease, or
  whose renewals stall, is refused as one that never got the lock (`busy`). See
  [below](#a-lock-that-is-lost).
- **A file given on disk is the caller's until the change is made.** It gets a second
  name in the unit (a hard link, or a copy from another file system) and is removed
  last, so a failure leaves it where it was. A link, or what is no regular file, is
  refused.
- **A step.** The lines of one request share its correlation id. A client undoes the
  step by asking the undo of each entry that has it, newest first, under one new id.
  There is no route that undoes a step whole: each undo keeps its own guard, and one
  refused leaves the others made.

### A lock that is lost

No file system compares a lock and renames a file in one step, so a holder can always
be stopped between asking whether it still holds its lock and renaming. The order of a
change makes that harmless. It takes the lock; removes any `.sergio-write` that a change
of the same file left; keeps what the file holds; makes the new file beside it; asks the
lock (its own token still in the lock's file, and its lease not run out); renames.
Whoever takes the lock after the question removes the new file before keeping anything,
so the late rename finds nothing to rename and fails. What a rename replaces is
therefore what was kept, even when a lock is lost, and a line's `previous` is what was
replaced. A lock lost just after the rename leaves a change that was made, with its
line, which can come after the line of the change that followed it.

Where nothing was at the path, nothing was kept, and the new file is given its name only
if that is still free (a hard link, which replaces nothing), not by a rename. So a late
one never replaces what came there, an editor's file included.

A delete has no new file to remove. It moves the file, or the folder whole, beside itself
under a name that says it may come back (`.sergio-removing`), asks the lock again, and
gives it a second name that says the delete stands (`.sergio-removed`). Then it writes the
line, and then it removes it. Whoever takes the lock before the second name, for the file
or for one in the folder, puts back what was taken before reading anything, and the second
name then fails: the delete is refused, and the file is there. A folder made again
meanwhile is given back its files one by one; one that has another in its place is kept in
`.revisions` as that path's earlier content.

A move makes the file ready beside its new place, as a write does, gives it its name only
if that is free, and removes the old name last, and only if it is still the file it moved.

What is left:

- A **folder's move** is one rename, asked of the lock just before. Stopped between the
  two, it is still made, and takes along what was written in the folder since. It
  replaces no file and no folder that holds something, and its line says it.
- A move stopped after its file has the new name is made, whoever has the lock by then.
- On a file system **without hard links**, "only if it is free" is a look and then a
  rename: a process stopped exactly between them can replace what came there.
- An **editor**, which takes no lock, can still write over, or be written over, in the
  time between a file being kept and being replaced.

**Two clocks.** Processes compare a lock's time through its file, by the wall clock,
the one clock they share, and it can jump. A holder measures its own lease by its
monotonic clock.

- Ahead (a machine that slept): a live holder's lock looks lapsed and may be taken. We
  accept it: the holder finds its token gone and is refused, which costs a retry and
  loses nothing. Waiting to be sure would delay every change after a crash.
- Back: a dead holder's lock would last as long as the clock went back. A waiter also
  takes a lock it has itself seen unchanged for a whole lease, by its monotonic clock:
  a live holder renews three times in one.

A renewal that fails is tried again until the lease runs out; from then on the holder
has lost its lock, whether or not another took it.

### What a crash leaves

The next change of the same file removes, under its lock, what a stopped one left of it:
`.<name>.<pid>.<n>.sergio-write` beside the file, `.keeping.….sergio-write` in its
folder of `.revisions`, and `.….sergio-removed`. It puts back a `.….sergio-removing`, as
does a change of any file in that folder. Another file's are left alone: a live writer may
hold them. So these can still be left:

- all of them, for a file that is never changed again. But a file or a folder whose
  delete was killed before it was certain is put back by the gateway's next listing of
  its place (`GET …/files`), once the lock is free: a listing never waits for one. Not
  one whose name was so long that the hidden name holds a hash of it: only its next
  change finds it. No listing shows a hidden name;
- a file's `.locks/<hash>.lock`, until a change that meets it after it lapsed, and a
  `.lock.reclaim` beside it;
- a change with no line in the journal, when the crash came between the two;
- a caller's `temporary`, when it came between the rename and its removal: it is then
  a second name of the unit's file.

## Consequences

- **Nothing bounds what is kept.** `.revisions` is never pruned, and it now holds large
  files: each replacement of a 2 GiB clip can cost 2 GiB (nothing, on a file system
  with reflinks, until the copies differ). The same content kept twice of one file at
  one time is one copy; at two times it is two. What to prune, when and who decides is
  left open, and should be decided before the tools that generate media write through
  this.
- A change of a large file takes the time of its copy, with its lock held.
- **The wait of 35 s is for one change, not one request.** Requests for one file queue
  in the process's memory first, and each then waits for the lock in full: the third in
  the queue can answer after three waits.
- **Large copies slow the whole gateway.** They share its few file threads: with five
  2 GiB replacements at once, a `stat` in the same process waited 2.8 s. Renewals wait
  there too, so a gateway starved for a whole lease (30 s) refuses the changes it has under
  way, and loses none.
- A crash while a lapsed lock is being removed leaves that removal's own lock
  (`.lock.reclaim`) for up to 30 s. The spend ledger, which waits 5 s, can refuse until
  then.
- A unit's `.locks/` is refused to a caller, as its journal and `.revisions` are
  (`EngineRecord` `locks`).
- A library's root has a `.locks` folder, empty when nothing is being changed. The
  watcher says nothing of it.
- `@studio/contracts` is 0.15.0, and it **breaks `UnitJournal` both ways**: its schema
  rejects the answer of an engine at 0.14.0 or before (v0.8.0's), which has no `undo`,
  and theirs rejects 0.15.0's, which has one they do not know. Their readers also count every
  line that says `fromNothing` as malformed. A client pinned to an older contracts
  version must move to the engine's own version, together with the engine.

**Still outside this rule:**

- the agent's tools, which call nothing here yet: the next change (its own writes of files
  are found when its turn ends, ADR-0090);
- a manifest and a cut, which are changed by their own routes and keep no earlier state;
- the engine's other writers of a unit's files (a render, a stage's outputs, footage
  brought in, an asset selected);
- a folder deleted with what is in it, which keeps none of it, and a move, which has no
  undo;
- a new file (`created`, or written or uploaded where nothing was): the line says it is
  from nothing, and no undo is offered for it yet.
