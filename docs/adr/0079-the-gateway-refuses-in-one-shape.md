# ADR-0079: The gateway refuses in one shape, says no machine's paths, and answers 404 for what is not in the library

## Status

Proposed; accepted when the change that implements it (#186, #255, #200, #254) is merged.
Builds on
[ADR-0028](0028-contracts-scope-six-schema-families-with-typescript-bindings)
(its error envelope stays, for what is not an HTTP answer) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas)
(an answer a client reads is a schema). Supersedes nothing. Amended by
[ADR-0103](0103-a-request-that-starts-paid-work-is-made-once): a refusal given
again to a request with a key says the first request's correlation id.

## Context

The gateway refused in several shapes. Most routes answered
`{ error: CODE, message, correlationId, details? }` through `GatewayError`;
the film routes answered `{ error, message, problems }` beside it, the file
routes `{ error: "File not found", path }` or a bare Node message, the
reviews `{ error: "Thread not found" }`, a range that could not be served an
empty 416 (#186). A client had to know each route to read its refusal.

Some of those refusals said where the library is on the gateway's machine:
a channel's or a series' `file/*` answered a missing file with Node's
`ENOENT: no such file or directory, open '/home/…'`, and a folder with a 500
that said the same (#255).

And what is not in the library was answered as if it were there and empty:
the series of a channel that is not there `[]`, the episodes of a series that
is not there `[]`, an episode that is not there `200 null` (#200); the cut of
a scene or a shot that is not there `exists: false`, or 409 `no-cut`, or 403,
by route (#254).

ADR-0028 made an `ErrorEnvelope` schema (`{ code, message, retryable,
details? }`). Nothing in the repository emits it: the gateway's own shape is
the one every client reads (the web's `GatewayClientError`, the agent's
tools), and ADR-0028 gives no reason that applies to HTTP.

## Decision

1. **One shape.** Every HTTP refusal of the gateway is a `GatewayError`
   (`studio/contracts/schemas/v1alpha1/gateway-error.schema.json`):
   `{ error, message, correlationId, details?, retryable? }`, closed. `error`
   is a code, either `SCREAMING_SNAKE` (the gateway's own) or `kebab-case`
   (a family's: `no-unit`, `render-in-progress`). What a refusal carries
   beside its message goes in `details` (a film's `problems`, a file's
   `path`, a rendering in progress). `retryable: true` is said only by a
   refusal that means "not now" (the gateway not ready, a runtime or Pi that
   does not answer, too many requests, a render or cut busy); otherwise it is
   absent. A runtime that ran and refused is not "not now": it is 422
   `RUNTIME_REFUSED`, in the words it printed; only one that did not start,
   died, or did not answer in time is 503 `RUNTIME_UNREACHABLE` or
   `RUNTIME_TIMEOUT`. `correlationId` is the `x-correlation-id` the request
   sent when it is not empty, else one made for the request, whatever built
   the refusal (an `onSend` hook says it in every error body). A family's refusal (`FilmRefusal`, `FileRefusal`, `LibraryRefusal`
   …) narrows `GatewayError`; it does not add a shape.

   `ErrorEnvelope` stays, for what is not an HTTP answer; it is not the
   gateway's.

2. **No machine's paths.** A refusal never says the library's root or a path
   on the gateway's machine, and a system's error is not passed on as Node
   wrote it. A file that is not there is 404 `NOT_FOUND` with `details.path`
   as the client asked it; a folder asked as a file is 400 `BAD_REQUEST`;
   anything else is 500 `INTERNAL` with a message that says nothing of the
   machine, and the cause is logged. A message carried from a service is
   answered with the root taken out (`withoutLibraryPlace`). A journal that
   is there and cannot be read keeps saying the system's reason (`EISDIR`,
   `EACCES`) without a path, as `JOURNAL_UNREADABLE` did before.

3. **What is not in the library is 404.** A channel, a series, a scene, an
   episode or a shot that is not there answers 404 with a code of its own
   (`CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`, `SCENE_NOT_FOUND`,
   `EPISODE_NOT_FOUND`, `SHOT_NOT_FOUND`), the first missing level named, and
   `details: { level, unit }`. One that is there and empty stays `[]`. A film
   route asked of a unit that is not there answers 404 `no-unit`, before any
   other check and without writing anything. A write never makes the
   channel, series or episode it is asked of: a file written, a review
   thread opened, a snapshot or an `init` (which makes an episode, in a
   series that is there) is refused the same way, before anything is
   written.

4. **Held by a test.** `studio/gateway/test/one-error-shape.test.ts` starts a
   whole gateway over a scratch library, asks every route it registered (the
   server collects them with an `onRoute` hook) with names that are in no
   library (once with `{}`, once with a body each write takes), then every
   read with names that are, and holds every refusal to `GatewayError`, to
   point 2 and to the correlation id it sent, and the library to what it was.
   It also reads the gateway's source with the TypeScript compiler and fails
   on a refusal built by hand: a send at a status of 400 or more that is not
   a `GatewayError`'s `toJSON()`, a body with an `error`, a refusing status
   set apart from its body. A refusal is built by `errors/index.ts`.

## Consequences

- A client reads one refusal: `error` to decide, `message` to show,
  `correlationId` to find the gateway's log line, `details` for the rest.
- The changes are breaking for a client that read the old shapes: the film
  routes' `problems` and `rendering` moved under `details`; the listings and
  the episode detail answer 404 where they answered `[]` or `null`; the cut
  routes answer 404 `no-unit` where they answered `exists: false`, 409 or
  403. The contracts change in place, in `v1alpha1`, as #279 decided.
- A new route that refuses by hand fails the walker; a new route is walked
  without being listed.
- Not covered: the production routes that run a unit's stages still answer
  the execution service's refusal as `200 { ok: false, error }`
  (`ProductionRefusal`), which needs a status per runtime code; a WebSocket's error frames are not HTTP answers; an agent's
  message that fails is an answer of its own (`AgentMessageAnswer`), not a
  refusal.
