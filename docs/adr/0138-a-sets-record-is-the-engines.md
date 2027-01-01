# ADR-0138: A 3D set's record is the engine's, a film's as a shared place's

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0057](0057-atlas-builds-location-sets-behind-world-capabilities.md) (where a film's jobs are noted, and what stopping one does) and
[ADR-0137](0137-the-3d-sets-of-a-channels-and-a-series-places.md) (its points 4, 7 and 8).

## Context

`set.json` says what a 3D set holds, what each step was made by and is taken to have cost, and by which ids the next step asks for it.
It was a file of the work, which anyone may write. So nothing could be decided by it, and ADR-0137 kept who pays and what is under way
elsewhere, for the places of a channel and of a series alone. A film's sets had jobs noted in the set itself, by another road, with rules of
their own for a job that failed, for two who ask at once and for a call cut off.

## Decision

1. **`set.json` is the engine's record** (`place-set`), of a film's place, a channel's and a series'; so is what is in a set's `jobs/`, where a
   film's jobs were noted. The tools that make a set write it, by one writer, and read it, by one reader. No route of files writes, moves or takes
   it, for the agent or for a person, nor does any other tool. It is read as any file.
2. **One that is not what the tools write is refused in words**, and never written over: nothing is asked for by a record that cannot be read.
   So is one that is kept through a link in a folder that is no set's.
3. **A set's folder is still moved, renamed and deleted whole**, and so is its place's, **but not while a job is noted for the set**: the job is noted by those names, and by another the
   set would have none and its step would be paid again. The routes of files refuse it for the set's folder, its place's and any round them below the level, and refuse a folder moved to where such a set is, to the agent and to a person
   (`409 SET_JOB_UNDER_WAY`), saying which job and what frees it: it is collected, stopped or given up. The notes are not moved with the folder instead, since two things cannot be moved as one, and a note lost between them is a job lost.
   A job is noted under the lock that a move holds, so that of the two one is first. A level moved whole takes its notes with it. Nor is a set made of a folder that was none.
4. **The files beside the record are ordinary files**: pictures, splats, meshes, `posed.json`, a `views.json`. Of the two that a later step is asked for by,
   the record keeps the hash, and a file that is another is refused before anything is asked for. A step whose file is not there may be made again, whatever the record says: the posed frames too, for which the pictures are sent again and paid again.
5. **The record is in no history of files, and no undo puts it back.** What an undo of a step puts back or takes away is its files. A line of before that says a
   `set.json` is offered no undo, and an undo of that whole step as one is refused, with nothing changed; each other file of it has its own. What is lost is the way back to what the record said earlier: the id and the taken cost of a step that was made
   again are then in its `provenance/` alone.
6. **A film's steps go by the same road as a shared place's**: the same note before the request leaves, the same request sent again under the same name
   after a call that was cut off, the same rules for money, the same counts of what ended and what was made. A film's jobs are noted in
   `.place-jobs/<place>/<set>/<step>.json` of the film (`place-jobs`). Two things are a film's still: it pays for itself, and each of its steps has a job of its own, so two of them can be made at once.
   Two calls for one step are one job and one payment.
7. **What was never sent is known, and does not wait for whoever noted it.** A job is noted, then its request is written, and last, just before the request leaves and only
   while the note is there still, it is written down that something may have been sent on its reservation: in a file of its own, made once and never written again, so that no other writing loses it. So a job noted on this machine whose reservation is not
   written down was never sent. Whoever asks next lets it go and gives its money back; the one that noted it goes on with it on the same money, unless
   its request is not there, something else is asked for or the step was made meanwhile. Stopping it, or giving it up, gives the money back too, and it does not wait for the day after which
   a request is not sent again. A process that wakes to find its note gone, or the set no longer its own, sends nothing: it looks at both, and at the set once more after that writing.
8. **That a job was made is one writing** with the name by which the provider had it, before its note is marked over. So nothing gives money back for a job that was made.
9. **Stopping is the same for both.** A job that had finished stays to be collected. One that the provider refuses to stop is kept until it is collected or given up (`giveUp`), which a film
   now has too. One that ended with nothing made can be asked for again, as a new job.
10. **Nothing is migrated.** A `set.json` of before has the same shape and no hash: it is taken as it is. A job noted in a set's `jobs/` is taken over by the next call at that step, for its
    operation alone: it is collected, and nothing is sent for it. The ledger is believed before the note: a reservation is closed only when it is of this very set, at the amount
    the ledger has. A note that names no operation is refused in words, and is left there until a person lets it go (point 12).
11. **A person sees a set's jobs and closes them by the tool that Sergio has**, `pva_location_sets`, run at the film or at an episode by `POST {unit}/tool-runs`: the same functions, and no route beside them. Each job is said with its step, who
    asked for it, its price as the engine has it, and where it stands at the provider as it was asked then, with when. It is stopped at its provider, or given up without asking it. That is somebody's word, and is said as such, on the ledger too when its money was still open, and never as an
    end. A job is closed where it was asked for: what it set aside is of that film or that episode. When that episode is no more, any that sees the place closes it, and no ledger is touched.
12. **A job that cannot be read is let go by a person alone** (`free`): its note, or what is known beside it. That is what was read and is no note, or is no regular file; when the disk does not give it now, nothing is changed and it is asked again. The engine says why it could not be read, asks nobody, and gives nothing back, since a job may run. The agent is refused, and told to ask.
    What can be read is not let go so: it is collected, stopped or given up, and a job whose note is whole stays when only what is known beside it is let go. A set is held by a note of either form, a film's or a shared place's, at every level: no file of the folder decides whether it is.

## Consequences

- A film whose steps all come out has the ledger it had: the same lines, in the same order, for the same amounts. A reservation says besides which set it is for.
- A film's request is what it was, under another name (`Idempotency-Key`): the name has the count of the jobs that ended, and the hash of the request. So a request that an earlier version sent, and whose
  answer it never heard, is not known here: asked for again it is a new job, and what was set aside for the first stays counted. A film's running jobs are collected before the engine is updated.
- For the same reason a step that an earlier version made, and whose file was taken away, is made again as a new job and a new payment. One made since comes back for nothing when the very same request is sent.
- A set renamed on the disk while its job runs is not refused by anybody: by its new name it has no job, and the step is paid again. Its old name put back, the job is collected. So it is with a move that is stopped
  between its last look and the renaming, which it still does when it wakes.
- A job whose request may have left is paid when its step is made without it, whether or not the provider was heard to have it. A call cut off after that is written and before the request leaves is so counted for a job that never was: too much, and never too little.
- A set that has a second name through a link in the same film is two sets here: a step under way by one name is paid again by the other.
- A film, a series or a channel deleted whole while a job runs takes the job's note with it, and the provider may still charge for it.
- A film's job that failed is paid once, or given back, by the rule of a shared place's; the step can be asked for again.
- A person mends a `set.json` on the disk alone, and at their own risk: what is changed there and is still a whole record is believed.
- A file of a set can be put back by a person, from the versions kept or from elsewhere, and the record then agrees with it again if it is the file it was.
- A folder with a `set.json` that was put aside elsewhere in the library, or copied in by the file routes, is not made a set again by them. Within the `sets/` of a place it is moved freely.
- `set.json` travels with a channel, as it did. A film's jobs do not, now: they are collected on the machine whose ledger has their money, as a shared place's are.
- An earlier version of the engine sees no film's job that this one noted, and asks for its step again: a job under way is collected before going back.
- A set let go may have a job running. Asked for again with the very same request, its step gets that job by its name, and the ledger may count it twice, as it was set aside twice; with any other it is a second job.
- The way of point 11 goes by a place that can be used. One whose own record is broken is mended first. A channel's place is closed at an episode of it: a channel with none has nobody to do it.
- What the provider said of a job is not kept: it is asked for each time.
- A letting go that is stopped after its last look, for longer than it holds the set, can take away the note of a job begun meanwhile. The ledger then counts a job more than once, and never too little.
- Left open: a person's way to close money that stays open for a job not known on this machine; what a step costs in `pva_estimate_cost`; no tool deletes a set.
