# ADR-0112: A cut's history is its own, and an undo is a new revision

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (the cut
before an edit was not kept, and nothing could put it back). Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(the cut's record, a person's locks, a change made outside the tools) and on
[ADR-0111](0111-a-cuts-draft-is-played-by-the-page-from-proxies-the-engine-makes.md)
(a cut edited by hand, at a person's pace). Supersedes nothing.

## Context

A cut is edited by a person and by the agent, sometimes in the same hour.
Each write replaced the cut before it. The record beside the cut holds the
current one; the journal's `cut-changed` says who wrote which revision, not
what. A client that wanted an undo kept the inverse of each of its own edits
in a window's memory: it was lost with the window, it could not take back
what the agent did, and it stopped holding the moment anyone else wrote.

The engine keeps earlier contents of a file already (`.revisions/`), and the
journal's undo of a `file-changed` restores one. That is not an undo of a
cut:

- A restored file is the old document, with its old revision number. The
  cut's revision is what a writer names to say which cut it read; a cut that
  goes back to revision 5 after 7 makes two different cuts of one number,
  and a writer that read the first 5 passes the guard on the second.
- A cut is written by the store, which holds it to its contract, to a
  person's locks and to the references it may use, under its lock. A file
  put back goes round all of that, and is then seen as a change made outside
  the tools.
- The agent's own tool writes the cut directly, through no file route: its
  edits have no kept content there at all.

## Decision

1. **Every cut the store writes keeps the one it replaced**, whoever wrote
   it: an edit by operations, a whole cut, an assembly, the agent's tool, an
   undo. A cut written past the store is kept too, when the store takes note
   of it: a file route's write, a person's as theirs and the agent's as
   `outside` (point 6), and a change
   made outside the tools once it is accepted, as `outside`.
2. **In the unit, in the engine's own folder for the cut**:
   `.cut/history/<n>.json` is one state of the cut, `index.json` the steps
   between states. A step says the two states it goes between, the revision
   it gave the cut, who made it, when, and what it changed, counted by
   comparing the two cuts: clips added, removed, moved, changed; tracks;
   markers; anything else. No sentence: a client says it in its own words.
   Written whole and renamed into place; through no link. The folder is one of
   the engine's records (`cut-history`, #264): no route of files writes, moves
   or deletes what is in it, whoever asks, and the store writes there in the
   engine's own name. A step has the hash of each state it goes between, and a
   state whose bytes are not those is never written as the cut.
3. **Two lists**: the steps that can be taken back, and those taken back
   that can be done again. The last 200 steps are kept; the oldest go first,
   and a state no step names any more is removed. The first cut of a unit is
   no step: nothing is before it.
4. **An undo writes the cut before the last step as a new revision**, one
   more than the cut's, never a number that existed, and moves the step to
   what can be done again. A redo is the other way. Any other write empties
   what can be done again.
5. **It is a write like any other.** Under the cut's lock; refused when the
   asker names a revision the cut is no longer at (`revision-conflict`),
   when the cut it leads to no longer holds to the contract (`invalid-cut`)
   or would use a picture kept as a reference only; and to the agent when it
   would not keep what a person locked as it is (`bad-edit`), by the rule an
   edit of the agent's is held to. Nothing to take is `nothing-to-undo` or
   `nothing-to-redo`.
6. **A person takes back anyone's step, the agent its own.** A person's edit
   is not the agent's to take back, nor to do again: it is refused (403
   `operator`, and by the tool in the same words). A person who removes a clip
   says so by the edit, and locks nothing by it; an undo of it by the agent
   would put back what they took out, and a lock would not hold it. It is the
   rule of a result chosen and a run undone
   ([ADR-0106](0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md)):
   undoing puts back a person's work too, so it is a person's. The agent's own
   are its edits and the assemblies it asked for: a step made by an assembly
   keeps who asked (`askedBy`). A change found on disk (`outside`) is nobody's
   that can be told, a person's by hand as well, so it is not the agent's
   either; nor is a cut's file that the agent wrote whole through a file route,
   a step `outside` too, since what it replaced is not known to be the cut last
   kept. Its operations and its whole cuts through the store are its own, with
   a change found under them kept before as a step apart. And a step of the
   agent's that a person took back is the person's to do again: taking it back
   was their word on it. The same change made anew is an edit of the agent's,
   which the journal names as one and a person can take back; as any write, it
   empties what can be done again. An agent that wants a cut otherwise edits
   it, which is a step a person can take back. Who asked is in the journal.
7. **A cut changed outside the tools.** One that is not held is taken as a
   step when the next step is asked for, so it is the one taken back. One
   that is held, against a person's lock, is refused (`outside-change`) to
   everyone until a person keeps it or what was locked is put back: an undo
   is neither.
8. **The history follows the cut, never leads it.** It is written after the
   cut is. One that cannot be written (a full disk, a link where its folder
   goes) loses a step back, not the edit, and that is said: by the gateway's
   answer (`historyNotKept`) and its log, and by the agent's tool. It knows the cut it last saw by a
   hash of its content; a cut that is not that one is taken as a step of its
   own before anything else.
9. **One history, the journal's, seen from the cut.** Every step is a
   `cut-changed` line of the unit's journal, whoever made it: one function,
   `journalCutChange` of `@studio/film`, writes it for the gateway's routes
   and for the agent's tools (`pva_edit_cut`, `pva_assemble_cut`), with whose
   request it was. So a unit's history lists a cut's edits with everything
   else that happened to it, and an undo is a line there too. The journal's
   own undo (the `undo` a page of `{unit}/journal` gives for an entry) offers,
   on the `cut-changed` entry of the cut's last step, the cut's undo: the
   request `POST {unit}/cut/undo`, at the revision the cut is at. It runs the
   function the cut's route runs, being that route. A cut is taken back a
   step at a time, so every other `cut-changed` entry offers nothing and says
   why (`cutStep`): a later step goes first, it was taken back already, it is
   itself an undo or a redo, the cut before it is not kept, the cut was
   changed outside the tools since, or the step is not the asker's to take.
   The journal offers no redo of any kind; the cut's is `POST
   {unit}/cut/redo`.
10. **One function for both.** `undoCut` and `redoCut` of `@studio/film`.
   The gateway: `POST {unit}/cut/undo` and `…/cut/redo`, `{
   expectedRevision }`, by the credential as `PUT …/cut` is, answering the
   cut's answer; journaled as `cut-changed` with `change: "undo"` or
   `"redo"` and the step it was; said as `cut.changed`. `GET {unit}/cut`
   has `history`, the nearest 20 of each list. The agent: `pva_edit_cut`
   with `step`, in place of `ops`: one tool edits a cut, and taking an edit
   back is editing it.
11. **What is offered can be done, by who asked.** `history` and the journal
   answer by the credential: a person is offered every step, the agent its
   own up to the first that is not, by the rule of point 6 (one function,
   `isAgentsToTake`). Which answers for whom: `history` of `GET {unit}/cut` and
   the `undo` and `cutStep` of a journal's page are a person's view with the
   operator's key and the agent's with the gateway's token; the cut, its
   `status`, `outside` and `history.damaged` are the same to both. A step taken
   back says who took it back (`takenBackBy`).
   `history` lists a step only while the cut it leads to is there as it was
   kept and holds as a cut. A step that cannot
   be taken ends its list, a cut being taken back a step at a time, and
   `damaged` says which and why; so does a list of steps that is damaged, of
   which the whole steps nearest are kept. An undo of what is not offered for
   that is refused (409 `history-damaged`) and writes nothing. The cut is
   never in question: the next edit has its step, and says that the history
   began again when it did.

## Consequences

- A client keeps no list of inverses. Its undo outlives the window, and
  holds what the agent did.
- A revision is never reused: after an undo the cut's number goes on. Two
  revisions may hold the same content.
- A line and a step are matched by the revision the write made. A cut
  written past the store and the journal (by hand, by a file route) is a
  step with no `cut-changed` line: it is taken back from the cut, and the
  journal says of the lines before it that a later step goes first.
- The stream says the agent's tool's write as `cut.changed` with `by:
  "file"`, as before: the tool is another process. The journal's line says
  who.
- An undo takes back the whole of the last write. An edit of many operations
  is one step; a ripple a client composes of several operations in one
  request is one step.
- What the agent writes in a cut's file through a file route, or by choosing a
  generation there, it cannot take back itself: a person can. An agent that
  wants its step back edits the cut by operations, or through the cut's route.
- Up to 201 copies of a cut are kept beside it: 38 kB each for a cut of 300
  clips and 256 kB for one of 2,000, so up to 8 and 53 MB a unit. A unit's
  space counts them (`cutHistory`), as what nothing makes again; no request
  frees them. Removing `.cut/history/` by hand loses the steps back and
  nothing else; the rest of `.cut/` is what a render draws again.
- The answer of a cut reads the nearest 20 states of each list, to offer what
  is there as it was kept.
- What is not the cut's is not taken back: a render, a file a clip names, a
  unit's manifest.
- A history that lost a write (point 8) shows the change as `outside` the
  next time it is read.

**Left open:**

- What the journal's page offers the agent on the line of a cut's *file*
  (`restore`, the undo of files) goes by the rule of files, not by point 6: it
  may offer one where the cut's own step would be refused to the agent. The two
  are to answer by one rule.
