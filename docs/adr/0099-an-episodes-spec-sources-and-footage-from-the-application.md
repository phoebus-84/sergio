# ADR-0099: An episode's spec is decided on, its sources pinned and its footage logged from the application

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0035](0035-shared-material-is-pinned-never-copied.md) (pins are made, renewed and
removed through the gateway, and a pin can be removed),
[ADR-0069](0069-a-decision-names-what-it-is-about.md) (a decision on a stage that follows
the unit's files) and [ADR-0050](0050-a-film-is-produced-at-three-levels.md) (the
footage log is a unit's, not only a film's). Amended by
[ADR-0107](0107-a-spec-sent-back-holds-the-building-of-its-episode.md): a spec sent back holds the
building of its episode.

## Context

A person is to do from the application what the agent does, by the same tools and
routes. For an episode of a series three things had no way.

- **The spec could not be decided on.** The approve and reject routes serve every stage,
  and answered for the `spec` of `series-production` that it "has not completed, so there
  is nothing to review". A spec-driven episode is made by tools that write files, and its
  status is read from the files: it said `completed` of the same spec. A review asks the
  journal for a completion, and nobody writes one. The manifest declares the stage
  `review: human`, and no person could review it.
- **Pins were the command line's.** `vpr pin` makes, checks and renews them; nothing lists
  a channel's sources but a tool of the agent's, and nothing removes a pin.
- **A film has a footage log and an episode none.**

## Decision

### A decision on a stage that follows its files

- **One function.** `ExecutionService.review` takes it, as every stage's: for the person's
  routes, the agent's `pva_request_approval`, which asks the same route, and `vpr approve`
  and `reject`. Where the stage follows the files, it asks the files whether the stage is
  finished and what it is made of, and no completion of the journal. The evidence says
  which stages are so decided on (`StageEvidence.reviewed`): the spec, and
  `episode-spec.json`. The layout sheet keeps the review of its own that the render asks.
- **Signed on what was read.** The record is the one of every gate, signed, on the hash of
  the spec, in the journal. `reviewOf` names it, with attempt 0, as no claim made it; a
  spec changed since is `409 CONFLICT` and nothing is recorded.
- **A person's decision says what it is about.** The routes require `reviewOf` of the
  operator's approval and rejection, of every stage: one that names nothing was taken on
  whatever was there. A request for a review, and what the agent asks, name nothing, as
  before. `vpr` is as it was: it takes `--review-of`, and without it decides on the files
  as they are, and the record says so. A note of nothing but spaces is none.
- **The status says where it stands**, in the stage's `review`. The bytes are compared at
  each reading, so a decision on a spec that changed holds no longer with nothing written:
  `state: "changed"`, and `review.invalidated` on the event stream, since the watcher has
  the unit read again when its spec changes. Put back as it was, it is approved again.
- **Nobody asked is not "waiting".** A spec with no request and no decision keeps the state
  its file gives it. Were it to wait, every episode ever made would read as held at its
  first stage. Once a person was asked or has decided, the stage is accepted only while an
  approval holds, and is `awaiting_review` otherwise.
- **What comes after is still shown.** The later stages keep the state their files give
  them, and `dependenciesMet` says that what they rest on is not accepted. A rendered video
  does not vanish from the status because its spec was sent back.

### Sources and pins

*A source here is a folder of a channel, `sources/<name>/`: material made once, that an
episode pins and is compiled from. A `ResearchSource`
([ADR-0095](0095-research-has-a-shape.md)) is a record of what a text cites, one file in a
level's `research/sources/`, and nothing is made of it. No route or tool lists one as the
other.*

- **One list, one set of functions.** The list is `listSources` (`@studio/episode`), which
  `pva_sources` calls too. A pin is made, renewed and removed by the runtime's `addPin`,
  `renewPin` and `removePin`, which `vpr pin` calls for the first two.
- **A source's state is told without reading it.** ADR-0035 gives each file a hash and the
  source none. `sourceState` is one hash of every file's path, size and time of change: it
  moves exactly when a pin's check would look at a file again. It is a guard and says
  nothing of what the files hold; the inventory of a pin says that.
- **What was shown is said.** `expectedSource` is the source's state, `expectedHash` the
  pin file's. The source's is asked before its files are hashed and again after, so what is
  pinned or accepted is what the person saw, or nothing. The pin's is asked under its
  file's lock: one renewed while a removal was at work is not removed. A pin another process
  holds is waited for 3 s, then `pin-busy`: the history's own wait, 35 s, is for a file a
  run made and must not lose.
- **Whoever asks, the history says it.** Asked for through a route, a pin is written and
  removed through the unit's file history (ADR-0084): a `file-changed` line with whose it
  is, and an undo. A renewal undone puts the older inventory back, and the source reads as
  moved again.
- **A source is a folder of its channel's own.** One that is a link, or is in a
  `sources/` that is one, is listed with that said, and is neither pinned, with paths or
  without, nor renewed, nor read by the compiler; so is a pinned episode that is a link.
  Its state here would not move with what it holds. A pin made before says so, and its
  readers are stale. Whether links out of the library are followed is a decision of its
  own. A style's folder is not touched by this.
- **A README is a file, of a README's size.** A link, a folder, a pipe or one over 1 MiB is
  not read: the source's own row says so, and the others are listed.
- **A pin removed marks its readers.** The stages that read it are stale until they run
  again, as at a renewal. They are marked once the pin is renewed or gone, never for a
  change that was refused; if the mark cannot be written, the pin gets its file back. A pin on a source that
  moved is what tells that the episode is behind; taking it away must not say that all is
  well. A pin that cannot be read names no reader, so every stage is one.
- **The style's pin is the style's** (ADR-0054): it is listed and renewed as any, and
  neither made nor removed here.
- **Names.** A source's name is joined into a path (`sources/<name>`), so it is held as a
  unit's is ([ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md)), and so
  are a pinned episode's. A pin's id is the name of its file: one name, that begins with a
  letter or a digit. A clip's id is looked for in the log and joined into nothing.
- **`pin.changed`** says it on the event stream. The watcher has the unit's stages read
  again at any change of a pin's file, whoever wrote it.

### What a pin costs

A pin copies nothing and links nothing: it is a list of names, hashes, sizes and times.
Measured on a source of 5 GiB, five sparse files of 1 GiB, on a machine of four
processors. A sparse file costs no disk, so a source on a disk slower than about 1 GB/s
takes the disk's time instead.

| | Time | The longest the process was held |
|---|---|---|
| Listing the source, or its state | 2 ms | 0 ms |
| Pinning it (every file hashed once) | 5.1 s | 38 ms |
| Listing or checking the pin, nothing moved | 2 ms | 1 ms |
| The same, one file of 1 GiB touched and not changed | 1.0 s, at each reading | 3 ms |
| Renewing it, that file touched and a small one added | 5.8 s | 5 ms |

The same of a source of 100,000 small files in 100 folders, whose pin is 17 MB:

| | Time | The longest the process was held |
|---|---|---|
| Listing the source, or its state | 2.1 s | 41 ms |
| Pinning it | 12.9 s | 148 ms |
| Listing or checking the pin | 2.7 s | 145 ms |
| The status | 2.6 s | 110 ms |
| Renewing it, one file added | 15.1 s | 163 ms |

What is computed of many files is computed 10 ms at a time; what is left is the pin's one
file, read, hashed, parsed and written each in one go (parsing takes 60 ms). A test holds
the ratio of the longest hold to that parse, both in the process's own time, under 2.5: it
is 1.3 to 1.7, on an idle machine or a busy one, and was 4.8 before.

The pin of the first source is 1.1 kB on disk, some 200 bytes a file. Files are hashed as streams: before,
each was read whole, and a source with a file over 2 GiB could not be pinned at all.

### Footage

A picture the channel or the film keeps as a reference only is no footage of either
(ADR-0095). A film's log is an episode's by its unit alone. It is a file of the unit's
(`footage/catalog.json`) beside the media, sheets and proxies it names; what
`studio/film/src/footage.ts` asked of a film was its folder. The `scene` and `shot` of a
clip are words compared and shown, never a place, and are exempted from the guard of names
as a film's are (ADR-0097). So the functions take whose log it is, a
film by its name or a unit, and the same three routes are on the episode's prefix, held by
the same tests. A scene and a shot of a film have none of their own: they are refused, and
theirs is the film's.

**Nothing in an episode's pipeline reads it.** A film's cut names a clip as
`{ "project": "footage/…" }`; an episode's pictures and takes are read from `assets/` and
from its pins. The log of an episode is a record: what was shot for it, by whom, on what
terms.

What is said of a clip is its tags, notes, licence, origin, and the scene and shot it is
for. What the ingest found (its file, hash, sizes, proxy…) is not said by a request:
`annotateFootage` refuses it, for either log, the route and the agent's `pva_footage`
alike. The body that brings files into an episode is held to
`footage-answers.schema.json`; a film's is taken as before.

## What changes for a client

- `PATCH /api/films/:film/footage/:clip` takes `tags`, `notes`, `licence`, `origin`, `scene`
  and `shot`. Another field, or a value of another kind, is `400 bad-input`, and nothing of
  the request is written; it was stored as given.
- `POST …/stages/:stage/approve` and `…/reject`, asked with the operator's key, need
  `reviewOf`: `400 VALIDATION` without it. The status gives it (`reviewOf`, or
  `review.reviewOf` on a stage that follows its files), and `GET …/takes`. Every stage, a
  film's, a scene's and a shot's among them. By client:
  - the web app sent the status' already. For a stage completed before the digests of its
    files were recorded the status has none, and it could no longer have been decided on
    there: the page now reads it from the takes when it shows the stage;
  - `vpr approve` and `vpr reject` do not go through the routes, and are as they were;
  - the agent asks for a review (`pva_request_approval`) and names nothing, as before; so
    does any call with the gateway's token;
  - a client of one's own that approves or rejects with the operator's key sends it, or is
    refused.
- `…/reject` with a note of spaces alone is `400`.
- A stage whose files are gone, are empty or were never recorded cannot be decided on, as
  before, and says so (`blocked`, with which file): there is nothing to name. The way out is
  to put the file back, or to claim the stage again as a rerun. A completion so old that it
  names no attempt has a `reviewOf` that the routes take: the status, the takes and the
  decision number it by one rule. No stage that can be decided on is without a `reviewOf`:
  the takes give it where the status does not.
- The bytes a spec was approved on stay when a person frees the space of what is kept
  ([ADR-0094](0094-a-person-frees-the-space-of-what-is-kept.md)), as those a pin names do:
  put back, the approval holds again. Those of a spec sent back can go.
- **An episode already pinned to a source that is a link stops when the engine is
  updated.** The stage that reads it fails, naming the pin and the link; a renewal is `409
  linked-source`. The way out is to put the folder itself in `sources/`, where the link is:
  the pin holds again, with nothing to renew when its files are the ones pinned. Or to take
  the pin away.
- **A spec's decision has no button yet.** It is made by the routes and by `vpr`: the web
  app offers no action on a stage that follows its files. A client that adds one sends the
  stage's `review.reviewOf`, not `reviewOf`, which such a stage does not have.

## Consequences

- A spec that waits is among what waits in its series
  ([ADR-0098](0098-a-series-and-its-episodes-from-the-application.md)), with its request or the
  rejection that stands, and since when. One changed since it was decided on says no time: no
  record has it.
- An episode whose agent claimed and completed the `spec` stage in the journal has a
  request for review there that its status never showed. It now reads `awaiting_review`
  until a person answers.
- A reader without the operator's key (`vpr status` as the agent) reads a person's decision
  on a spec as `unverifiable` and the stage as waiting, as it does for every other gate.
- A pin of large files makes its request wait while they are hashed. The gateway goes on
  serving the others.

## Left open

- **What the approval of a spec gates.** The status alone. The tools that build the
  timeline, make the sheet and render ran with the spec sent back; the render asks for the
  sheet's approval, and with `sheet.approval: auto` no person is asked at all. The status
  says so in its words: the later stages are not held. Whether they should be is the
  library's owner's to decide. *Decided: ADR-0107.*
- The other stages of `series-production` that declare a person's review (`pictures`,
  `takes`, `check`, `render`) still answer that they have not completed. Each needs its
  files named, as the spec's are.
- `vpr pin add` and `renew`, and a style's renewal, still write a pin in place, with no line
  of the history; `vpr` has no way to remove one, and the agent has no tool for pins.
- **A pin on a whole episode takes its `pipeline.yaml` too**, as any file of it: saying the
  `models` of the pinned episode there
  ([ADR-0096](0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded.md)) marks the
  pin as moved, though nothing its readers use did. A pin with `paths` is not touched by it.
- An old completion that names no attempt can be decided on, but the status' `take` and the
  takes' listing leave its `attemptNumber` out, which `production-answers.schema.json`
  requires: a client that validates what it reads refuses the answer. It was so before.
- `pva_ingest_footage` and `pva_footage` take a film. The agent reads an episode's log as a
  file until they take a unit.
- Footage taken in is in no journal, a film's or an episode's, and nothing undoes it: the
  event stream says it as the file's change.
- A file touched and not changed is hashed again at each reading of the status, and a
  renewal does not end that: it finds nothing to accept and leaves the pin as it is.
- What the series' compiler takes from a pin is still read whole and in one go
  (`series-compile.ts`): pinning a file over 2 GiB works, compiling from one does not. The
  status names the pin and the file, and the spec can be decided on meanwhile.
