# ADR-0132: What the gateway writes and answers is held where it leaves

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0030](0030-secrets-are-environment-only-and-dev-auth-is-explicit.md),
[ADR-0071](0071-a-library-file-is-served-to-a-signed-address.md) (the log hides a
signature) and
[ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (a refusal names no
path of the machine).

## Context

The gateway's log, the types its answers say and the places they name were each
held where a line, a type or a path was written: a list of a log's fields, a
table of types per route, a scrub in the routes that had been looked at.

## Decision

Each rule is held once, where things leave the gateway, and by name rather than
by route.

1. **A line of the log holds nothing that is named as a credential**, at any
   level, whoever wrote it. It is read as it is written (`logging/redact.ts`):
   what a header, a field, a parameter of an address or a variable names as a
   credential, or follows `Bearer`, is `[REDACTED]`, and bytes are counted. An
   address keeps its path and its other parameters. What nothing names (a key
   in a folder's name, `?t=<key>`, one alone after a `?`, a field whose name
   says nothing) cannot be known, and is logged; so is a short value with no
   quotes after a name and a colon (`password: hunter2`), which reads as a
   sentence. The rule errs the other way too: `cache key: <hash>`,
   `idempotencyKey` and `sort_key=…` are hidden, and are no secrets. Redaction
   takes time proportional to the text; a text longer than 16,384 characters is
   cut there, and says how long it was. What is said outside the log, as the
   gateway starts, is held to the same. It is no setting:
   `logging.redactSecrets` is taken and changes nothing. An audit's entries are held to the same rule; no gateway keeps an
   audit today.
2. **Every answer says `nosniff` and a type that is shown, not run**
   (`lib/answer-headers.ts`). What a browser runs (HTML, XML, a script) is sent
   as `text/plain`, what is not known as `application/octet-stream`. An SVG is
   `image/svg+xml` with a policy under which it draws itself and nothing more.
   The gateway serves no page of its own: if it is ever made to serve the
   studio, that route must be let past this rule, by its name and for its own
   files alone.
3. **An answer names a file from the library's top**, or by its unit, and the
   home folder as `~`; one of the engine's own is `(engine)/…` (`lib/places.ts`).
   A refusal, a production route's answer in the runtime's words and what a
   tool run says are held to it as they are sent or kept. A file's own
   text is never touched: it is served as it is.

## Consequences

- A route added is held to all three with nothing written for it. For the third
  it is also asked by `test/no-places.test.ts`, which fails for a route it does
  not ask, and names the one answer that says a place on purpose: `GET /`
  (`libraryRoots`).
- A file of a type the gateway does not know is downloaded, not shown.
- An answer 200 that carries another program's words outside a production route
  is still held by its route: `withoutPlaces` is what it calls.
- Left as they are: a place that is neither the library's, the engine's nor the
  home's (a browser in `/usr/bin`, as a tool says it); a path a person typed as
  a tool's parameter, which the journal keeps as it was typed; and, in the check
  of a provider's key, a key the provider writes in another form (in hex,
  escaped, reversed, broken every few characters, or a part of it in base64).
- `/health` is held by a rule of its own (`health/shown.ts`), which names a
  program by its last name and the engine as Sergio's folder.
- Not decided here: what the event stream says.
