# ADR-0077: A file of the library has one key, and every change of it, its lock and its history go by it

## Status

Proposed; accepted when the change that implements it (#251, #264) is merged.
Builds on [ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)
(the routes of a level's files) and
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md).

## Context

The routes of a level's files (`{level}/files`, `/upload`, `/move`,
`/revisions`, `/revisions/restore`, `file/*`) name a file by a path inside a
channel, a series or an episode (in a film: the film, a scene, a shot). One
file had several names, and the gateway decided by the name:

- the lock that keeps two writes of a file from interleaving (#239), and the
  store of its earlier contents, were keyed by the path as resolved: on a file
  system that folds case (macOS and Windows by default) `Notes.md` and
  `notes.md` are one file with two locks and two histories; a path through a
  link had its own until #211;
- a create, an upload and a move took no lock at all, and a folder deleted
  whole held the folder's lock, not its files';
- the store was `<the route's level>/.revisions`, so a file of an episode
  written through the channel's routes kept a history the episode's routes
  did not read;
- the unit's journal and the gateway's other records were files like any
  other to these routes (#264).

## Decision

- **One key per file.** Where a path of a level really is: the real path of
  its nearest folder that exists, every link resolved, and the rest as
  written; its case folded where the file system of the level's folder folds
  case. That is asked of the disk, not guessed from the platform: an entry of
  the level's folder that has a letter is looked up in the other case (the
  folder's own name, or a file made for it, when it has none), once per
  folder. One place says it, `studio/gateway/src/workspace/file-place.ts`
  (`placeIn`); every route that changes a file goes through it.
- **Every change of a file under the lock of its key.** A write, a restore,
  a create (of a file or a folder), an upload (every file it writes, at once),
  a move (both its paths, at once) and a delete. A lock on a folder is a lock
  on everything under it. A change waits only for changes asked before it that
  share a key with it, so opposite moves cannot wait on each other for ever.
  A lock is taken after the request's body is read and is released however
  the change ends; none is held across a wait on a person or the network.
  The locks are in memory: one gateway process serves a library.
- **One history per file, at the level that holds it.** The store of earlier
  contents of a file is the `.revisions` of the innermost level whose folder
  holds it (by the layout, not by the route), whichever level's route wrote
  it. What the stores of the levels around it kept before is read too, newest
  first with the rest, and restored from; it is never written again and never
  moved, so nothing kept is lost.
- **The records only the engine writes are listed in one place**
  (`studio/gateway/src/workspace/engine-records.ts`) and refused to every
  route of a level's files that changes something, 403 `ENGINE_RECORD`,
  judged by the same key, so neither a link nor a case gets around it. The
  watcher and the listings ask the same list. A reference's frozen snapshot
  (`reviews/references/…`) is one by its names; the render and the report a
  reference names are decided by reading the series' references that are not
  withdrawn, so they are the reference's while it stands, and the episode's
  again once it is withdrawn.

## Consequences

- A new route that changes a file of a level takes `placeIn`'s key and
  `withFileLocks`; one that keys by a path as sent reopens #239 and #251.
- A new record the engine alone writes is added to `engine-records.ts`, and
  is refused to the routes from then on.
- On a file system that folds case, the store of a file is reached by any
  spelling of it, as the file is. A history is not merged across two levels
  on disk: what the outer levels kept stays where it is, read, until a person
  removes it.
- Case folding is tested by the function that decides it, with both answers;
  this repository's machines keep case, so no test runs on a disk that folds.
- Known limit: whether case folds is decided once per level's folder, by its
  ASCII letters. A unit reached through a link onto a volume that folds case
  otherwise than the level's folder is not told apart: its files are keyed as
  the level's file system would key them.
