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
- **What makes way for a result**: another format of the asset's name, so that no twin is left,
  and a record that is not this result's. Both are kept. The prompt's file stays: it holds the words being
  worked on, and the listing says each result's own.
- **A choice says what it was read at** (`expectedRevision`), and is refused when the file moved
  on. It is refused while a run makes the asset, whoever's: a person's run holds its name in
  `.locks/` as the agent's does, so that each process sees the other's.
- **A step is undone as one**: every file it changed goes back to what it held before it, the
  prompt too. One that was changed since refuses them all. It is a step itself, and undoing it makes the
  first again: there is no other redo. The undo of one line stays as it was.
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

- **A process killed between two renames leaves part of a step, and no line of it.** Nothing a file
  system offers prevents it. Asked again, the step is finished: a file that holds already what it is to hold is left.
- A kept result is dropped by a person who frees space as any kept version is, and can then not be chosen: `choosable` is false.
- **The undo of a run of narration is refused once its take was aligned**: the alignment wrote the same
  document since. The result before is chosen instead, and the take follows it.
- A take whose sound came from the file before this, and was replaced since, follows nothing: no file has its sound. It is registered again.
- When the voice was given other words than the written ones (`spokenText`), new words are what it was
  given: the written text is a person's to change.
- Whoever holds a credential can sign the address of a kept version. It is what `GET {level}/revisions` answered to the same credential.
- The contracts change for whoever reads them closed: two kinds of line, a `change` a file's line had not, and new
  fields of the listing.

## Left open

- Several results of the other tools: a clip costs much and a line of speech takes the voice a turn each.
- Undoing a step from the agent's side: it chooses the result it wants.
- Aligning the take that followed: a call of its own, that may be paid.
