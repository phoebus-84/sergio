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
   after the credential, for every parameter of every route's path; the
   agent's registration of tools, for every tool. One added later is held
   without asking. A unit named in a query or a body is held where it is read,
   by the same guard. Tests walk the routes and the tools as registered.
4. **It does not look at the disk.** A unit that is a link its owner made is a
   unit, served as it was. Where a path below a unit leads is still the path
   guard's to say (`path-guard.mjs`), where it is asked, and `/library/` still
   follows no link out of the library (ADR-0071).
5. **A path is decoded once.** What checked a path hands on that path, encoded
   again for a library that takes an address: `/library/` checked one file and
   sent the one its name decoded once more would be.

## Consequences

- A folder whose name begins with `.` or `_`, never listed, is no longer
  reached by its address either.
- A route or a tool that names a unit by a new word adds the word to the
  contracts' guard.
- Links out of the library stay two rules: the routes of a unit follow them,
  and the tools that make media, which hold their unit by the path guard, refuse
  them. Making them one is a decision for the library's owner, since either way
  something that works today changes.
