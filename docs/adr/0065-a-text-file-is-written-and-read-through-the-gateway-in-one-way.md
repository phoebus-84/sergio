# ADR-0065: A text file is written and read through the gateway in one way

## Status

Proposed; accepted when the change that implements it (#211, #234, #230) is merged.
Builds on [ADR-0013](0013-the-browser-connects-through-an-agent-gateway.md) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md). Decides no
more than what the code now does. Amended by
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md): what a change
replaces is kept whatever its size, and a restore is written through a temporary file;
the limit is that of a text.

## Context

A level's text (a treatment, a manifest, a log) could be written through two routes,
`PUT {level}/file/*` and `PUT {level}/files`, and each wrote in its own way (#211):
one kept no earlier content and refused in a shape of its own, the channel's and the
series' ignored `If-Match`, one wrote in place and announced nothing. A text was read
whole into memory whatever its size (#234), and the size of a text the gateway took
was three numbers. A client could not count on what a save keeps, how it is refused,
or how large a text it can read back.

## Decision

**Every change of a file through the gateway resolves its path with one guard,
`realTargetIn`, and every write of a text goes through one function, `writeText`
(both in `studio/gateway/src/routes/workspace-files.ts`); every read of a text keeps
to one limit.**

- **One guard, one lock.** A path is resolved to its real file, every symbolic link
  in it followed; where that is out of the level, the change is refused `403`. One
  change of a real file at a time (`withFileLock` on the real path), however the
  path is spelled; the earlier contents are kept under the real file's path.
- **What each change shares:**

  | | Guard and lock | Revision check | Earlier content kept | Temporary file and rename, mode kept |
  |---|---|---|---|---|
  | Write (`PUT {level}/files`, `PUT …/file/*`) | yes | yes | yes, `edit` | yes |
  | Create of a file (`POST {level}/files`) | yes | no: refused `409` when something is there | nothing to keep | yes |
  | Create of a folder | guard only | no | no | no |
  | Restore | yes | yes | yes, `restore` | no: written in place |
  | Delete | yes | no | yes, `delete` (a file) | no |

  The link itself is never replaced: a write follows it, a delete of a path that is
  a link removes the link. A rename makes a new file: a hard link to the replaced
  file keeps the old text. The temporary file has one name pattern, which the
  library's watcher leaves out; one left by a crash is neither cleaned nor said. A
  written file of a unit is announced once, `artifact-written`.
- **One refusal.** A write or a restore over a newer file answers the gateway's
  envelope, `409 CONFLICT`, with `details: { path, expectedRevision,
  currentRevision }` (`currentRevision` null for a file that is gone).
- **One limit.** A text is at most `TEXT_LIMIT`, 8 MiB of its bytes
  (`studio/gateway/src/lib/text-limit.ts`): sent whole up to it, and beyond it only in
  ranges, streamed and with no revision, with `413` and its size otherwise; a longer write is refused
  `413`; earlier contents are kept up to it. A route that writes a text takes a body
  of twice the limit.
- **The revision** is the first 16 hex digits of the SHA-256 of the bytes, in the
  answer and in `X-Content-Revision`, which a page of another origin may read.

## Consequences

- A new route that writes a text calls `writeText`, and one that changes a file
  otherwise resolves it with `realTargetIn` and locks the real file; each refuses
  through `refuseStale`, `refuseTooLarge` and `refuseOutside`: it does not write a
  file itself, nor keep its own earlier contents, nor answer a conflict in another
  shape.
- A new route that reads a text keeps to `TEXT_LIMIT`, or streams.
- Changing the limit, the refusal or the revision is a change of the gateway's API,
  and amends this record.
- Not decided here: the restore is not yet written through a temporary file nor
  announced, and an upload or a move takes neither the guard nor the lock; the answers of the file routes have no schema yet (#191).
