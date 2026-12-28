# ADR-0094: A person frees the space of what is kept, and what went is said

## Status

Proposed; accepted when the change that implements it is merged. Settles what
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md),
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) and
[ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md) left open (what to
prune, when, and who decides), and builds on
[ADR-0078](0078-the-studio-chooses-the-agents-model-and-effort.md) (what only the operator
does).

## Context

Whatever a change replaces is kept, whatever its size, so that a person can undo. Nothing
ever dropped any of it, and pictures and clips are large. `pva_kept_versions` said what one
unit's store took: not a film's with its scenes and shots, and not what else the engine keeps.

The owner's rule: keep everything; say, for each film, what the kept versions take; prune
only by a person's hand, versions older than some days, never the last few of a file; and an
undo that leads to a dropped version says that it is no longer kept.

## Decision

**A person frees space of a unit, and of every unit below it, by a rule they see the effect
of first. What went leaves its record, and one line in the journal. Nothing goes by itself.**

- **One read.** `unitSpace` (`@studio/contracts/src/unit-space.mjs`), answered by
  `pva_kept_versions` and `GET {unit}/space`: the kept versions, file by file; the previews;
  the media index, which is the channel's or the film's and is said so; the records of the
  agent's turns; and what tools could not put in place. Each says whether it can be made
  again, how, and what that costs. A film is with its scenes and shots, a scene with its shots.
- **One action, with a dry run that is the same code.** `POST {unit}/space/free` with
  `dryRun` says file by file what would go; without, it goes. `pva_plan_free_space` is the
  dry run for the agent.
- **The rule.** Versions replaced more than `olderThanDays` ago (30 unless said, 1 at least),
  never the last `keepLast` of a file (5 unless said, 1 at least). A month covers the time in
  which a film's scene is still argued over, and five the steps a person walks back by hand.
- **Age is since the file stopped holding a content**, not since it was written, which is what
  a version's id says. A picture made a year ago and replaced today is today's to undo. The
  copy's ctime says it: given its name when it is kept, never changed after. Its mtime does
  not, where a copy is a clone that has its source's times (macOS).
- **Only the operator drops** (`403 OPERATOR_REQUIRED`), as for the agent's model. No tool
  drops, with any parameter, so there is none for an agent to be talked into; and `freeSpace`
  itself throws for an origin that is not `human`. Either credential measures and plans.
- **What went cannot be brought back, and every read says so.** A dropped version's bytes go
  and its record stays, with when and by which run. The list of a file's versions says
  `contentAvailable: false` and `droppedAt`. A journal's entry whose undo led there has
  `undo: null` and says `noLongerKept`. A restore asked all the same is `410
  REVISION_NOT_KEPT` with the path, the id and the date. A version whose bytes were removed by
  hand is said the same way, with no date.
- **One line a run**, `space-freed`, in the journal of the unit asked: who, when, the rule, how
  many versions of how many files, the bytes, and that no undo brings it back. A run that
  dropped nothing says nothing.
- **Previews and the media index go whole, when asked.** Both are made again on demand, at no
  money: a preview takes about a second, the index minutes to hours of the machine. The index
  goes by its own package, under its own lock, and is everyone's of the channel or the film.
- **The records of the agent's turns never go.** Each is the only whole list of what a turn
  touched and could not record, and a journal's line names it. They are small: 7 MB for a turn
  that touched 200,000 files, and none for most.
- **Records whose history another guarantee reads are never dropped**: turn records,
  reference-picture records (`references/<id>.reference.json`), research-source records
  (`research/sources/<id>.json`), directly in that folder of any level, told by their path
  (ADR-0095). `spared`, and the file in the read, say `history`.

### What points at a kept version

Putting back the bytes a record names by their hash makes the record hold again. These do:

| Record | What it names |
|---|---|
| A stage's review in the journal (`approval-granted`, `approval-requested`) | `binding.outputs[]`, `binding.inputs[]`: with the approved bytes back, the approval holds again |
| The take a person selected (`take-selected`), and a completed take's `digests[]` | the files as the stage made them; a take is copied in `attempts/`, so a completed one points only at versions of files there |
| A cut's record (`artifacts/cut-record.json`) | the cut last stored (ADR-0073) |
| The edit timeline, a layout sheet and its review, a render's report | their assets, frames, timeline and film |
| Narration takes, word timings, a face's timeline, syntheses, an audio edit's record | the sound each was made from |
| A fetched medium's and a picture's provenance, footage's catalog, a location's set | the file, its evidence, its references |
| A source's pin, a series' reference or proposal, a template's, theme's or kit's release, a channel's media lock | the files pinned or released |
| Consent records, rig and face sheets | the picture, sound or rig they are about |
| A character's release (`character.yaml`) | its whole folder, by one hash |

`file-changed` lines name kept versions too, by id (`previous`, `restored`): every one there
is. They hold none, or nothing could ever go: those are the undos the person gives up, and
they say so. A `tool-run` line names files by path and no version.

**No list of these is in the code.** Before the first version goes, every JSON and YAML file of
the channels and films that can name it (below) is read, and any SHA-256 in one counts; so a record the engine gains is
heard without a line there. Told apart are only the journal, most of whose lines are past (the
last approval of each stage, its last review unless a rejection, the last selection), and the
character's release. A record that is there and cannot be read stops the run with nothing gone
(`409 RECORD_UNREADABLE`, which names it).
This spares some that nobody needs (an old render's report names its timeline), never one that
somebody does. The answer says how many stay, and why.

**Whose records are read: whoever's can name it.** A unit can be a link to one of another channel,
and is then freed there. So the records read are those of the channel or film asked, of each that
really holds a unit of the run, and of every other that has a link, of any kind and at any depth,
into one of these: every channel and film of the library is looked through for links, and nothing
else of it is read. A link of one of the others that leaves the library is looked behind, for links
alone, and the way through the outside is not followed to read what is on it:

- where one there leads back in to these, the free is refused (`409 UNIT_ELSEWHERE`), and the link
  named;
- where that could not be told, it is refused with its own reason (`409 LINK_NOT_TOLD`), which says
  why and what a person can do: the link leads to more than 100,000 folders (files come with their
  folder's listing and are not counted, so a disk of footage stops nothing), or to one that can be
  entered but not listed, through which a unit can be reached by its name all the same;
- a folder that can neither be listed nor entered (another user's, a disk's `lost+found`) is passed
  by: nothing is reached through it. So is one that cannot be listed whose name begins with a dot
  (macOS has several on a disk, `.Trashes` among them): a unit is reached by an address whose parts
  are names of levels and units, and none begins with a dot: the gateway and the tools refuse one
  that does ([ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md));
- a link to nothing, **a disk that is off, stops nothing here, and that has a price**: a version
  that only a channel on the far side of that disk names, and that reaches this one only through
  it, is dropped, for good. It is the one case of this step where something kept that a record
  names can go.

**A disk that does not answer ends the plan, not the gateway.** A call on such a disk holds one of the
four file threads of the process, and Node cannot take it back. So everything a plan and a run ask of a
disk, what they remove too, goes through one gate, one for the process:

- three calls are out at once, of all plans and runs together, and each counts until it really
  returns, waited for or not: a thread is always left for the rest of the gateway. None is made on
  the process's own thread;
- one that has not answered in 10 seconds ends the plan or the run: `409 LINK_NOT_TOLD`, with the
  place, the time, and what to do (bring the disk back, or remove the link). A folder of 200,000
  files, the largest measured, is listed in 0.17 to 0.24 s; the rest is left to a disk that slept and
  has to turn. A long file is read a piece at a time, and waited for as long as pieces come;
- once one was not answered, that plan or run asks nothing more: what took the silence for an absence
  on the way decides nothing, and nothing is kept of it for the rest of the process (whether a folder
  folds case is remembered for every route, and only when the disk answered);
- what is known not to answer is not asked again while its call is out, so that asking again takes
  no thread more; and while all three are held so, a new plan is refused at once, with the disk named;
- a dry run ends when its client goes away, as when the gateway stops. A drop goes on without its
  client: what it removed is in the journal.

It holds by how it is made, not call by call: the modules import `disk.mjs` in place of `node:fs`, and
within a plan or a run each of its functions goes through the gate, whichever module calls it. One test
reads the source of every module the two import, another notes who calls `node:fs` as they run. Apart
are only the lock files in the library's `.locks/`, which must be renewed and let go whatever another
disk does, and the media index, which its own package removes: on a thread of its own, waited for 40
seconds, since it can wait 30 for a writer. A gateway that stops does not wait for it: the run ends
`stopped`, with the index `unconfirmed`.

**A removal that is not answered may still happen.** It was asked, and nothing can take it back. The
run ends, lets go of what it held, and writes its line then, not when the removal returns, which may be
never: the counts are of what is known gone, `partial` is `interrupted`, and `unconfirmed` names the
one asked for. If it goes later, its own record says when it was dropped and by which run, as that of
any other; until then it is a kept version, and the next run can take it. Where the journal is on that
disk too, or the three places are held, the line is written by the next run or start of the gateway,
from the records.

The run holds each channel and film it drops files of, by where they really
are, so that two names of one are one: taken in one order, and refused at once (`409 FILE_BUSY`)
when another run has any, so no run waits for one that waits for it.

**A unit out of the library is measured and never freed.** One whose real folder is in no folder
of this library can be another library's: its locks are not held here, and its records are not all
known. Asked itself, it is refused (`409 UNIT_ELSEWHERE`); below a film that is asked, it is left,
and named in `skipped`. So is the media index of a channel or a film whose own folder is out. Each file of an answer whose unit is a link has the real `folder`.

**The line is in the journal of the unit asked**, by whichever name. Of a link that is the real
unit's one journal, so its history has it whoever asked. A run on a film writes in the film's
alone, also when a shot of it is another film's; that shot's history marks each version that went,
with its date, as every read does.

**Links are followed, as every reader of a record follows them**, and what is behind one is told
by looking, never by its name. Any other link out of the library is to a person's own folder, media on another
disk most of all, whose provenance and receipts are beside them: it is **read through** for the
hashes it says, and nothing behind it is ever dropped, since what goes is found from
the units' own folders and never through such a link. Reading is bounded. A link stops the run,
and is named, when it leads to a folder the library is in (`/` among them), to more than 100,000
folders and records, to one record of more than 64 MiB, to nothing (a disk that is off), or to what
cannot be read. Every link to nothing is named at once, for a person to mend them together. A character's
release is a folder of the character's, whichever file its manifest is, and holds what a link in
it leads to, as its hash does; one whose path climbs out is refused. Tests hold the walk that
reads to the one that frees on random films with links.

**Only what the engine named is the engine's.** A version, a preview or a part of the index is
told by its name; any other file in those folders is counted in nothing, left, and named
(`strays`). So the dry run and the run agree to the byte.

### Beside other work, and stopped in the middle

- A file's versions are looked at again, chosen and dropped under the file's own lock, so a
  write, a tool's or a person's, or a restore comes whole before or after. A file held by another
  is waited for a quarter of a second, then left and said (`skipped`).
- **Whether a version is kept is told by its bytes being there**, by every reader, never by its
  record. A run killed between writing that a version is dropped and removing it leaves one that
  is kept, and reads so.
- The run is noted in the library's `.locks/space/<run>.json` before anything goes, and that is
  removed once the journal has its line. A run that was killed, or whose line could not be
  written, is said by the gateway's next start or the next run, from the records that name it:
  `partial: "interrupted"`, with what did go. A gateway that stops ends a run after the file it
  is at, and the line says `stopped`.
- One run at a time in a channel or a film; a second is refused at once (`409 FILE_BUSY`).

## Alternatives considered

- **Removing a version whole, record and all.** Simpler, and a restore would answer "no such
  revision", as for an id that never was: the history could not say what became of it.
- **A list of the records that point at versions, each read by its own shape.** Fewer spared
  for nothing; but a record nobody added to the list loses its bytes in silence.
- **The agent's tool dropping when a parameter says a person agreed.** The agent would say so.
- **A version whose id a line still offers to undo stays.** All of them would.

## Consequences

- `@studio/contracts` is 0.24.0. `UnitJournal` and `FilmJournalEntry` require `noLongerKept`, and
  `space-freed` is a new kind of line: both schemas are closed, so a client pinned to an earlier
  version moves with the engine.
- `pva_kept_versions` answers for a film with its scenes and shots, where it was asked level by
  level, and its `details` are a `UnitSpace`: `keptVersions` holds what was at the top.
- A dropped version's record, some 300 bytes, is never removed.
- Every JSON and YAML file of a channel is read when a drop is planned that would take any
  version. What was found is not looked for again while the run goes.
- **What lives on another disk is not freed by this step.** A unit whose folder is a link out of
  the library, a film, or a whole channel that is one, keeps every version it has: the read says
  what they take, and the plan names the unit (`UNIT_ELSEWHERE` when it is the one asked,
  `skipped` below a film). A person who wants that space moves the folder into the library, or
  waits for a step that holds the locks and reads the records of where it is.
- While a disk that something in a channel or a film links to is off, none of its kept versions
  can be freed: records can be on it. Previews and the index can go all the same.
- A disk that never answers keeps the file threads it took, up to three, until it does or the
  gateway is started again: Node cannot cancel a call. Until then the gateway answers with the
  threads left, and with three held nothing that needs the library looked through is planned or freed.
  Only a plan and a run are held to this: another route that is asked for a file on that disk, and the
  read of what a unit there takes (`GET …/space`), wait for it as before.
- What it costs, on a film of 5,000 versions and 10,000 records, on four cores: measured twice,
  the read took 0.3 s and 1.0 to 1.2 s, the dry run 3.8 s and 5.8 s, and dropping 2,500 versions
  8.8 s and 16 s; `/health` answered in 257 ms at most beside the drop. The read is fit for a
  panel that opens, not to be polled.
- What looking the library through for links costs, on four cores and a warm disk, through a
  gateway, in a library of 20 channels and films with 5,000 units and 50,000 files, for a film of
  250 units and 1,000 versions, with 0 or 200 links that lead elsewhere, asked for its health all
  the while: the read takes 1.0 s as before, the dry run 2.9 to 3.2 s where it took 1.6 to 1.8 s,
  dropping 750 versions 6.1 to 6.2 s where it took 4.9 to 5.2 s. (Listed without waiting, it added
  0.3 s, and a disk that did not answer held the gateway.) `/health`, 0.7 s at rest in such a library, is no slower beside any.
  A link to a disk of 101,000 files in 1,000 folders adds 0.04 s to a plan, and one of 1,000,000 in
  10,000 folders 0.4 to 0.5 s; the plan and the run each look, being two requests, and each once. The
  most folders that are looked in took 4 s.
  *Amended, 24 December 2026:* this said that a test holds the looking to less than the rest of the
  plan. Measured in turns, that is not so: in a library of some 3,000 folders, looking is about half of
  a small film's plan (66 of 135 ms, 49%). Most of it is the hand-off of each listing to a file thread
  and back: a bare listing of the same folders, three at once, takes 51 ms, and 12 ms where nothing is
  handed off. A test holds the looking to less than 1.7 times such a bare listing, measured in turns
  with it; it says nothing of the share of a plan. A walk in a thread of its own would cost less
  (some 52 ms where the looking took 79), and is left open: it goes round the gate.
  The review measured it as it first was, a folder at a time, on a library of the same size: the dry
  run went from 0.7 to 1.6 to 1.9 s with no links, 8.5 s with 10 and 10 to 11 s with 200 chained;
  the looking alone 0.5 s warm and 2.3 s cold. Links **into** the film cost what
  they add to read: with 200, from all the other channels, their 15,000 records are read too, and
  the dry run took 14 s and the drop 9 s (measured with the listing not waited for).
- A library copied to another disk has new ctimes: its versions count as kept on that day, and go
  a rule's time later than they would have.
- Bytes are the contents' sizes. Where copies share blocks (APFS, Btrfs), dropping one may free
  less than is said.
- Neither measured nor freed: the pieces a cut was rendered from (`.cache/media/cut-pieces/`), a channel's or a
  series' own files' versions, which are in no unit, and the engine's other caches. The read
  says so itself (`notMeasured`), so that no window shows its total as the whole.
- Measured and not freed: what `.cache/recovered/` holds, some of it paid for, which a person
  clears by hand.
- A run killed just before a gateway starts is said once its hold on the film lapses, some 35 s
  later.

## Left open

- **A disk that hangs, for the rest of the gateway** (#331). It is older than this step: four calls
  that no answer comes to, by any route, take every file route, and one keeps a gateway that was told
  to stop from ending. This step mends only what its plan and its run ask.
- **A folder beside the media index's lock**: a gateway that is stopped while a writer holds the index
  leaves its own `writer.lock.<id>` there. The package clears those over ten minutes old when it next
  takes the lock.
