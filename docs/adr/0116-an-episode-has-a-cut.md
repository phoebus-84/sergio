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
   written twice. A film's cut is as it was: its addresses, bodies, answers,
   events and files do not change.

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

9. **`assemble` answers no** (409 `no-sections`): what an episode's cut is laid
   from, its sections each rendered to a file, is not made yet. It writes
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
    lease of whoever renders it, and the lines of renders that wait for a
    journal that could not take them (`.cut/journal/`). They are one more kind
    of record (`cut-work`), which no route and no tool writes. What a render
    leaves there is what it knows of itself; the journal's line is made from it
    by the engine, of that unit and of its one type. A lock takes its name
    whole, so what says no holder, is no regular file or would hold for longer
    than a writer asks is left behind at once, and said to the log. A write
    that waits for another holds up nothing else that is answered.

12. **A cut that was recorded does not go away unsaid**, a film's as an
    episode's. The agent takes away none that has a record or a history. A
    person may: the journal has it as theirs, and the record says it. One that
    is gone with no such word is held for what was locked in it, as a change
    made outside the tools is. What comes after goes on from the recorded
    revision, and has the one before as a step back. The record's name is a
    person's in any folder of a project, since a unit set aside is a unit again
    when it is brought back; and a folder that brings its cut is no write of it.

13. **Its space.** The cuts an edit replaced are counted with the episode's
    (`cutHistory`). The pieces of its renders are named among what is not
    counted, once it has any.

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
  render. What a render killed at work leaves in `.cut/scratch/` stays there: it
  can be deleted. A look's file that is not there passes the check. Where a disk has no hard links, a lock can be seen half made and be
  taken: its writer is then refused, and nothing is lost. A line that an earlier
  version left in `output/` for the journal is not read: the log names it, and
  the render's report has what it says.
- An episode that another pins whole is changed, to that pin, by an edit of its
  cut, as by any file of it.
- A reader of the contracts before 0.40.0 knows no `level: "episode"` in a
  cut's answer, nor an undo at an episode's address in a journal's page. It
  meets neither in a library whose episodes have no cut.
- A file of the channel moved or renamed is missing from the cuts that name
  it, as a film's is.
