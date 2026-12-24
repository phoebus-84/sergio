# ADR-0106: A result is chosen, and a run is undone, as one step of the history

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (what is replaced is kept,
and the lines of one step share an id) and on
[ADR-0105](0105-an-assets-generations-are-read-from-its-history.md) (the listing of generations).
Amends [ADR-0071](0071-a-library-file-is-served-only-with-a-credential.md): a kept version has an
address of its own under `/library/`.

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
  and the journal answer such a step in `unfinished`, each file `done`, `owed` or `changed`, with the
  request that finishes it (`finish`) and what to tell a person (`message`); so do a film's journal and a series',
  for each of their units. A client guesses nothing. It is finished under its own id, as whoever asked for it, and
  can then be undone. Until then no other step is made over its files: it is refused, `STEP_UNFINISHED`, naming it.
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
- **Two lines say what a step is**, after those of its files: `result-chosen` and `step-undone`.
- **A run may make several results** where its tool can: `pva_generate_image` takes `count`, up to
  four. Each is a draw of its own, with its reservation, its record and its seed, and fails alone. `GET /api/tools`
  says it of each tool (`several`), null for one that makes one.
- **The first that is made is put in place, and the others are kept.** A stage, a cut and a series'
  compiler read the file: a run that left none would complete and give them nothing, or leave the picture
  of another prompt there without a word. The others are kept versions of the file that were never in
  it, and the journal says them (`kept`). A result has a number, by the order they were made.
- **A take follows its line of narration.** A take is known to be of a line by its sound, which is that
  file's. When the line is spoken again, or another of its results is chosen, the takes that were the
  file in place become the new one in the same step: their sound, their text and their voice. Their place in the unit stays,
  and their timing goes, for it measured another sound. `pva_register_take` writes through the
  history now, and a person may run it.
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

- A step left undone, one of whose files something else changed since, can be finished no more: `finish` is null, and
  `message` says how each file stands, that nothing is put back by itself, and that the step is dropped by the next result chosen, or
  step undone, over one of its files. The journal then says first what it had made.
- Until a step left undone is finished, a picture can be in place beside the record of another. It is said, and not prevented: a
  tool, or a person's hand, writes those files as before.
- One stopped less than a lock's lease ago (30 s) on another machine, or whose process id was given again, is taken for one at work until then.
- A kept result is dropped by a person who frees space as any kept version is, and can then not be chosen: `choosable` is false.
- **The undo of a run of narration is refused once its take was aligned**: the alignment wrote the same
  document since. The refusal names the take, says that it was aligned, and what to do instead: the result before is chosen,
  and the take follows it.
- **A person's run whose gateway was killed reads `running` for up to 30 s**, the lease of the name it held, and `unknown` after: before,
  it was `unknown` as soon as a gateway was back. In that time its asset can be generated again, since the runs a new one is held
  to are the gateway's own, and those are gone; choosing a result of it is refused, `TOOL_RUNNING`, retryable.
- A take whose sound came from the file before this, and was replaced since, follows nothing: no file has its sound. It is registered again.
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
- **The alignment of a take through the history**, so that its undo, and what a refusal says of it, are those of any step.
- **Saying an unfinished step on the event stream.** No process is there to say it when it happens: it is found by whoever reads next.
