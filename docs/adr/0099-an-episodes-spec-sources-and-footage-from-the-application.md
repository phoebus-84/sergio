# ADR-0099: An episode's spec is decided on, its sources pinned and its footage logged from the application

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0035](0035-shared-material-is-pinned-never-copied.md) (pins are made, renewed and
removed through the gateway, and a pin can be removed),
[ADR-0069](0069-a-decision-names-what-it-is-about.md) (a decision on a stage that follows
the unit's files) and [ADR-0050](0050-a-film-is-produced-at-three-levels.md) (the
footage log is a unit's, not only a film's).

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
  file's lock: one renewed while a removal was at work is not removed. The stages that
  removal had already marked stay marked, which asks for work again and hides nothing.
- **Whoever asks, the history says it.** Asked for through a route, a pin is written and
  removed through the unit's file history (ADR-0084): a `file-changed` line with whose it
  is, and an undo. A renewal undone puts the older inventory back, and the source reads as
  moved again.
- **A pin removed marks its readers.** The stages that read it are stale until they run
  again, as at a renewal, in a line written before the pin goes. A pin on a source that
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

The pin is 1.1 kB on disk, some 200 bytes a file. Files are hashed as streams: before,
each was read whole, and a source with a file over 2 GiB could not be pinned at all.

### Footage

A film's log is an episode's by its unit alone. It is a file of the unit's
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

An episode's bodies are held to `footage-answers.schema.json`, which is closed. A film's
are taken as before.

## Consequences

- An episode whose agent claimed and completed the `spec` stage in the journal has a
  request for review there that its status never showed. It now reads `awaiting_review`
  until a person answers.
- A reader without the operator's key (`vpr status` as the agent) reads a person's decision
  on a spec as `unverifiable` and the stage as waiting, as it does for every other gate.
- The review gates what the status says, not what a tool does: the tools that build a
  series' timeline and render it ask for the sheet's approval, as before, not the spec's.
- A pin of large files makes its request wait while they are hashed. The gateway goes on
  serving the others.

## Left open

- The other stages of `series-production` that declare a person's review (`pictures`,
  `takes`, `check`, `render`) still answer that they have not completed. Each needs its
  files named, as the spec's are.
- `vpr pin add` and `renew`, and a style's renewal, still write a pin in place, with no line
  of the history; `vpr` has no way to remove one, and the agent has no tool for pins.
- `pva_ingest_footage` and `pva_footage` take a film. The agent reads an episode's log as a
  file until they take a unit.
- Footage taken in is in no journal, a film's or an episode's, and nothing undoes it: the
  event stream says it as the file's change.
- A file touched and not changed is hashed again at each reading of the status, and a
  renewal does not end that: it finds nothing to accept and leaves the pin as it is.
- What the series' compiler takes from a pin is still read whole and in one go
  (`series-compile.ts`): pinning a file over 2 GiB works, compiling from one does not.
