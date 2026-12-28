# ADR-0116: An episode has a cut, addressed by its three names

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) (the cut, until now a
film's alone) to a series' episode. Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(a person's locks and the cut's record),
[ADR-0111](0111-a-cuts-draft-is-played-by-the-page-from-proxies-the-engine-makes.md),
[ADR-0112](0112-a-cuts-history-is-its-own.md) and
[ADR-0113](0113-a-clip-is-turned-off-linked-and-a-track-moved.md). Supersedes
nothing.

## Context

A film's shot, scene and whole have a cut: one document that a person and the
agent both edit, with locks, a history, checks and an FFmpeg render. An
episode of a series has none. Its picture is compiled from its spec to an
`EditTimeline` and rendered by Remotion from the series' kits, and a person
who wants one passage shorter, or a sound earlier, changes the spec or asks
the agent to.

An episode is to become editable as a film is: each section of its compiled
timeline is rendered to a file of its own, and an assembly lays them end to
end, with the narration's takes and the music on sound tracks, as a
`CutTimeline`. That takes three steps, each decided apart: the cut's store,
routes and tools take an episode (this record); a section is rendered alone
to a file (ADR-0117); the assembly, the cut as a stage of the pipeline and
its render as the episode's deliverable.

## Decision

1. **The same document, by the same code.** An episode's cut is
   `artifacts/cut.json`, its record `artifacts/cut-record.json`, its history
   `.cut/history/`, in the episode's folder, as a shot's are in the shot's.
   `@studio/film` reads, writes, steps, checks and renders both; nothing is
   written twice. A film's addresses, bodies and events are as they were;
   what its answers and files have anew is under *What changes for a film*.

2. **Its level is `episode`.** It is cut from files. It has no units below
   it: a clip whose source is a `unit` is a problem of the cut, as in a shot.

3. **What it takes from its series.**
   - *Its format* (size and frames a second) when the cut is made: that of
     the episode's compiled timeline, `artifacts/edit-timeline.json`, which
     is where its series' profile ends. A spec-driven episode not compiled
     yet has none, and its first cut is refused (409 `no-format`) rather than
     made in a format that may be wrong. An episode with no spec and no
     timeline is given the format its timeline would be built in, the
     default output profile at 30 frames a second. From then on the format
     is the cut's own.
   - *Its loudness*: the profile's in that timeline, unless the cut's master
     says one. An episode is what is delivered, so its cut's render is
     brought to it and held to it, as a film's is and a shot's is not.
   - *The pictures it may not use*: those any level of its channel keeps as a
     reference only (ADR-0095).
   - *The mode its record is held in*: its series' `settings.yaml`, else its
     channel's, never the episode's own (ADR-0073).

4. **What a clip may be cut from.** `path` is a file of the episode: its
   assets, its takes, its own `footage/` (ADR-0099). `project` is a file of
   the channel, by its path in the channel's folder, and not all of them may
   be named:
   - the channel's shared material (`brand/`, `characters/`, any folder of
     the channel's own) may;
   - its own series' shared material, `series/<its series>/…`, may;
   - a channel source (`sources/<name>/…`) and a file of another episode of
     the channel may when the episode pins it and the pin lists the file
     (ADR-0035): what one episode uses of another's is said by its pin;
   - anything else of another series or of another episode may not, by its
     name or through a link. The cut is kept, its check and its render say
     `outside`, and nothing of the file is read.
   A LUT an effect names is held the same way.

5. **One render of an episode at a time.** An episode shares no unit with
   another, so the lease is the episode's (`.cut/render.lease.json` in its
   folder): two episodes render side by side, and a film's renders are one at
   a time over the whole film, as before.

6. **Its renders are not its deliverable yet.** They go in `output/cut/`, with
   `current.json` and `preview.json` there. The episode's `output/current.json`
   is not moved, no `deliverable-current-changed` is journaled, and a listing
   shows the render it showed. The cut's status names a render as `cut/<id>.mp4`,
   relative to `output/` as a film's is.

7. **Under the episode's address**, where the gateway has everything else of
   an episode, each route a film's cut has:
   `/api/channels/:channel/series/:series/episodes/:episode/cut`, and
   `…/cut/check`, `/accept`, `/undo`, `/redo`, `/assemble`, `/frame`,
   `/render`. The bodies, answers and refusals are a film's
   (film-cut.schema.json), with `level: "episode"`. A film's render is
   stopped at the film and seen in its tree; an episode has neither, so
   `DELETE …/cut/render` stops it and `GET …/cut/render` says the one in
   progress. A stop asked again while the render ends answers the same; once it
   has ended there is none (404 `no-render`), as at a film. A cut has one address: a film's unit asked for here is refused
   (404 `not-an-episode`), as a channel's is by the film's routes
   (`not-a-film`).

8. **The agent's tools name an episode** by `channel`, `series` and
   `episode`, in place of `film`, `scene` and `shot`: `pva_edit_cut`,
   `pva_check_cut`, `pva_assemble_cut`, `pva_render_cut`, `pva_cut_frame`. One
   of the two, never both. A person renders an episode's cut and looks at a
   frame of it by the routes: the runs of tools that a person asks for go on
   offering these for a film's unit alone.

9. **`assemble` answers no** (409 `no-sections`): an episode's cut is to be laid
   from its sections, each rendered to a file (ADR-0117), and that is the third
   step's. It writes
   nothing, an empty cut least of all. Until then the cut is laid by
   operations.

10. **Held as a film's is.** The cut's record is a person's and the engine's
    to write, in an episode as in a shot, whichever name or link leads to it;
    a unit that has one moves only to a place of its kind. A cut written
    through a file route keeps its record. Each write is a `cut-changed` line
    of the episode's journal, and the entry of the last step offers its undo,
    at the episode's address. A cut, its record, its history and its renders'
    pointers are read as regular files only.

11. **What is kept of a cut at work is the engine's**, a film's as an
    episode's: the lock of whoever writes it (`artifacts/cut.json.lock`), the
    lease of whoever renders it, what that render lays out (`.cut/scratch/`), and
    the lines of renders that wait for a journal that could not take them
    (`.cache/media/cut-journal/`). They are one more kind of record (`cut-work`),
    which no route and no tool writes. The pieces its renders are made from
    (`.cache/media/cut-pieces/`, in the unit) are a `render-cache`, as an episode's
    own renders' are (ADR-0117): the engine's too, so that a render shows its cut.
    Both are in `.cache/media/`, which has been the engine's since 0.11.0: no route
    and no tool wrote there before these names were given. Neither is read or written through
    a link: a render of a unit whose `.cache`, `.cache/media` or
    `.cache/media/cut-pieces` is one is refused, `ENGINE_FOLDER`, and says which.
    To have the pieces' room back the folder is taken away on the disk, and what it
    held is drawn again.
    The pieces were kept in `.cut/pieces/` before. Nothing reads that folder, and a
    render takes it away as it begins, with all that is in it, a link as the link
    it is; one that cannot be taken away is said in the render's report
    (`earlier-pieces-left`) and stops nothing. Its name stays the engine's. A
    render empties `.cut/scratch/` as it begins too. A folder that stands where a
    lock or a lease goes stops nobody: one with something in it at the lock's name
    is put beside it, whole, as `artifacts/cut.json.lock.left-<id>`. What a render
    leaves there is what it knows of itself; the journal's line is made from it
    by the engine, of that unit and of its one type. A lock takes its name
    whole, so what says no holder, is no regular file or would hold for longer
    than a writer asks is left behind at once, and said to the log. A write
    that waits for another holds up nothing else that is answered.

12. **A cut that was recorded does not go away unsaid**, a film's as an
    episode's. The agent takes away none that has a record or a history, and a
    stage's take without one leaves it, whoever asks, and says so. A
    person may: the journal has it as theirs, and the record says it. One that
    is gone with no such word is held for what was locked in it, as a change
    made outside the tools is. What comes after goes on from the recorded
    revision, and has the one before as a step back. The record's name is a
    person's in any folder of a project, since a unit set aside is a unit again
    when it is brought back; and a folder that brings its cut is no write of it.

13. **Its space.** The cuts an edit replaced are counted with the episode's
    (`cutHistory`). The pieces of its renders are named among what is not
    counted, once it has any. An episode's sections that its cut cites, by a clip that
    is turned off too, are said wherever the sections are listed (`citedByCut`), and
    **freeing space keeps them**: a clip whose section went has no picture until it
    is rendered again. It is so from the episode, from its series and from its
    channel, and the answer, the dry run's as the real one's, says what stayed, its
    bytes and why (`kept`). Of a cut that is there and cannot be read it is not
    known: all of that episode's sections stay, and it is named (`unread`). A person
    who wants those too says so (`citedSections`), and then they go as the others
    do. A cut edited while space is freed is held to what it says at that moment.

## What changes for a film

Of a film's units, at the same addresses, since 0.11.0:

- **A cut that is gone.** One that was recorded and whose file is not there is
  answered with `exists: false` as before, and now with `outside`: `hash` null,
  the recorded revision and, when a person took it away, `takenAway`. The
  status's `reason` says it, and its `state` is `blocked` while it is held for
  what was locked in it. The next cut goes on from the recorded revision, by
  `expectedRevision` 0 or that revision, and has the one before as a step back;
  it began at 1. While it is held the agent's write is 409 `outside-change`. `POST
  …/cut/accept` of one keeps it gone, and journals an `accept` with no clips.
  A render of one is 409 `no-cut`, as before.
- **Taking a cut away.** To the agent, a delete or a move of a cut that has a
  record or a history is 403 `operator`.
- **The record's name.** To the agent, a write of `artifacts/cut-record.json` in a
  folder of a project that is no unit is 403 `operator` too.
- **A unit brought back.** A cut that was changed against a lock while its unit, or
  its `artifacts` folder, was set aside is held, `blocked`, when a person brings
  the folder back, until they keep it. It was accepted as theirs.
- **A cut that cannot be read.** In guarded mode the agent's whole cut written over
  one is 400 `bad-edit` when it does not keep what was locked; it was 200. A
  document with tracks that are not a cut's is read `invalid-cut`, and refused as
  one to write, 422 `invalid-cut`, or 400 `bad-edit` by an operation; it was 500.
- **What is kept of a cut at work.** `artifacts/cut.json.lock`,
  `.cut/render.lease.json` and anything in `.cache/media/cut-journal/` or
  `.cut/scratch/` are 403
  `ENGINE_RECORD`, `cut-work`, to either credential, and anything in
  `.cache/media/cut-pieces/` or `.cut/pieces/`
  is, `render-cache`; and so are a delete and a move of `artifacts`, of `.cache` or of `.cut`
  alone while one is there. The pieces' room is had back by taking the folder away
  on the disk, and no longer from the application. The first render of each unit's
  cut after the update draws its pieces again, once: time on this machine, and no
  money. Those made before go as it begins. A unit whose `.cache`, or
  `.cache/media`, is a link, to keep it on another disk, is not rendered until the
  link is taken away: `ENGINE_FOLDER`, which names it.
- **The lock.** One that no writer made is not waited for: the write is made, where
  it was refused 409 `cut-busy` after ten seconds. The gateway answers others while
  a write waits.
- **A file named `artifacts`** where a cut would be written is 409 `blocked`; it
  was 500.
- **Words.** A render's warning `journal-not-written` says that its line is kept, and
  no longer names a file in `output/`. A file that cannot be read is named by its
  path in the unit or the film. A look's file whose path climbs out of its unit and
  of the film is `outside the film`, there or not; it could say `outside the shot`.
- **Its space.** `sections`, of which a film has none, has `cited`, empty, and its
  `citedByCut` is 0 where it was null; and what freed space says of them has `kept`.
- **A client on contracts before 0.49.0**, whose schemas are closed, refuses a
  film's whole tree when a recorded cut in it is gone (`outside.hash` null,
  `takenAway`), an `EngineRecordRefusal` whose record is `cut-work`, and a
  `UnitSpace` or a `SpaceFreed` for what it says of the sections.

## Consequences

- An episode can have a cut and a compiled timeline at once, and nothing ties
  them yet: compiling again changes no cut, and the pipeline's render goes on
  being made from the timeline. Which is the episode's is the third step's to
  decide.
- An `artifacts/cut.json` that a library already held in an episode, read by
  nothing until now, is that episode's cut. One that is no cut is said
  `invalid-cut`, and is left as it is.
- **Limit.** The runs of tools a person asks for (`GET /api/tools`, `POST
  …/tool-runs`) do not offer the cut's tools on an episode: the two that are
  listed, the render and the frame, stay a film's there, so that a client that
  knows them as such is offered nothing new on an episode. What a person can do
  from the application is all that the agent can: each has a route here. They
  are to be offered on an episode when the application asks for them there.
- A file under the episode's `output/` may be a clip's source by `path`, as a
  film's unit's may: a section rendered to `output/sections/` is one (ADR-0117).
  What is refused is a name that begins with a dot.
- A pin that says no hash lists nothing. A pinned file that is not as it was
  pinned is used as it is now, and the check says so (`pin-changed`, a
  warning): it is not known here which of the two is meant. The first check
  after a change reads the file whole.
- **Limits.** An episode, or a film's unit, renamed while it renders loses the
  render. What a render killed at work leaves in `.cut/scratch/` goes as the
  next begins. A look's file that is not there passes the check.
  Where a disk has no hard links, a lock can be seen half made and be taken: its
  writer is then refused, and nothing is lost.
- **Limits.** Nothing bounds a cut's size. A request to a cut's route is 1 MiB at
  most, and the operations of many make a cut of any number of clips; the file
  itself is read whole, whatever its bytes. A cut of a hundred thousand clips, each
  on a file of its own, makes what cites it slow to say, by seconds.
- **Limits.** The agent's own edit and write in Claude Code and Pi are refused the
  cut's record, its lock and what is kept beside it, and the unit's journal. The Codex
  that the gateway starts only reads the `.cut/` of its own unit, by its editor and by its
  shell (ADR-0076); it is not kept off the record, the lock, `.cache/media/` or the
  journal. No other host's shell is held (ADR-0095).
- A file `output/<render>.journal-pending.json` that an earlier engine left is
  not read. The log names it at each render of its unit, the render's report has
  what it says, and an operator can remove it.
- An episode that another pins whole is changed, to that pin, by an edit of its
  cut, as by any file of it.
- A reader of the contracts before 0.49.0 knows no `level: "episode"` in a
  cut's answer, nor an undo at an episode's address in a journal's page. It
  meets neither in a library whose episodes have no cut.
- A file of the channel moved or renamed is missing from the cuts that name
  it, as a film's is.
