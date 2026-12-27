# ADR-0106: A result is chosen, and a run is undone, as one step of the history

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (what is replaced is kept,
and the lines of one step share an id) and on
[ADR-0105](0105-an-assets-generations-are-read-from-its-history.md) (the listing of generations).
Amends [ADR-0071](0071-a-library-file-is-served-to-a-signed-address.md): a kept version has an
address of its own under `/library/`.
Amends [ADR-0104](0104-a-tool-writes-and-probes-only-inside-its-unit.md): what `pva_register_take` replaces is kept in
the history, so a person may run it.

## Context

The listing of ADR-0105 says every result an asset has had. To put one back a client restored
the picture, then its record, and could stop between the two: a picture beside the record of
another. A run was undone line by line the same way. Several pictures of one prompt to choose
among were several runs, each taking the place of the one before. A line of narration spoken
again left the unit's take on the old sound. And a clip that was not in place was answered
whole, to a header an element cannot send: it could not be played from the middle.

## Decision

**A choice is a change of files, and is stored nowhere else.** The result, its record and what
was made beside it are put back from what the history keeps, in one step. Which result is in
place is told by the file's bytes, as before.

- **One function changes several files together or not at all** (`changeTogether`, contracts). It
  decides each under the locks of all, keeps what each holds, makes what each will hold ready
  beside it, and only then renames. A rename that fails puts back those before it, and nothing is
  said in the journal.
- **A step is written down before its first rename** (`journal/steps/`, an engine's record): each file, what it
  held, what it is to hold and where those bytes are. The record goes once the journal has said the step. No file system
  renames several files at once, so a process killed between two leaves some made: the record then says so. The listing
  and the journal answer such a step in `unfinished`, each file `done`, `owed`, `lost` (what it was to hold is no longer
  kept) or `changed`, with the request that finishes it (`finish`), or that drops it when it can be finished no more (`drop`), and what to tell a person (`message`); so do a film's journal and a series',
  for each of their units. A client guesses nothing. It is finished under its own id, as whoever asked for it, and
  can then be undone. Until then no other step is made over its files: it is refused, `STEP_UNFINISHED`, naming it.
- **The steps of a unit are made one at a time**, under one lock, so that whoever makes one knows that what is written down
  there was left. A file a step only counts on is checked under the locks as those it changes are: one that moved refuses the whole step.
- **A record is held to its schema, and its paths to the unit, before anything of it is told or done.** One that does not
  hold is `unreadable`: told by its name alone, it stops nothing, and is dropped by a request.
- **What is written down is bounded**: a unit keeps fifty steps left undone; past it, those that can be finished no more
  go, the oldest first. What is no record, and no record's content, is removed as the next step is made.
- **Freeing space keeps what a step left undone names**, and its plan says so (`step`).
- **`journal/` may be a link that stays in the unit**, as for the journal's own lines (ADR-0097). Where it leads out no step is made:
  a choice and an undo are refused, `FORBIDDEN`, and no result is `choosable`.
- **The same choice asked twice at once is one step**: the second caller is answered that it is in place.
- **What makes way for a result**: another format of the asset's name, so that no twin is left,
  and a record that is not this result's. Both are kept. The prompt's file stays: it holds the words being
  worked on, and the listing says each result's own.
- **A choice says what it was read at** (`expectedRevision`), and is refused when the file moved
  on. It is refused while a run makes the asset, whoever's: a person's run holds its name in
  `.locks/` as the agent's does, so that each process sees the other's.
- **A step is undone as one**: every file it changed goes back to what it held before it, the
  prompt too. It is a step itself, and undoing it makes the first again: there is no other redo. The undo of one line
  stays as it was.
- **A file changed since refuses the whole undo**, at the revision the step left: nothing is undone in part, and
  nothing written since is lost. The refusal says which file, and what changed it (`changedBy`: the step, who and when),
  or that the unit's history does not say it. It is the same of a choice, and of a step to finish.
- **Two lines say what a step is**, after those of its files: `result-chosen` and `step-undone`. A third, `step-dropped`, says
  that one left undone was given up, and by whom.
- **A run may make several results** where its tool can: `pva_generate_image` takes `count`, up to
  four. Each is a draw of its own, with its reservation, its record and its seed, and fails alone. `GET /api/tools`
  says it of each tool (`several`), null for one that makes one.
- **The first that is made is put in place, and the others are kept.** A stage, a cut and a series'
  compiler read the file: a run that left none would complete and give them nothing, or leave the picture
  of another prompt there without a word. The others are kept versions of the file that were never in
  it, and the journal says them (`kept`). A result has a number, by the order they were made.
- **A take follows its line of narration.** A take says the file it was registered from (`registeredFrom`), and is of that line.
  One that does not say it, from before this, is known by its sound, and only when no other line's file has the same.
  When the line is spoken again, or another of its results is chosen, the takes that were the
  file in place become the new one in the same step: their sound, their text and their voice. Their place in the unit stays,
  and their timing goes, for it measured another sound. A take that may be the line and is not shown to be (two lines had its sound, or its own is not the one that was
  in place) stays as it is, and the answer says which and why. `pva_register_take` writes through the
  history now, all or none, over the document and the line as they are when it is written: takes registered at once are all kept, and one registered
  as its line is spoken again, or another result of it chosen, is the new line. When the line changes while the registration is being made, it is refused, to be asked
  again (`line-changed`): the text given was for the sound it named. Registered from its own file, to change its text or its place, a take stays of its line.
- **A person may run `pva_register_take`.** ADR-0104 left it off the list of what a person runs, since nothing it replaced was
  kept. It is now, in one step that is undone as any other, so it is on the list. What a person reaches through it:
  - **It reads** one sound (`.wav`, `.mp3`, `.m4a`) of the unit the request names, wherever in the unit it is, a record only the engine
    writes among them, as the file routes read those. The place is asked with its links followed: a file really outside the unit is
    refused, and so is one in `.requests/`, which only the engine reads. The bytes are those of the file that was opened, up to
    256 MiB, held to the unit once it is open (`readCheckedFile`), and compared with what is at its place as the take is written.
    What is left: on macOS and Windows, which do not say where an open file is, a program of the same machine that swaps a folder
    for a link and back, at the read and again at that last look, could have a file outside read. A hard link in the unit is a file of the unit.
  - **It writes** the take's own audio, `assets/takes/<take>.<hash>.<ext>`, and `artifacts/narration/takes.json`, and takes away the
    audio the take had, in `assets/takes/`. Each place is asked before anything is made. A take's id is a name and no path.
  - **It cannot** write, replace or remove any other file but the history's own records, leave the unit's folder (a film's
    holds its scenes' and its shots'), run a command the caller names, or spend. The voice and its
    settings are written down as they were given, and nothing acts on them.
- **A kept version is played as a file in place is**: `/library/<unit>/.revisions/<path>/<id>`, signed the same,
  with ranges. The listing gives each result's `address`. `GET {level}/revisions?path=&id=` takes ranges too.
- **A person chooses and undoes by the gateway**, with the operator's key; the agent chooses by
  `pva_choose_generation`, which calls the same function.

## Alternatives considered

- **A file that names the chosen result.** Every reader of the picture would have to read it, and
  it would be wrong as soon as somebody wrote the file.
- **None in place until one is chosen.** See above: it breaks every reader of the file, for the
  sake of a client that can show the others anyway.
- **The results as files of their own names** (`s1-2.jpg`). They would be assets, found by the media
  index and offered to a cut, and somebody would have to clean them.
- **One request to the provider for several pictures**, where it takes a number. One price, one seed and
  one failure for all: none could be said of a result.

## Consequences

- A step left undone, one of whose files something else changed since, or whose bytes are gone or damaged, can be finished no more:
  `finish` is null, and `message` says how each file stands, that nothing is put back by itself, and that the step is dropped when a
  person says so (`drop`), or by the next result chosen, or step undone, over one of its files. Dropping changes no file. The journal then says first what it had made.
- Until a step left undone is finished, a picture can be in place beside the record of another. It is said, and not prevented: a
  tool, or a person's hand, writes those files as before.
- One stopped less than a lock's lease ago (30 s) on another machine, or whose process id was given again, is taken for one at work until then.
- A kept result is dropped by a person who frees space as any kept version is, and can then not be chosen: `choosable` is false.
- **The undo of a run of narration is refused once its take was aligned**: the alignment wrote the same
  document since. The refusal names the takes that changed since, says when they were aligned, and what to do instead: the result before is chosen,
  and its takes follow it.
- **A person's run whose gateway was killed reads `running` for up to 30 s**, the lease of the name it held, and `unknown` after: before,
  it was `unknown` as soon as a gateway was back. In that time its asset can be generated again, since the runs a new one is held
  to are the gateway's own, and those are gone; choosing a result of it is refused, `TOOL_RUNNING`, retryable.
- A take whose sound is not that of its line's file any more, cut since or left behind by a file written by hand, follows nothing: it is registered again.
- **Speech is not one step.** The line and its takes are written one after the other under their locks, so a process killed in the
  middle can leave the new line beside the old take, and no `unfinished` says it: the take is registered again.
- **Two speeches of the same line at once** could give a take the sound of the one that lost. It was not seen, and nothing rules it out.
- **Aligning a take still writes `takes.json` outside the history**, and can be lost, though it was answered as done, to a registration
  or a line spoken at the same instant. It is aligned again; a paid aligner is paid again.
- When the voice was given other words than the written ones (`spokenText`), new words are what it was
  given: the written text is a person's to change.
- Whoever holds a credential can sign the address of a kept version. It is what `GET {level}/revisions` answered to the same credential.
- The contracts change for whoever reads them closed: two kinds of line, a `change` a file's line had not, and new
  fields of the listing.

## Left open

- **Several results of the other tools.** A clip costs dollars and a line of speech takes the voice a turn each, so several at
  once is a decision of cost before it is one of files; and each tool places what it makes its own way.
- **Undoing, and finishing, a step from the agent's side.** Both put back a person's work too. The agent chooses the result it wants.
- **Aligning the take that followed its line.** A call of its own, that may be paid and may take a minute: not one to make for a choice.
- **Telling a run whose gateway was killed from one at work, at once.** Its name's lease says neither who holds it nor that they are
  gone; the record of a step does, by its process. The same could be asked of a run's name.
- **The alignment of a take through the history**, so that its undo, and what a refusal says of it, are those of any step, and none is
  lost. It is the next step, before anything more writes that document.
- **A read that waits on a pipe**: mended for a take's registration on 2026-12-24, below; what is left of it is there.
- **Saying an unfinished step on the event stream.** No process is there to say it when it happens: it is found by whoever reads next.

## Amendment: what is no regular file is not read (2026-12-24)

The last look at a take's source, under the locks, opened what was at its path and waited on it when it was a pipe; and a pipe standing
where the takes' document or a line's synthesis record should be held the process that read it. What holds now:

- **A revision is that of a regular file.** `revisionOfFile` opens without waiting and looks at what it opened (`createReadStream` of
  `disk.mjs`): a pipe, a socket or a device is refused, `NotRegularFile`. Under the locks of a step or of a write it is the refusal a folder
  there has, `not-a-file`: nothing is changed, and the locks are given back.
- **A change made against a revision is refused when what is there is no file**, whatever is there after. The guard took any error but a missing
  file for nothing to compare, and the change went on: a folder or a pipe seen at that look let a write pass over what it was to be held to.
- **At the source of a take**, it is `line-changed`, as when the file was taken away: to be asked again.
- **At `takes.json`**, a pipe, a folder or whatever else cannot be read is `bad-take`, and the sentence says that the document is not read. A line
  spoken or chosen is put in place all the same, and the answer says that its takes did not follow, and why.
- **At a `.synthesis.json`**, it is no record, as one that is not JSON is: the take is registered with nothing of it, and the answer says that the
  record beside its line was not read, and why.
- **The gateway's readings of a series' episode** (the layout sheet and its review, the takes, the audio edits) read no such thing, and answer
  others meanwhile. It is as a missing file: no takes, no words, no peaks. The sheet's report and a review are `invalid`, an edit's record is
  named among those that cannot be read, a grid or a still is not the one described, and a timeline is not the one pictured. Settings that
  cannot be read let only a person's reading of the sheet count.
- **A take's sound is 256 MiB at most**, read whole into memory, where it was a gibibyte. What the engine speaks is 16 bits in mono, an
  hour and a half at 24 kHz and fifty minutes at 44.1; an audio edit writes 24 bits at 48 kHz, half an hour in mono, a quarter of one in stereo.

The codes are those a client knew. **Left**: the history's copies (`copyFile`: a content kept, or made ready) follow a look at the file, and
wait if it became a pipe in between; and the other readers of a unit's files open them by their path, the takes' document in an audio edit, a take's
verification, a face's timeline and a series' build among them; a reader that cannot wait has `readRegularFileSync` for it. They are listed in issue 378.

## Amendment: a step finished after a stop is said to be (2026-12-27)

A step a process was stopped in, once finished, had the lines of its files, as whoever began it, and nothing that said it was finished:
the run it belonged to had no end, and its generation read `unknown` for ever beside the picture it had made (#430). A fourth line says what a
step is, `step-finished`: that it was made whole after a stop, when, and who finished it, under the step's own id. It is written once, by whoever
finishes, and is no state of the unit's: the step is undone as any other.

The listing reads a run with no end as made, asset by asset, where the asset is there whole and nothing of the run is left to finish; it says so (`afterStop`),
with who finished it and how many results were asked. Working that out from the files' lines alone was the other way: it mends the journals written before, and is kept for
them, but cannot say who finished the step, nor when. So both: the line where there is one, and the files' lines where there is none, `by` being null.
