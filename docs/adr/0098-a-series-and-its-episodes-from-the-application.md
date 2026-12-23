# ADR-0098: A series and its episodes from the application

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0083](0083-a-route-makes-a-unit-once-a-tool-ensures-one.md) (a route makes a unit once),
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) and
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (the history), and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md). Supersedes nothing.

## Context

A person works on a series and its episodes more than on anything else, and from an
application could not start an episode, rename one, or see what a series waits for without
asking every episode in turn. The agent can start one: `pva_create_episode`.

Reading the code for this showed:

- **An episode's title is `episode.json`'s.** The listing reads it there. A style's brief reads
  the title and the description in `.workspace/metadata.json`. `episode.yaml` has the title too,
  and nothing of the engine reads its fields: `vpr doctor` asks that it be there, and
  `tools/check-library-names.mjs` reads its title. Nothing changed the three together.
- **The agent's tool wrote the title bare in `episode.yaml`.** One with a colon in it
  (`Tides: the basics`) made a file that does not parse.
- **A film's manifest change is not undoable.** It is journaled by its keys; what was there is
  not kept.
- **The engine has no question that waits.** What the agent asks a person is a review
  (`pva_request_approval`); a dialog of an extension is refused at once, since nobody is there.
- The routes that make a channel and a series ask for a name. The web studio makes one from the
  title; the engine did not.

## Decision

- **What an episode is made of is one function**, `newEpisodeLayout` in `@studio/episode`: its
  folders, its files and what they hold. The tool writes that where nothing is, and keeps what
  is there; `POST …/series/:series/episodes` makes it once and refuses a name taken, with the
  code that makes a channel and a series. The title in `episode.yaml` is quoted.
- **Only a title is asked for.** Without a `slug`, the name is made from the title
  (`slugFromTitle`), and one that gives none is refused. A field the route does not know is
  refused, not dropped. A `pipeline` that names one the series cannot find is refused, since
  every status of the episode would fail on it.
- **A making is a line, `unit-created`**, the first of the episode's journal, with whose
  credential asked. The agent's tool writes it too, when the episode was made by that call:
  else a series' history would show only the episodes people made.
- **A unit is built whole beside its place and named in one rename**, for a channel, a series
  and an episode alike. ADR-0083 had the route make its folder in place and take back what it
  wrote when it found another there. The route and the agent's tool making one unit at once
  could both give up, and leave a tree of empty folders that held the name for good. Now the
  one whose name is there first has it. The route refuses, or the tool, which ensures, finds
  the unit whole; neither writes in the other's. A gateway killed while it builds one leaves
  its hidden folder; the next to start removes those untouched for an hour.
- **An episode's record is its three files, read and changed as one**, at `…/manifest` as a
  film's is. Its state is one digest over the bytes of the three, compared in the same
  synchronous step as the write. A missing or unreadable file is said in `problems`. A change
  writes the title and the description wherever they are said, or nothing. It makes a missing
  file that has some of what was asked to say, and says no more in it: a title nobody gave
  stays missing. An `episode.json` that does not parse is refused and left; an `episode.yaml` that
  does not is mended when its bare title is what is wrong, else left and said.
- **It is journaled and not undoable, as a film's.** Its earlier content is not kept either:
  the two are to become undoable together.
- **What waits is said in the status' words.** `kind` is one of the reason codes a stage's
  status has: `review`, `attendance`, `holder` (a person's claim of a stage only a person
  takes), `retry-limit`, `budget`. The kind is the same whoever asks. A stage only a person
  takes is `attendance` when no other stage comes first, stale or not, and whatever else holds
  it that a person clears: the agent's status says no more of it, and the `stage` beside it says
  the rest to a person. Read from the status' codes and held, for every state, to what a claim is
  answered. Each entry carries the stage as the status route gives it to
  the same caller. A layout sheet to sign is a `review` of an episode whose stages follow its
  files (`source: "files"`). `since` is what the records say, or null.
- **A page of what waits is bounded twice**: 200 stages, and 200 episodes read. Its cursor is an
  episode's and a stage's name, so that what is made or answered meanwhile moves nothing.
- **What happened is the film's merged journal**, the same function over the series' episodes,
  with `type` beside `correlationId`. Its cursor names an event, its unit and its line.
- **A film is refused on these routes**, 404: it has its own, and they do not change.
- **Its names are held where every route's are** ([ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md)):
  none of these routes asks it, and the agent's tool is held the same. A series or an episode its
  owner keeps on another disk through a link is read, changed and asked; a file of the record that
  leads out of its episode is not. What waits and what happened go over the episodes the listing
  shows, which leaves out the linked ones. Making an episode in a linked series is refused, 404,
  as making a series in a linked channel is: what can be made in is what the listing shows
  (ADR-0083), and a making writes nothing outside the library.
- **No new tool.** The agent makes an episode by its tool, and changes an episode's record by
  hand, writing the files. `changeEpisodeManifest` is there for a tool to call;
  `pva_update_unit` is a film's, and widening it is a change of what the agent is told.

## Consequences

On a library of 200 episodes, each with 153 lines of journal and a stage that waits, on four
processors:

| | Cost | Longest hold of the event loop, to the longest in the quiet measure of the same run |
|---|---|---|
| What waits, all 200 | 0.7 of the 200 statuses asked in turn (1.8 s) | 1.3 to 1.9 (4 ms) |
| What waits, a page of 10 | 0.7 to 0.9 of the 11 statuses it reads | |
| What waits, 30 episodes made from specs | 0.9 of the 30 statuses asked in turn (2.8 s) | 1.0 times one's own status (104 ms) |
| The journal, first read | 0.2 of the 200 journals first read in turn (0.3 s) | 0.3 to 1.0 (3 to 5 ms) |
| The journal, a page after it | 0.1 of the first | |

With eight programs each holding a processor: 0.8 and 1.1 for what waits, 0.2 and 0.6 for the
journal. `studio/gateway/test/series-cost.test.ts` bounds each ratio.

- What waits costs a status an episode: it grows with the series, up to the 200 a call reads.
- **A series of episodes made from specs is slow to ask.** Such an episode (`series-production`)
  is compiled to know its stages, in one synchronous go: some 70 to 90 ms, in which the gateway
  answers nothing else, as when its own status is asked. It breathes between two. Measured on
  200 of them by the step's review: 13.4 s a call, the longest hold 88 ms against 76 for one
  status; meanwhile a listing of the episodes asked by another process went from 67 to 1,767 ms.
  A small `limit` shortens it only where enough waits to fill it.
- The first read of a journal of many megabytes holds the gateway for each MiB of it, as the
  episode's own journal route does: 44 ms at most for one of 4.7 MB. This did not change.
- An older reader counts `unit-created` among the lines it does not know.

## Left open

- A style that cannot be pinned takes back an episode that already has its name (as one that
  cannot be applied does a channel or a series): a tool ensuring that unit in the same instant
  may be left with a part of it. Measured by the step's review with a style that could not be
  pinned: of 400 tries the tool failed too in 5, and 4 of those left folders with no file in
  them, which hold the name for the route until the tool makes the unit again.
- A film made at the same instant as a channel of the same name can be refused with the
  system's bare `ENOENT`: the channel's folder takes the place of the film's, still empty. It is
  right to refuse it; the words are not. Read in the code, not seen. A channel and a series the
  tool ensures ask again, and find the one that was made (#353).
- An old bare title with a line break in it is not mended by a rename: `episode.yaml` is left,
  and said in the record's `problems`.
- Keeping what a spec-driven episode's stages are while its files do not move, or compiling them
  in another process: the status route's cost, which this multiplies by the series.
- The guard of a record's state is from this process alone, as a film's manifest's (#291).
- `artifacts/episode.json` keeps the title of the day it was made: it is a stage's artifact,
  read for its scenes only.
- A claim a person holds of a stage the agent may take too is not told apart: a status does not
  say whose a claim is.
- A dialog an extension opens is still refused; if the engine comes to keep questions, they are
  a kind to add here.
- Making a channel or a series still asks for a name.
- Whether a pipeline the series offers is chosen by name rather than by the text of a
  `pipeline.yaml`, for all three routes.
