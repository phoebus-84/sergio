# ADR-0070: What is edited through the gateway is journaled, with whose credential asked

## Status

Proposed; accepted when the change that implements it (#229, #189) is merged. Decides
no more than what the code now does. Adds three kinds of journal event, which
[ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md) versions with the
contracts. Builds on [ADR-0065](0065-a-text-file-is-written-and-read-through-the-gateway-in-one-way.md)
(how a file is written and its earlier content kept) and
[ADR-0067](0067-a-claim-given-back-is-recorded-as-released.md) (how a new kind is
read by an older engine). Amended by
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md): an upload keeps what
it replaces, a line says when nothing was there and which step it is part of. Extended by
[ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md): a file the agent
changes by itself in a turn has its line too. Amended by
[ADR-0112](0112-a-cuts-history-is-its-own.md): the cut before an edit is kept,
and can be put back.

## Context

A unit's journal (`journal/events.jsonl`) said which stages ran, what was approved and
which take was chosen, and nothing of what a person or the agent edited (#229):

- `PUT {unit}/cut` and `POST {unit}/cut/assemble` wrote the cut over the one before and
  published `cut.changed`, with `by: "person"` whatever the credential of the request;
- a file written, made, moved, restored or deleted through `{level}/files`,
  `{level}/file/*`, `{level}/move`, `{level}/upload` and `{level}/revisions/restore`
  kept, at most, its earlier content in `.revisions/`, with no author;
- `PUT {unit}/manifest` and `PUT {unit}/control` rewrote `film.yaml` (or the scene's,
  the shot's) and `pipeline.yaml` in place.

A film's history, built on the journal, could not show any of it, nor say who did it.

## Decision

**Each of these changes, made through the gateway, appends one line to the journal of
the unit it changed, once it is made: `cut-changed`, `file-changed` or
`manifest-changed`. Each line's data is closed by its own definition in
`journal-event.schema.json`, and says whose credential asked, `origin`.**

- **`cut-changed`** (`change`: `edit` or `assemble`; `revision`; `previousRevision`, 0
  for no cut; `clips`; `tracks`; `origin`). The cut before is not kept by the engine:
  the line names it by its revision and nothing can put it back.
- **`file-changed`** (`change`: `created`, `written`, `uploaded`, `moved`, `deleted` or
  `restored`; `path`, relative to the unit's folder; `kind`, `file` or `directory`;
  `to` for a move; `revision`, the text's, when one was written; `previous`, the id of
  the earlier content the gateway kept, which `POST {level}/revisions/restore` takes,
  or null when none was; `restored`, the id put back; `origin`).
- **`manifest-changed`** (`document`: `manifest` or `control`; `keys`, the top-level
  keys whose value changed, was added or removed; `origin`). Written only when a key
  changed. The values are not kept.
- **Who.** `origin` is `human` for a request made with the operator's key and `agent`
  for one made with the gateway's token, never a constant; the line's `actor`, who
  wrote it, is `human` or `gateway` accordingly, as a render's is.
- **`cut.changed` says who the same way.** Its `by` is `human` or `agent` from the
  credential when the gateway wrote the cut, with `change` (`edit` or `assemble`), and
  `file` when another process did. It was `person` for every edit and `assemble` for
  every assembly, whoever asked.
- **Where a line about a file goes.** In the journal of the unit whose folder is the
  level of the route: an episode; a film, a scene or a shot, however the route names it
  (`/api/channels/<film>` is the film, `…/series/<scene>` the scene). A channel's and a
  series' own files are in no unit, and no journal is made for them: the engine keeps
  none at those levels, nothing reads one there, and one would be a second kind of
  journal with no stages to explain. Their changes are said on the event stream
  (`file-changed`) and nowhere else. A file of a shot written through the film's route
  is the film's line, with its path from the film's folder: it is where its earlier
  content is kept, and where a restore of it is asked. A change of a unit's own journal
  folder (`journal/…`, any unit's, through any level) writes no line: the line would go
  into the journal the change just replaced, and its undo could never hold. That the
  file routes let a client rewrite a journal at all is older than this record and left
  as it is.
- **Two kinds listed and never written are no longer written.** `comment-added`: a
  review thread's comments are its own file (`reviews/<id>.json`), and copying each
  into the journal would be a second record of one fact that can disagree with the
  first. `supersession-recorded`: a take replaced is said by `take-selected` (with the
  take it replaced) and a current render by `deliverable-current-changed`. Both stay in
  the schema's list of kinds, so a journal that holds one still holds to it, reads and
  replays as before (`fixtures/journal/with-unwritten-kinds.jsonl`); the writer
  refuses them. `attempt-recorded`, also never written by this project, is kept: it is
  one of the six events replay closes an attempt with, `execution-event.schema.json`
  defines it and the writer holds its fields, so it is the execution contract's, not
  the history's, to keep or drop.
- **Who is a credential, not a person (#189).** The engine knows two credentials: the
  operator's key, one per library, and the gateway's token, the agent's. A receipt is an
  HMAC with the operator's key (`receipt.mjs`), with no key id and no fingerprint, so
  nothing in a request tells one person from another holding the same key. `origin`
  says which credential asked and nothing more: no name, no id is made up. For a
  library shared by two people, a key per person (an id beside each key, written on the
  line and the receipt) is left open.
- **Putting a change back is asked of routes that exist (#189).** The engine already
  restores a file's earlier content (`POST {level}/revisions/restore`) and selects a
  stage's earlier take (`…/stages/:stage/select`). An entry of the film's journal
  (`GET /api/films/:film/journal`) carries `undo`, the request that does it: a
  `file-changed` line that wrote, restored or deleted a file whose earlier content was
  kept gives the restore of `previous`, guarded by what the line left: its revision as
  `expectedRevision`, or `null` for a delete (the restore then asks that no file be at
  the path), so a file changed or made again since is refused (409), not overwritten;
  a line with no such guard has no undo; a
  `take-selected` line with the take before gives the selection of that take, with the
  line's take as `expected`. No undo route is added. A cut keeps no earlier state (it
  is written over), so a `cut-changed` entry has none; nor does a create or an upload.
- **The journal is never why a change fails.** The line is appended after the change.
  When it cannot be (a full disk, a journal that is not a file), the change stands, its
  answer is the one it would have had, and the gateway's log says which line was lost.
  A line the contracts refuse is said the same way.

## Consequences

- **An older engine reading the same library** (contracts before these kinds) does not
  know them. Its replay reads execution events only and skips them, so a unit's stages
  replay to the same states (`fixtures/journal/with-edit-records.jsonl` replays to
  `before-stage-released.state.json`, as the journal without them does). A journal held
  to the older `journal-event.schema.json` fails on these lines (its kinds are a closed
  list), and an older writer cannot write one (`Unknown journal event type`).
- **What is left.** Not every edit made through the gateway writes a line yet. At a
  film's levels and beside them: a style's change (`POST /api/style/:project/:series`,
  its `params`, its `brief`, its `renew`, and a style applied when a film is made), the
  footage log (`POST /api/films/:film/footage`, `PATCH …/footage/:clip`), a music render
  (`POST …/music/render`) and an asset chosen (`POST …/assets/select`). Each is a change
  a film's history should show and does not; each needs its own kind or a `file-changed`
  line, and is left to a later change.
- A cut edited, a file written or a manifest changed by the agent's own tools or the CLI,
  which write the library directly, is still not journaled: only the gateway writes
  these lines. Its cut is said on the event stream as `by: "file"`.
- **Who an edit is said to be by is the credential's.** A person in the web studio who has
  not given it the operator's key sends the gateway's token, and is recorded as `agent`.
  The same credential decides who edits a cut through `PUT {unit}/cut` **with
  operations**: with the gateway's token they are the agent's, held to the lock guard
  the agent's own tools are held to (no change, move, removal or ripple of a clip a
  person locked, nothing on a locked track, no lock or unlock, no new track holding a
  locked clip). **A whole cut is not held to it**: `PUT {unit}/cut` with `{ cut }` is
  written as sent with either key, so the gateway's token can still replace or move a
  person's locked clips by sending the whole cut. Holding a whole cut to the locks (its
  locked clips compared with the cut it replaces) is left open.
- **The journal's routes take only the query they name** (`limit`, `before`, and `type`
  on a unit's): any other parameter, a cache-busting one included, is `400`.
- **`cut.changed`'s `previousRevision` is the revision the cut was at before the write**,
  not the request's `expectedRevision`, which it used to echo.
- **What is left of #228 for very large films: the first read after each start.** A
  film's journals are read whole once after the gateway starts, by the first request
  that reads them, to know their lines (or, over the bound, their blocks). In the order of size measured: some 2 s for half
  a million lines, 7 s for 2 million (800 MB), close to 30 s for 4.5 million, with the
  event loop held for up to some 200 ms at a time and the process growing by some
  hundreds of MB (278 to 750 MB at 4.5 million lines); each read after takes tens to a
  couple of hundred ms. Keeping what was read across starts is left open.
- **A journal has only grown when the last event read from it is still at its place** (#391):
  the gateway's reader holds to the start of that line, its id within it, and to the end of line
  it read up to, before it keeps the lines it had; with no event yet, to the last line that is
  none. The inode, the size and an end of line do not say it: a journal removed and made again
  may have all three. The check reads at most 513 bytes, whatever the journal's length. A page
  whose lines are gone, though the journal was read again whole, is of another journal: whoever
  reads a page through the reader begins it again from there, once (`begunAgain`), and refuses
  it in words the second time. So is one whose journal was removed meanwhile: begun again, it is
  answered as a unit with no journal is. Whoever asks for a journal twice in one page checks
  that the second is the first (`JournalReplaced`), and what a run spent is summed from ledgers
  that were all there at once. Limits:
  - The engine's writer only appends: a journal is absent for a moment only when something outside
    the engine unlinks it and creates it anew. A request in that gap answers an empty page, once,
    where it answered an error.
  - A journal made again with the same last event at the same place and other lines before it is
    still taken for grown, and so is one whose last lines are the same in their first 512 bytes
    with their ids past them. Asking for one of the old lines then reads the journal whole, and
    the page begins again. With no event in it yet, one made again with the same last line at
    the same place keeps the count of the lines before it, and an event among them is not seen
    until the journal is read whole.
  - A journal of empty lines alone is read whole each time it grows.
  - Over the reader's bound in memory no line kept is there to check by: a page read while its
    journal is made again may hold lines of both.
  - A film's or a series' page asked with a cursor of a journal made again since is the events
    after it in their order, or none, and not a refusal: its cursor is a place in that order.
  - A film's or a series' page filtered by step or type reads its units in turn: with several
    units' journals replaced within one request it can show one unit's lines from before beside
    another's from after. Each line was written, each unit's lines are whole, no sum is made from
    them, and the next request is right.
  - What a run spent holds its ledgers by the reading they came from: a reader bounded so small
    that it drops one ledger's lines for another's, and reads them whole again, may answer no sum
    rather than a sum. The server's defaults are far from that.
- An upload replaces a file without keeping what it replaced (ADR-0065 left it so):
  its line says `previous: null`, and its entry has no `undo`.
- An edit of the cut cannot be undone until the engine keeps the cut it replaced.
- Two people sharing a library with one operator's key are one `human` in the journal.
