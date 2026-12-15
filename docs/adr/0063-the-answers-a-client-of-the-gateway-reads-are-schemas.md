# ADR-0063: The answers a client of the gateway reads are schemas in the contracts

## Status

Accepted. Implemented with this record for the routes that list the library and draw a
film's tree: `library-answers.schema.json` in `@studio/contracts` (#184). The other
answers a client reads (`GET /` and `/health`, the errors) are described by their own
issues (#185, #186); the event stream has its schema since #183, as the next paragraph
says. Amends the boundary review of the
contracts' [catalog](https://github.com/phoebus-84/sergio/blob/main/studio/contracts/docs/contract-catalog.md),
which kept the gateway's REST answers out of the contracts. Builds on
[ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md),
[ADR-0028](0028-contracts-scope-six-schema-families-with-typescript-bindings.md) and
[ADR-0062](0062-the-engine-ships-as-a-package-per-system.md).

The event stream (`GET /events`, `GET /ws`) has its schema since #183:
`gateway-event.schema.json`, one definition per kind of event. The gateway's tests
hold to it every event their runs make its code publish; seven kinds no test drives
(`artifact-written`, `message-added`, `message-updated`, `thread-resolved`,
`style.renewed`, `pi-stderr` and Claude's `agent_error`) are held by fixtures alone. It
is closed by the rule this record makes for
answers: "What the gateway builds is a record with no other properties. What it copies
whole from a library file … is an open object" (here, what Pi sends is forwarded open);
and "a field added to a closed answer is a change the compatibility policy classes, not
a free one". So a client pinned to a release of the contracts refuses a kind of event,
or a field of one, that a later gateway adds. Whether a stream should instead let a
kind it does not know pass is a question left to the repository's owner; this record
does not decide it.

The stream is not resumable: the gateway keeps no event once sent, and an event's id is
ordered only within one run of it. Resumption waits for a decision on a kept buffer of
events (in memory, bounded, or kept on disk), ids ordered across restarts, the answer
when the id a client asks from is older than what is kept, and the `Last-Event-ID` of
server-sent events with the WebSocket's equivalent.

## Context

`@studio/contracts` holds the schemas of what a library keeps and what the runtime
writes ([ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md)). The
gateway's answers were left out: the catalog's boundary review excluded
command-specific REST routes. They were typed twice by hand, in the gateway
(`studio/gateway/src/contracts/types.ts`) and in `studio/web`, and neither copy was
held to what the routes send:

- The gateway's stage status had `queued` and `cancelled`, which nothing sends, and
  lacked `blocked` and `stale`, which the execution service sends. Its stage declared
  `attemptCount`, `progress`, `blocked` and `stale`, which the route does not build,
  and not `produces`, which it does. The route built its stages through `as any`.
- An episode's scenes, its render and a film's tree were `Record<string, unknown>` or
  the film package's own types; nothing said which fields a client may count on.

Since [ADR-0062](0062-the-engine-ships-as-a-package-per-system.md) a client outside the
repository is built against a release of the contracts and compares it with the
`contracts` the gateway reports at `GET /`. The desktop application validates every
answer at its edge and reads nothing that has no schema there: it could not list a
library or draw a film's tree.

## Decision

**What a client of the gateway reads is a schema in `@studio/contracts`. The gateway's
tests hold each route's answer to its schema, and the gateway's types for those answers
are the bindings generated from it.**

- **A family per group of routes, a definition per answer.** The family's module maps
  each route to the definition of its answer and validates a document against it
  (`LIBRARY_ROUTES` and `validateLibraryAnswer` in `src/library-answers.mjs`), with
  fixtures, bindings and a fixture check like every other family.
- **An answer is described as the gateway serves it.** Required is what the gateway
  always sends; optional is what a library on disk may not hold, and the schema says
  when it is absent. If a schema could only be written by changing the answer (an
  envelope, a name that is not the domain's), it is not written: the change of the
  answer is decided first, as a change of the gateway's API.
- **No `apiVersion` or `kind` on an answer.** An answer does not outlive the request
  that asked for it; the version of the contracts at `GET /` says which schemas the
  gateway's answers meet.
- **Built is closed, copied whole is open.** What the gateway builds is a record with
  no other properties. What it copies whole from a library file (a QA report, a unit's
  manifest, an episode's curated scene fields) is an open object. A single value it
  copies (a film's title, logline, format) is typed as its file's schema types it.
- **Held twice.** A gateway test runs each route against a scratch library and
  validates the answer with the family's validator: what the routes send through a
  copy or a cast fails there. The gateway's types (`src/contracts/types.ts`) re-export
  the bindings (`@studio/contracts/bindings/ts/*.ts`, as `studio/series` imports
  them): a field the routes build that the schema lacks fails the type check.
- **The contracts' policy classes the change.** A new family is a new minor of the
  contracts, like any new contract kind; a field added to a closed answer is a change
  the compatibility policy classes, not a free one.

## Consequences

- **The gateway cannot change an answer without the contracts.** A field it starts or
  stops sending fails its own tests before a client that validates at its edge fails.
- **Some answers are described with their oddities, for the owner to change or keep.**
  An episode that is not there is answered `200` with `null`, not `404`. A film is
  listed as a channel with `seriesCount`, its scenes as series with `episodeCount`
  ([ADR-0050](0050-a-film-is-produced-at-three-levels.md)). `GET /api/films` copied
  `film.yaml`'s title, logline and format without checking them, so an invalid
  `film.yaml` made an answer that failed its schema; since #202 it takes each value
  only when the film's schema does, and the tree reports the same file's problems.
  Each change is a change of the API, decided on its own.
- **The fixture workspace is outside the rule.** The gateway serves canned answers when
  it is given no library (`libraryRoots: ["."]`). They are not what the schemas
  describe (projects without `kind`, episodes without `pipeline` or `updatedAt`,
  stages of another shape), so they are typed apart and let through by one cast in
  `server.ts`. Bringing them to the schemas or retiring them
  ([ADR-0027](0027-the-gateway-never-produces-artifacts.md) serves fixtures only behind
  an explicit flag) is open.
- **`studio/web` keeps its own types for now.** Nothing it reads changed; it can take
  the bindings as the gateway does.
- **A new route a client reads comes with its schema**, and the routes not yet
  described follow this record when they are.

## Not chosen

- **Response schemas in the routes**, served at `/openapi.json`. A client outside the
  repository is built against a release of the contracts, not against the gateway's
  source, and Fastify serializes an answer through its response schema, dropping what
  the schema does not name: a drift would silently change the answer instead of
  failing a test.
- **Bindings without validation.** The routes build some answers from what a library
  file holds and some through casts, which a type checker does not see; only a real
  answer validated against the schema shows them.
- **Validating every answer as the gateway sends it.** It costs every request, and it
  turns a drift into a failure for the person using the studio rather than for the
  developer who made it.
