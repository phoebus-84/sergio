# ADR-0065: A text file is written and read through the gateway in one way

## Status

Proposed; accepted when the change that implements it (#211, #234, #230) is merged.
Builds on [ADR-0013](0013-the-browser-connects-through-an-agent-gateway.md) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md). Decides no
more than what the code now does.

## Context

A level's text (a treatment, a manifest, a log) could be written through two routes,
`PUT {level}/file/*` and `PUT {level}/files`, and each wrote in its own way (#211):
one kept no earlier content and refused in a shape of its own, the channel's and the
series' ignored `If-Match`, one wrote in place and announced nothing. A text was read
whole into memory whatever its size (#234), and the size of a text the gateway took
was three numbers. A client could not count on what a save keeps, how it is refused,
or how large a text it can read back.

## Decision

**Every write of a text through the gateway goes through one function,
`writeText` (`studio/gateway/src/routes/workspace-files.ts`), and every read of one
through one limit.**

- **One write.** One write, restore or delete of a file at a time (`withFileLock`);
  refused when the file moved on from the revision the caller read; what it replaces
  is kept first as an earlier content (`{level}/revisions`); the text is written to a
  temporary file beside it (one name pattern, which the library's watcher leaves out)
  and renamed over it, keeping the replaced file's mode. A path that is a symbolic
  link, or goes through one, is written where it leads when that is inside the level,
  and refused `403` otherwise; the link is never replaced. A hard link to the replaced
  file keeps the old text. A file of a unit is announced once, `artifact-written`.
- **One refusal.** A write or a restore over a newer file answers the gateway's
  envelope, `409 CONFLICT`, with `details: { path, expectedRevision,
  currentRevision }` (`currentRevision` null for a file that is gone).
- **One limit.** A text is at most `TEXT_LIMIT`, 8 MiB of its bytes
  (`studio/gateway/src/lib/text-limit.ts`): sent whole up to it, and beyond it only in
  ranges, streamed, with `413` and its size otherwise; a longer write is refused
  `413`; earlier contents are kept up to it. A route that writes a text takes a body
  of twice the limit.
- **The revision** is the first 16 hex digits of the SHA-256 of the bytes, in the
  answer and in `X-Content-Revision`, which a page of another origin may read.

## Consequences

- A new route that writes a text calls `writeText` and refuses through
  `refuseStale`, `refuseTooLarge` and `refuseOutside`: it does not write a file
  itself, nor keep its own earlier contents, nor answer a conflict in another shape.
- A new route that reads a text keeps to `TEXT_LIMIT`, or streams.
- Changing the limit, the refusal or the revision is a change of the gateway's API,
  and amends this record.
- Not decided here: the restore is not yet written through a temporary file nor
  announced; the answers of the file routes have no schema yet (#191).
