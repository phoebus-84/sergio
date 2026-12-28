# ADR-0118: A series and a channel have a history of their own files

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (a
channel's and a series' own files were journaled nowhere),
[ADR-0077](0077-one-file-one-key.md) (a channel's source kept what its tools
replaced in a store of its own) and
[ADR-0098](0098-a-series-and-its-episodes-from-the-application.md) (a series'
journal was its episodes' alone). Builds on
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md),
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md),
[ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md),
[ADR-0094](0094-a-person-frees-the-space-of-what-is-kept.md) and
[ADR-0106](0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md).

## Context

What a series or a channel is made of (its style, its characters and cast,
its references, sources and texts) is written at its own level, by a person and
by the agent. What a change replaced there was kept only when a file route or a
making tool wrote it, no journal said the change, and nothing could be undone.
A film's own files, one level up from its scenes, have had all of it from the start.

"Versioned" is one mechanism in this product: the journal, the kept versions, undo
and redo. These two levels get that one.

## Decision

**A channel and a series each keep a journal of their own files**, in
`journal/events.jsonl` of their folder, with the lines every journal has. In
`episodeRef`, in an entry's `unit` and on the event stream the channel itself is
`<channel>/_/_` and the series itself `<channel>/<series>/_`, as a film's
levels are named.

- **Neither becomes a unit.** `episodePath` still refuses those names, so nothing
  that asks for a unit (a budget, a session, a run, a stage) finds one. Only
  what reads or writes a history asks `historyPath`. One function appends to
  these journals; it makes the place from the reference it writes in the line,
  so a line cannot name another, and takes four kinds: `file-changed`,
  `step-undone`, `step-dropped`, `step-finished`, `space-freed`.
- **A file belongs to the deepest level that holds it**, whichever route or tool
  names it, as its kept versions already did. An episode's file named through its
  series' or its channel's route stays in no journal, as it was: the episode's
  journal is what it was. The episode's folder itself is an entry of its series.
  What moves between two levels is one line, of the level that holds both.
- **A channel's source is the channel's.** It has no journal of its own, and what
  is replaced in it is kept in the channel's store, where the channel's address
  finds it; a step stopped in one is listed, finished and given up at the
  channel. What its own store held before is still read by the source's tools, and
  counted and freed with the channel's space.

**Every door is held where files are written, not one by one.** The routes of
files and the tools that put files through the history function are journaled
by that function. What is written in one go beside it (a style, a character, a
cast, a source, what an archive brings into a source) is written through
`keptInOneGo`: under the files' locks, each file kept before it is
replaced, and all said as one step. Which files those are is told by the
helper that writes them, so no list of them can fall behind.

- What making a level writes, its style included, is no line: a history starts
  empty, and the first change of a file of the level's own makes its journal. So a
  library made before this opens with nothing to migrate.
- A replaced style is still set aside in `.style-history/`. The line is of
  `style/`; the copy set aside is not said, since the history holds the same.

**`GET {series}/journal` answers the series' own lines and its episodes'**, each
with its `unit` and `level`, and `own=true` the series' own alone. `GET
{channel}/journal` is new and does the same with its series' and their episodes'.
A film's journal reads the same way, and the default is what a person who opens a
series' history looks for.

- **An undo reaches only what is the entry's.** An entry's `undo` is a request at
  the address of its own `unit`; `POST {level}/generations/undo` finds only steps of
  the level's own journal, and refuses a line that names a file of another level.
- **An episode's answers do not change.** So its `elsewhere`, which names the other
  journals a step is in, does not name these two.

**Space is ADR-0094's, at two more addresses.** `{level}/space` is the level's own
files with everything below, as a film's; `{level}/space/free` is a person's, and is
said in the level's own journal. Nothing is dropped by itself.

**What is in the journal's place and is not one is refused before it is opened.**
A link, a pipe, a device, or a `journal/` that is a link: the read says the
level in `unread`, the undo is refused, and a change is made with its line lost and
said in the gateway's log, as any line that cannot be written. A unit's
`journal/` may be a link inside the unit; nobody keeps one of these so, and none is allowed.

**A channel may be a link to where its owner keeps it**, as a series or an episode
may: it is served, and its history is in its folder there, one a level, whichever
address a file was changed by.

**`_` is the name of no series.** Every address under
`/api/channels/:channel/series/:series` refuses it (400), and none takes it for the
channel, whose addresses are its own. A style's own, `/api/style/:project/:series`,
have one shape for both levels: `_` there means the channel or the film itself, as
it did.

**A history goes with its folder.** Renamed or set aside, it is there under the new
name; deleted, it goes. One made again under the name starts empty. The level
above says each of the three, but for a channel, which has none above it.

## Alternatives considered

- **Making the two levels units**, by letting the layout place `_` in a channel. Less
  code, and at once every route of a unit would answer for them: a budget, a
  session, a run. Each would have to be refused, and a new one would not be.
- **A series' journal of its own lines only, its episodes' asked otherwise.** It
  changes what a client that reads it today is given.
- **Lines for an episode's file changed through its series' route.** Right in itself; it
  changes an episode's journal, which this step does not.

## Consequences

- `@studio/contracts` gains `JournalLevel`, `ChannelJournal`, `ChannelJournalQuery`,
  `own` in a series' query, and `channel` and `series` among the levels of an entry
  and of a space. They are closed lists: a client pinned to an earlier version moves
  with the engine.
- A series' journal answers more lines than it did, once the series has any. **A client
  on contracts before 0.41.0 refuses `GET {series}/journal` from the series' first line of its
  own on**: `level` says `series`, and `undo.path` is an address it does not know.
- **A film is not reached by these addresses.** Asked by one shaped as a channel's or a
  series', `generations/undo`, `finish` and `drop`, `space` and `space/free` answer
  `UNIT_NOT_FOUND`, and `journal` `CHANNEL_NOT_FOUND` (403 to the agent where only a
  person may ask). They answered `NOT_FOUND` when no such route was there.
- The listing of a channel's and of a series' files shows `journal` once it is there.
- **What the agent writes by itself in these folders, with a shell or its harness's own
  tools, is not found.** A turn is told from the files of the unit it is open on
  (ADR-0090), and these are not among them.
- **A film's style, characters and cast are still written with no line**, as they
  were: this step changes nothing for a film.
- **The command line** (`vpr`: a template released, a reference signed, a channel put
  under git, media brought from a store) writes as it did, with no line.
- A style kept as a template of the library (`_styles/`) belongs to no channel, and is
  written with no line. One kept in a channel's own `styles/` has its lines.
- A move between levels is not undone, as no move is.
- An episode's file changed through its series' or its channel's address, where one of
  those is a link to another place, is kept in the store of the level that was asked,
  and not found from the episode.
- What a source's own store held before is counted and freed with the channel's space,
  and is not in what the channel's `revisions` list. That of a source set aside, or
  that is a link out of its channel, is neither counted nor named in `notMeasured`.
- Freeing the sections (ADR-0117) at a level is of all its episodes at once. One that is
  being made is left, and so is one that its episode's cut cites, as from the episode
  itself, until a person asks for those too
  ([ADR-0116](0116-an-episode-has-a-cut.md)).
- A step that an earlier version left stopped in a source is not listed at the
  channel, and freeing space may drop the versions it names.
- A channel's journal without `own=true` reads the journals of every episode. They are
  indexed once and paged, as a film's.
