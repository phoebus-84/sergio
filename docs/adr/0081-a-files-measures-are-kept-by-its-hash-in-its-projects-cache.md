# ADR-0081: What a file is measured to be drawn small is kept by its hash in its project's `.cache`, never beside it

## Status

Proposed; accepted when the change that implements it (#220) is merged.
Builds on [ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)
(the answer is a schema),
[ADR-0077](0077-one-file-one-key.md) (a file is found where it really is) and
[ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (its refusals). Supersedes nothing.

## Context

A client that draws a timeline or a grid of takes needs, for each file, its
length, its size, a small still and the peaks of its sound (#220). Footage had
them, in `footage/` beside its catalog; an edited recording had its peaks in
`<file>.peaks.json` beside it; nothing else had any. The issue asked for a
read that makes them at the first ask and keeps them "beside the file, as
`.peaks.json` is".

A derived file beside the file is a file of the unit to everything that reads
the unit's folder: it shows in the listings, it is kept in the revisions when
a route writes over it, it is said by the watcher as the unit's change, it is
named in the media lock of a channel's repository as if it were the work's
media ([ADR-0021](0021-generated-media-is-immutable-and-not-auto-committed.md),
[ADR-0045](0045-a-channel-is-its-own-repository.md)). And it would be made
again for each copy of the same bytes.

A project already has a place for what a machine makes for itself: `.cache/`,
which the channel's repository ignores, the media lock does not walk, and every
listing hides (`DEFAULT_UIIGNORE`): the channel's media hashes are kept in
it, and an episode's render keeps its segments in the episode's own.

## Decision

- **Kept by the content hash, in the project's `.cache/media/<sha256>/`**:
  `measure.json` (kind, length, size, rate, sound, bytes), and as the kind has
  them `poster.jpg`, `peaks.json` and, at its first ask, `sheet.jpg`. A file
  changed is another hash and is measured again; the same bytes anywhere in
  the project are measured once. Never beside the file. The hash is read once
  while the file stays the same file (its identity, size and times, as git's
  index does). What is kept by a hash depends on the bytes only: a file
  answered `other` by its name (a text) keeps nothing.
- **Trusted for what it holds**: a part is listed only when its file was
  made and holds something, and a kept measure whose parts are gone (a
  `.cache` cleaned by hand) is measured again. No link under the cache is
  followed: a hash folder or a part that is one is no kept measure.
- **Made whole or not at all**: in a folder of its own, renamed into place.
  A measure ended (its time-out, its last client gone, the gateway stopping)
  leaves nothing. A `.cache` that leads out of the project keeps nothing.
- **One measure, one probe, one peaks maker**: the footage's probe, still and
  sheet (`@av/video-composer`), the audio edit's peaks (`@av/audio-edit`'s
  `scan`, read as a stream, its window widened so that a sound is drawn with
  at most 10 000 pairs). No third copy.
- **Bounded**: one measure, and one hash, of a file at a time, a ceiling on
  how many run at once, a time-out on each, its FFmpeg (or its read) ended
  when no client waits for it; one who asks after that starts another.
- **One read, `GET {level}/media/*`**, behind the file route's credential and
  place checks (and no dot file or dot folder), its poster, sheet and peaks
  at `?part=`, each tagged by the hash for a client to keep and ask again. Listings that want
  these fields link to it; a field on a listing is built on it, not beside it.

## Consequences

- `.cache/media/` grows with every version of every file measured; nothing
  removes a measure whose file is gone. Removing `.cache/` loses nothing but
  the time to measure again.
- A file's measure is the machine's: another machine measures it again, and
  the same file in two projects is measured in each.
- A new derived thing a client draws (a proxy, a waveform image) goes in the
  same folder, by the same hash, and is not written beside the work.
