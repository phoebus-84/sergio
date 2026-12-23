# ADR-0097: A unit is addressed by names, held in one place, and a link its owner made is a unit

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0071](0071-a-library-file-is-served-to-a-signed-address) (what
`/library/` serves), [ADR-0079](0079-the-gateway-refuses-in-one-shape) (a
refusal's shape) and
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator) (a tool
run by the operator is the agent's own). Supersedes nothing.

## Context

A channel, a series and an episode, or a film, a scene and a shot, are named by
a caller: in a route's address, in a tool's parameters. The layout module
joins those names into a path. The router decodes an address after it has split
it, so `..%2F..%2Fnotes` is one name, `../../notes`, and the path made of it
was out of the library. With either of the gateway's credentials the routes of
a unit's files, reviews and assets listed, read, wrote, moved and deleted
there. Some routes and tools held names to a slug, some looked for a `/`, some
asked only whether the folder was there; one that forgot was a hole.

A link is another matter. A person keeps an episode, a shot or a whole film on
another disk, and puts a link to it in the library. The routes of a unit, and
the tools that do not hold their unit's own path by the path guard, serve it.

## Decision

1. **One guard of names, in the contracts.** `guardUnitNames`
   (`studio/contracts/src/unit-address.mjs`) holds every parameter that names a
   unit, by whichever word. A name is one folder's name: not empty, no slash, no
   backslash, no NUL, not `.` nor `..`, and not one the library keeps for
   itself, which begin with `.` or `_` (but for `_`, a film's level itself:
   [ADR-0050](0050-a-film-is-produced-at-three-levels)).
2. **A name need not be a slug.** What the studio makes is given a slug by what
   makes it. A folder made by hand (`Vol. 2`) is addressed as it is called.
3. **It is asked in two places, and by no route or tool.** The gateway's hook,
   after the credential, holds every parameter of every route's path, and every
   word that names a unit in a query or a body, at any depth; the agent's
   registration of tools holds the same words in every call, by the values
   given and not by the tool's schema. One added later is held without asking.
   Where such a word is a document's own (a clip's `source.project` in a cut, a
   manifest's `metadata`, a workflow's inputs), the place is exempted by the
   route's or the tool's name, with why, in one list on each side. Whoever
   splits a unit out of one text (`/api/pi/start`) holds its parts itself. Tests
   walk the routes and the tools as registered, and add some that ask nothing.
4. **It does not look at the disk.** A unit that is a link its owner made is a
   unit, served as it was. Where a path below a unit leads is still the path
   guard's to say (`path-guard.mjs`), where it is asked, and `/library/` still
   follows no link out of the library (ADR-0071).
5. **A path is decoded once.** What checked a path hands on that path, encoded
   again for a library that takes an address: `/library/` checked one file and
   sent the one its name decoded once more would be.

## Consequences

- What a client sees change: a unit's name that is empty, `.` or `..`, or holds
  a slash, a backslash or a NUL, or begins with `.` or `_`, is answered `400
  BAD_REQUEST` with `details.reason` `UNIT_NAME` by every route, where some
  answered 404, 500, or a film's or a style's `bad-slug`.
- Only a folder made by hand can have such a name, since the studio makes slugs.
  One that begins with `.` or `_` was never listed, but its address opened, and
  no longer does. One with a backslash in it is still listed by `GET
  /api/channels` (and by the lists below it), and none of its addresses opens:
  it is to be renamed.
- What a clip of a film's footage was shot for, its `scene` and `shot`, stays free
  text (`INT. KITCHEN / DAY`, `3/4`): the footage's log keeps it, and it is
  compared and shown, never joined into a path.
- A route or a tool that names a unit by a new word adds the word to the
  contracts' guard: that much is asked of its author.
- Links out of the library stay two rules: the routes of a unit follow them,
  and the tools that make media, which hold their unit by the path guard, refuse
  them. Making them one is a decision for the library's owner, since either way
  something that works today changes.

**Left open.** An exempted place is matched by its spelling, `[]` for a list's
item, so an object with a key literally called `batch[]` is taken for the list
`batch` and what is under it is not held. Nothing reads such a key.
