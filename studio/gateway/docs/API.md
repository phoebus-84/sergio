# Sergio Gateway — Public API Contract

Version: 0.1.0 | OpenAPI: `GET /openapi.json`

## Overview

The Sergio Gateway is a trusted local backend that connects browser
clients, the Pi coding agent RPC, and filesystem production state.

- **Default**: loopback-only (`127.0.0.1`), ephemeral port
- **Auth**: Bearer token (auto-generated on first start, stored in `.gateway-token`)
- **Transport**: REST + WebSocket + SSE
- **Content-Type**: `application/json`

## Authentication

All endpoints except `/health` and `/openapi.json` require a Bearer token
(the gateway's token, or the operator's key) in the `Authorization` header;
a library file takes a signed address instead (below):

```
Authorization: Bearer <token>
```

The token is generated on first start and written to `.gateway-token` with
`0o600` permissions. Use the token from that file.

WebSocket connections pass the token as a query parameter:
```
ws://127.0.0.1:{port}/ws?token=<token>
```

**The name the gateway is called by** (#221, ADR-0071). Every request, the
public routes, a preflight and the WebSocket's upgrade included, is refused
`403 FORBIDDEN` with `details.reason: "UNKNOWN_HOST"` unless its `Host` is
`127.0.0.1`, `localhost` or `[::1]` at the port the gateway bound, the host
it is bound to when that is a name, or a name of the `allowedHosts` setting
(`name` at the bound port, `name:port` at that port). This closes a DNS
rebinding: a page whose own name was pointed at the gateway's address still
sends its own name.

### A request that starts work is made once: `Idempotency-Key`

A request can be sent once and reach the gateway twice: a browser's network
stack sends it again when its connection is cut before any of the answer came,
and so may a proxy or a client's library. On the routes where a second is a
second piece of paid or long work, or a second unit, a client makes a key for
one piece of work and sends it with the request (ADR-0103, ADR-0125):

```
Idempotency-Key: 2f0f3c1e-8a4b-4f0e-9d62-6f1f6f3f2b11
```

`{unit}` is `/api/channels/:channel/series/:series/episodes/:episode`, and
`{level}` that, a series or a channel:

| Route | What a key's one request starts |
|---|---|
| `POST {unit}/agent/messages` | a turn of the agent |
| `POST {unit}/reviews`, `POST {unit}/reviews/:threadId/messages` | a thread or a message, and a turn of the agent when the unit's session is live |
| `POST {unit}/stages/:stage/execute`, `POST {unit}/execute` | the stage's attempt, or each stage's until one stops |
| `POST {unit}/tool-runs` | a run, a `readOnly` tool's too |
| `POST /api/films/:film/units/:scene/:shot/cut/render`, `POST {unit}/cut/render` of an episode | a render, preview or final |
| `POST {level}/music/render` | a piece's render |
| `POST /api/films/:film/footage`, `POST {unit}/footage` | files brought in: copied, probed, their proxies made |
| `POST /api/channels`, `POST /api/channels/:channel/series`, `POST …/series/:series/episodes`, `POST {unit}/init` | a channel, a series, an episode, made |
| `POST /api/films`, `POST /api/films/:film/scenes`, `POST /api/films/:film/scenes/:scene/shots` | a film, a scene, a shot, made |

- **The key** is 16 to 128 letters, digits, `.`, `_`, `:` and `-`
  (`RequestKey` of `gateway-error.schema.json`; `newRequestKey()` of
  `@studio/contracts/src/request-key.mjs` makes one). It is one piece of
  work's: a client that means to have the work done again makes another.
- **A repeat**, the same key with the same route, unit and body, gets the
  first request's answer, status and body to the letter, with the header
  `Idempotency-Replayed: true`, and starts nothing. One that comes while the
  first is at work waits for its answer. In a refusal given again the
  `correlationId` is the first request's: the one the log has it under. The
  order of the body's fields does not matter.
- **It is kept with the unit's files**, across a restart of the gateway, for
  thirty days, and after that while it is among the unit's latest thousand: a run's `202` is given again though the run itself
  is held no longer. A key is known for the unit (for music, the level) it was
  sent to, and for the credential that sent it.
- **An error says what became of the key**, whatever refused the request but a
  gateway that is closing (its bare `503` is not in the one shape, and says none:
  read it as `kept`):
  `details.requestKey` (`KeyedRefusal`, ADR-0124; a `502` `NotHandedOver` has it
  beside its other fields). It says with which key to ask again:
  - `kept`: the key is held, for as long as said above, and the same request with
    it gets this same answer (`409 REQUEST_KEY_ANSWER_NOT_KEPT` where it was too
    large to keep, or made room). The work may have begun: a new key may pay for it twice, so look at
    the unit first. A `500` or a `502` once the work was about to begin, and a
    `4xx` once some of it is done (footage refused after one of its files was in);
  - `freed`: nothing was done that was paid for or is left, and for thirty
    days nothing will be with this key, even by a request that arrives late: a new
    key is safe (but for a gateway that was silent for five minutes, was thought
    gone, `REQUEST_KEY_UNANSWERED`, and goes on after all), and
    the old one is refused, `409 REQUEST_KEY_LET_GO`. A `4xx`, a `503`, or a `500`
    that came before the work. A `retryable` refusal that says `freed` is asked
    again with a new key;
  - `not-taken`: refused before the key was looked at (`401`, a body that is not
    one, a level that is not there), or what became of it could not be written, as
    on a full disk: mend it, and send the same key.
  An answer `200` that says a stage is `blocked` is an answer, and is kept.
- **One new key for each piece of work**, however many answers the old key gets. A
  request can be answered twice, by two gateways or for two sendings: a client
  that has sent a new key after one `freed` sends no other when a second comes,
  as the late `503`, `retryable`, of a gateway that was suspended.
- **No answer at all**, a connection that dropped: send the same request with the
  same key, and do what its answer says.
- **Refused** (`RequestKeyRefusal`), with nothing started. No refusal and no log
  line says the key:
  - `400 REQUEST_KEY_MALFORMED`;
  - `422 REQUEST_KEY_REUSED`: the key was sent before with another request;
  - `409 REQUEST_KEY_AT_WORK`, `retryable`, with `Retry-After` in seconds: another
    gateway on the library is at work on it. Send the same request with the
    same key again; a new key would have the work done twice;
  - `409 REQUEST_KEY_UNANSWERED`: the gateway that took it is gone, or could not
    write its answer. `details.started` lists what it was to start, as far as
    the unit's records know: `{ what, id, attempt?, state }`, `what` a `message`
    (its entry in the session), a `run`, a `stage` (with its `attempt`) or
    `footage`, or a `unit`, and `state` `not-started`, `completed`, `failed`, `cancelled`,
    `released`, or `not-known` for one in flight when the gateway stopped.
    `details.work` is `not-begun` when the work is known never to have begun: a
    new key is safe. It is `not-known` otherwise: a client looks at the unit
    first, since a new key may pay for the work twice;
  - `409 REQUEST_KEY_ANSWER_NOT_KEPT`: the work was done and answered,
    `details.status`, and that answer was over 256 KiB or made room for later
    ones (a level's keys take 16 MiB together). `details.read` is the path to
    `GET` that says what it made. A tool's run is held until the gateway
    restarts: once it answers `404 RUN_NOT_FOUND`, the unit's journal has the
    run's line, `GET {unit}/journal?correlationId=<run>`;
  - `409 REQUEST_KEY_LET_GO`: a request with this key was refused before anything
    was started, `details.status`. Send it with a new key.
- **Making a unit can be asked again safely with its key** (`UNIT_MAKING_ROUTES`
  of `request-key.mjs`, ADR-0125). A client makes a key for each press of "New",
  and sends the same request with it until it has an answer: the unit is made
  once, however often and however late the request comes. What is its own:
  - a key is one making's in the whole library: with another name, title, parent
    or kind it is `422 REQUEST_KEY_REUSED`;
  - a refusal lets the key go, `requestKey: "freed"`, and so does a `500` that
    left nothing of the unit (`write-failed`): no request with that key makes it
    later, though the name is free by then, and a new key is safe;
  - `500 made-unfinished`, with `details: { unit, kind, made: true }`, is a unit
    that is made and is there, whole, and something after it that failed. Open
    it. The key is `kept`, the same answer is given again, and nothing makes it twice;
  - `500 making-not-known`, with `details: { unit, kind }`, is a making that
    failed on a disk that could not be looked at after: the unit may be there or
    not. Look in the library before asking again. The key is `kept`;
  - an error with `details.left` is of a unit that is not made, and of which
    something is at its own place: files that somebody else wrote in it
    meanwhile, or that the disk would not give up, with the folders they are in;
    or, with `409 name-taken`, a folder that somebody else put there meanwhile,
    of which nothing was changed. It is never the folder the unit was to be in.
    The name is taken by it, and `message` says how. What the library shows there as a
    unit may hold somebody's work: look at it, and ask with another name. Only
    what it shows as none is to be moved away or removed. The key is `kept`;
  - after a gateway that was killed, `409 REQUEST_KEY_UNANSWERED` has in
    `details.started` `{ what: "unit", id, state }`, `id` its names with `/`
    between: `completed` when it is in the library, made by this request or by
    another, which says nothing of what comes after (a scene's place in a
    sequence, a style): open it and look. And `not-started` when it is not, with `details.work: "not-begun"`:
    a new key makes it, unless `message` says what has its name now. An episode begun by `init` that is there is `not-known`;
  - `init` can do part of its work before it refuses, so an error once it has
    begun leaves the key `kept`: a new key finds the episode, or begins it.
- **A cut's render** replays its `202` though the gateway that rendered has
  stopped: when `rendering` is null in the film's tree, or in an episode's `GET …/cut/render`, and the cut's `status`
  names no newer render, it is gone, and a new key starts it again.
- **Without the header** nothing is told from anything else, and nothing is
  kept. Every other route ignores it.

### The library's files: `GET /library/<path>` (signed address or token)

A file of the library, with `Range` (`206`, `Content-Range`; `416` past its
end), to a request that carries one of (#221, ADR-0071):

- **a signed address**, for one path until its time, which a `<video>`, an
  `<img>` or an `<audio>` can carry: `/library/<path>?exp=<unix
  seconds>&sig=<signature>`. The path signed is the address's, each segment
  percent-decoded once; the key is `HMAC-SHA256(token,
  "sergio/library-signature/v1")`, the gateway's token's; the signature is
  `base64url(HMAC-SHA256(key, exp + "\n" + path))` without padding. A client
  that holds the token signs itself (`signLibraryPath` in
  `@studio/contracts/src/library-signature.mjs`; ADR-0071 has a worked
  example); any other asks the route below;
- **the token or the operator's key** in the `Authorization` header, for a
  client that reads a file with `fetch`.

`401 UNAUTHORIZED` without either (the token in the address, `?token=`, is
none). `403 FORBIDDEN` for a signature that does not open the path
(`details.reason: "SIGNATURE_INVALID"`), one past its time
(`"SIGNATURE_EXPIRED"`), one whose `exp` is more than twelve hours ahead
(`"SIGNATURE_TOO_LONG"`), and for an address with `..`, `.`, an empty segment
(a doubled or trailing slash) or a slash, a backslash or a NUL inside a
segment. `404 NOT_FOUND`, once the credential holds, for no such file, a
folder, a dot file or a file in a dot folder (but for a kept version of a file it
serves, `<unit>/.revisions/<path>/<id>`, ADR-0106, and for a file's proxy,
`<project>/.cache/media/<hash>/proxy.mp4`, ADR-0111, each by its exact name and
through no link), a link that leads out of the
library or to a dot file, and a file a disk that folds case found under
another case than the one signed. The log shows `exp` and hides `sig`.

A file's proxy is sent as the library's other files are, but for what a client
may notice: a `304` says no `Content-Type` and no `Content-Length`; a `HEAD`
says the file's real length; `If-Match` and `If-Unmodified-Since` are not read;
a `Range` of several parts gets the whole file, and one that is malformed `416`.

| Route | Answer |
|---|---|
| `POST /api/library/signatures` | `LibrarySignatures` of `library-answers.schema.json`: `{ paths, life? }` in, up to 1000 `/library/…` paths as the answers give them, signed for `life` seconds (3600 unless asked, at most 43200); `{ expires, signed: [{ path, url }] }` out, `url` the path then `?exp=…&sig=…`. A path the mount would serve nothing at refuses the request, `400 BAD_REQUEST` with `details.index`: a client leaves out a path `canonicalLibraryPath` (`@studio/contracts/src/library-signature.mjs`) refuses before it asks, as the web studio does, so one such path does not take its batch down |

The paths the other answers give (`url`, `renderUrl`, `posterUrl`, a
footage's `url`, a frame's or a render's `url`) are unsigned: a client signs
the ones it shows.

## Endpoints

### `GET /health` — Health Check (public)

Reports independent readiness of four components:

```json
{
  "overall": "healthy",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "gateway": {
    "status": "ready",
    "askedAt": "2024-01-01T00:00:00.000Z",
    "lastChecked": "2024-01-01T00:00:00.000Z"
  },
  "runtime": {
    "status": "ready",
    "detail": "vpr 0.11.0",
    "askedAt": "2024-01-01T00:00:00.000Z",
    "lastChecked": "2024-01-01T00:00:00.000Z"
  },
  "agent": { "backend": "pi", "label": "Pi" },
  "pi": {
    "status": "ready",
    "detail": "Pi 0.84.2 (pi on PATH): 0 live sessions",
    "askedAt": "2024-01-01T00:00:00.000Z",
    "lastChecked": "2024-01-01T00:00:00.000Z"
  },
  "adapter": {
    "status": "ready",
    "detail": "3 providers: fal: unknown (FAL_KEY set; not checked here: POST /api/keys/fal/check), tts: ready (model=none), ffmpeg: ready (ffmpeg 7.1)",
    "askedAt": "2024-01-01T00:00:00.000Z",
    "lastChecked": "2024-01-01T00:00:00.000Z"
  }
}
```

**Status values:** `ready` | `degraded` | `down` | `unknown`

**Overall:** `healthy` when no component is `down`, otherwise `unhealthy`.

**What it asks.** Nothing: a read starts no program and calls nobody, with a
credential or without. It answers what is kept, and each part says when it last
said it (`askedAt`, `null` before it did). The runtime (its doctor) and the
adapter (FFmpeg, the speech worker) are asked when the gateway starts; a read
that carries the token or the operator key has them asked again, behind its
answer, when the last asking began a minute ago or more. The agent is asked as
below.

The `pi` part is the agent's, whichever the gateway runs: `agent` names it
(`backend`, `label`; `null` when there is none). It is `ready` when the agent
can converse as far as is known without a turn, `degraded` when it was found and
has nothing to converse with, `down` when none can be used or the last session
did not start, `unknown` when that is not known yet or only a turn would say;
`detail` says why and what to do. What a program of the agent's printed is not in
it: a message's answer, the unit's session and `GET /api/agent/models` have that. A
start the gateway itself refused, for a file in the folder, is said in its own words,
and looked at again at each read.
A login made since is not seen here until a request that carries a credential
asks again: `GET /api/agent/models` does, for each agent that can be asked
without a turn (Pi, Codex), when the answer is old. No part's `detail` names a
place of the machine.

On Pi it says which Pi the gateway starts, its version and the sessions live.
With no session live it says what that Pi said of its models, and when: with
none it can run, for want of a provider's key or a login, the part is
`degraded`; until it has said, `unknown`. Pi is asked once when the gateway
starts, and again by `GET /api/agent/models` and a session's start when the
answer is over ten minutes old (ten seconds, when it had none or could not
say). It is a Pi started only for the question, offline and with no prompt, in
the home of the person who runs the gateway, since that is where its login is:
it reads `settings.json`, `auth.json`, `models.json` and `models-store.json` in
Pi's own folder (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). It changes none of
them; as any start of Pi, it locks each while it reads it, and makes an empty
`auth.json` and `models-store.json` where there is none. It is `down` with why
when no Pi can be used (none found, or none of 0.80.4 or later, each named with
its version, or that it did not say one within 5 s) or when the last session
did not start (with what Pi said), until one does; when what refused it was a
file of the folder it starts in, the folder is looked at again at each question. A choice that found no Pi to
drive is made again when next asked for, 10 s or more after it settled, so a Pi
slow to answer or installed meanwhile is taken without a restart; until the new
choice settles, the part says the last one; reading `/health` is not asking. Codex is chosen the same way, and is `down`
when it is not logged in. On Claude the part is `down` when this installation
holds no Claude Code; `ready` once a turn was taken, or when the gateway's
environment holds what logs it in (`ANTHROPIC_API_KEY`…, set, not checked);
`degraded` when the last turn was refused for the account; else `unknown`: a
login Claude Code keeps itself is not looked for, and is known at the first turn.
On any of them, `POST /api/pi/stop` of every session or a failed
`POST /api/pi/start` makes it `down` with that, until a session is live.

Both this answer and `GET /`'s have a schema in `@studio/contracts`,
`gateway-info.schema.json` (#185): `HealthReport` and `GatewayInfo`, held to
by the gateway's tests (`test/gateway-info.test.ts`); a client holds what it
receives to them with `validateGatewayInfo` from
`@studio/contracts/src/gateway-info.mjs`. A part's `detail` is absent when
there is nothing to say: the gateway's own part has none.

`/health` asks no provider anything, and sends no key anywhere (#238). The
adapter's fal line says whether `FAL_KEY` (or `FAL_API_KEY`) is set:
`fal: unknown (FAL_KEY set; not checked here: POST /api/keys/fal/check)`.
Whether fal takes the key is asked by that route, behind the token.

### The providers' keys (authenticated)

| Route | Answer |
|---|---|
| `GET /api/keys` | `ProviderKeys`: every key the engine reads, by name |
| `POST /api/keys/<provider>/check` | `ProviderKeyCheck`: whether the provider takes the key |

`GET /api/keys` lists each key with its `provider`, its `purpose`, whether
the agent the gateway starts has it (`set`) and where (`source`), and
whether it is `checkable`. The agent has a key when the gateway's
environment, which it inherits, holds it (set there even empty, the agent
uses that); or, for a key it also reads from a file (`ENV_FILE_KEY_NAMES`: every
one but the harness's own), when the `.env` it reads holds it and the
environment has it under neither of its names:
the file `SERGIO_ENV_FILE` names, else the checkout's `.env`, else the
library's, read by the agent's own rule (`parseEnvFile`). The check route
checks the key the agent will use, from wherever it finds it. It never answers a value, a part of
one, or a length. The list is one, in `@studio/contracts/src/provider-keys.mjs`,
which the agent's readers take their names from; a gateway test reads the
engine's source and fails when a key is read that the list lacks.

`POST /api/keys/<provider>/check` asks one provider. Only fal has a request
that checks a key and does no work: an empty input, which fal refuses with a
422 after checking the key and the account, so nothing is generated or
billed. Its `result`:

- `accepted`: fal takes the key. `refused`: fal does not know it.
  `account`: fal knows it but will not work for it (a locked account, no
  balance), with fal's own words in `detail`.
- `unset`: none of the provider's keys is set; nothing was sent.
- `unreachable`: fal did not answer, or answered something that says
  nothing of the key.
- `uncheckable`: every other provider. Nothing can be said, and nothing is
  sent: no probe that could spend money is made.

A result fal gave (`accepted`, `refused`, `account`) is kept for **ten
minutes** (`keptUntil`) and answered again without asking. It is kept under
a digest of the key it was asked with, held in memory only: a changed key is
asked again, never answered from the old key's result. `unreachable` is not
kept. Two asks at once with the same key send one request. A provider that
reads no key is 404.

### `GET /` — API Root (authenticated)

Returns what the gateway is, what it serves, and where its endpoints are:

```json
{
  "service": "sergio-gateway",
  "version": "0.1.0",
  "engine": { "version": "0.4.2", "commit": "0123456789ab" },
  "contracts": "0.9.0",
  "docs": "/docs",
  "health": "/health",
  "openapi": "/openapi.json",
  "ws": "/ws",
  "libraryRoots": ["/absolute/path/to/library"],
  "agent": {
    "backend": "claude",
    "label": "Claude",
    "choice": { "model": "sonnet", "effort": "high" },
    "defaultModel": null,
    "takesHold": "next-turn"
  }
}
```

- `version` is the version of this API, the one at the top of this page.
  It is not the release of Sergio: that is `engine`.
- `engine` is the release of Sergio the gateway runs from, and its `commit`
  when the engine package's manifest or git can say (`null` otherwise).
- `contracts` is the version of `@studio/contracts` the gateway runs with:
  a client compares it with the version it was built against, by that
  package's compatibility policy (ADR-0062).
- `libraryRoots` are the libraries this gateway serves, as real paths.
- `agent` is the agent the gateway runs (`AVG_AGENT_BACKEND`: `pi`,
  `claude` or `codex`), the one a unit's session routes below converse with, or `null`
  when the gateway runs none. When its model can be chosen it also says the
  studio's `choice` (`model` and `effort`, each `null` for the default), the
  `defaultModel` a `null` model runs (`AVG_CLAUDE_MODEL` for Claude, `null`
  where the backend chooses), and `takesHold`: when a live session takes a
  new choice (see "The agent's model and effort" below).

### `GET /openapi.json` — OpenAPI Spec (public)

Returns the full OpenAPI 3.0.3 specification including all route schemas
and the bearer token security definition.

### `GET /ws` — WebSocket (authenticated via query param)

Real-time event stream. Asked without a WebSocket upgrade, it answers `404
NOT_FOUND` in the one error shape (it was a 404 with an empty body).
Messages are JSON-encoded, newline-delimited (JSONL),
each an event as below; the first is `workspace` `connected` with
`{ protocol: "websocket" }`. A client may send `{"type": "subscribe",
"channels": [...]}` to receive only those channels; one whose `channels` is
not a list of names is passed over, and the client keeps what it had.

Two more parameters of the address narrow what is sent, from the first event on:
- `unit=<channel>/<series>/<episode>` (`<film>/<scene>/<shot>`, `_` for a level
  itself): of the units' events only that one's; an event that names no unit is
  still sent.
- `notByAgent=true`: not the review threads and replies written with the
  gateway's token, which are the agent's. An agent asks it, so that its own
  words never wake it. Only `true` is a yes.

The unit named there is in the gateway's log, in the line of the request (level
`info`, the default); the token is not.

Client-initiated ping/pong:
```json
{"type": "ping"}
{"type": "pong"}
```

### `GET /events` — Server-Sent Events (authenticated via Bearer header)

SSE stream for simpler clients. Requires `Authorization: Bearer <token>`.
Each message is one `data:` line holding an event as below; the first is
`workspace` `connected` with `{ protocol: "sse" }`, and a `: heartbeat`
comment comes every 30 s. A page of another origin is answered as on every
other route: `Access-Control-Allow-Origin` with its origin when
`allowedOrigins` holds it, and `Vary: Origin` whatever the origin.

### The events

Every message of both streams has a schema in `@studio/contracts`,
`gateway-event.schema.json` (#183): the envelope `{ schema:
"gateway-event/v1alpha1", id, channel, type, timestamp, data, episodeSlug? }`
and, for each channel and type, its `data`, one definition per kind. A client
holds what it receives to it with `validateGatewayEvent` from
`@studio/contracts/src/gateway-events.mjs`; the gateway's tests hold every
event it publishes to it (`test/support/hold-events.ts`). What the gateway
builds is closed; what Pi sends is forwarded open, with Pi's type and data.

| Channel | Types |
|---|---|
| `workspace` | `connected`, `file-changed`, `artifact-written`, `unit-created` (a channel, a series or an episode made through the gateway, #299, ADR-0098), `proxy-ready`, `proxy-failed` (a file's proxy that was asked for, ADR-0111) |
| `pipeline` | `stage.started`, `stage.completed`, `stage.failed`, `stage.changed`, `stage.claim-lapsed`, `stage.take-selected`; `review.requested`, `review.answered`, `review.invalidated`; `journal.appended`; `cut.changed`; `sections.changed` (sections of an episode that are no longer as they were last said: [below](#the-sections-of-an-episode)); `unit.manifest-changed`, `unit.control-changed`; `render.started`, `render.progress`, `render.completed`, `render.failed`; `tool-run.started`, `tool-run.progress`, `tool-run.completed`, `tool-run.failed` (a tool the operator runs, ADR-0085); `style.renewed`, `pin.changed` |
| `review` | `thread-created`, `message-added`, `message-updated`, `thread-resolved` |
| `pi` | `session-entry`, `session-created`, `session-closed`; `agent_start`, `message_end`, `tool_execution_start`, `tool_execution_end`, `agent_end`, `agent_cancelled`, `agent_error`, each with its `backend` (`"pi"`, `"claude"` or `"codex"`); `turn-recording` (`state` `started`, then `ended`: a message to the agent waits, in `phase` `recording` for what its last turn changed to be recorded, in `phase` `preparing` for the unit's files to be noted before it has the words, ADR-0090); with Pi, `state-changed`; with Claude, `session-ready` |
| `adapter` | `pi-stderr` (a line Pi or Codex wrote on stderr, or what the gateway says of them there: a dialog of an extension's it refused, an extension's notice or error, a request of Codex's that asks a person something (an approval, an elicitation) it refused, Codex's warnings and errors, a line over its 16 MiB bound it did not read) |

The gateway builds every event of the `pi` channel from what the agent did,
whichever the backend (ADR-0075, ADR-0076). Pi's and Codex's own events are
read, never forwarded: a tool's input and output, and every streamed word,
stay between the gateway and the agent. `agent_end` of a turn that failed
says why in `error` when the backend says it in words (Pi: the model's
error; Codex: the turn's error). Codex says what a turn used in tokens, not
in money: its `agent_end` and `agent_cancelled` carry `costKnown: false`
(their `costUsd` is then 0, which says nothing, and `turnCostUsd` is absent)
and `tokens`, the turn's and the session's counts. A client reads an absent
`costKnown` as true.

`episodeSlug` is the unit's key (`channel/series/episode`, `film/scene/shot`
with `_` for a level itself) on every event about a unit, with two
exceptions the schema states: a stage's event carries the unit's last
position alone (as its `data.episode`, `_` for every film), so its
`data.unit` is the key (#208); and `file-changed` the path's first three
parts.
A stage's event is said when a unit's stages are read again and one is not
in the state last read: when the unit's journal changes, when a claim found
live runs out, and every 10 s for half an hour after the journal last
changed. A unit is read once at a time; a reading asked while one runs is
done once after it.

At its start the gateway reads every unit that keeps a journal once, saying
nothing (for hundreds of units this takes minutes). After that, a unit read
for the first time says one event per stage, from `previousState:
"unknown"` (#236). A client receives that burst:

- for a unit made after the start;
- for a unit that had no journal at the start, at its first journal write;
- for a unit changed before the start's reading reached it, or whose
  reading then failed;
- once for each unit of a tree copied into the library.

A claim that runs out writes nothing: the gateway reads the unit again at
the claim's `expiresAt` and says `stage.claim-lapsed` (`unit`, `stageId`,
`holder`, `expiresAt`, `newState`), then the stage's own `stage.failed`.
That reading is an ordinary one: it says any transition it finds.

`stage.take-selected` (`unit`, `stageId`, `attempt`, `previousAttempt`,
`origin`, `locked`) is said whenever a stage stands on another take, whether
or not its state moved (#244): when a person or the agent chooses one
through `POST …/stages/:stage/select`, and also with every completion that
selects its own take (`origin: "policy"`, `previousAttempt: null` for a
stage's first).

`journal.appended` (`unit`, `entry`, the whole line as
`journal-event.schema.json` holds it) is said for each line appended to a
unit's journal, or to that of a channel's or a series' own files (`unit` is then
`<channel>/_/_` or `<channel>/<series>/_`), after the start, whoever wrote it: the gateway, the runtime,
the CLI or the agent's tools (#228). It is read from the file the watcher
says changed, one reading of a journal at a time, from where the last one
stopped: once per line, in the order of the lines, and a line still being
written once it ends. The lines a journal held at the start are not said:
the gateway takes where each journal ends at once, as it starts, and reads no
change until it is done; a line appended while it does is said. A line
that is no event this version reads is not said. A journal made after the
start is said from its first line; one replaced by another file, cut
shorter, or rewritten in place (the last line the gateway read is no longer
where it read it) was not appended to: nothing of it is said, and the lines
appended after it are. A client that keeps a unit's history reads a page
again after such a rewrite: it is not told of one. A known limit: a line
appended within the same half second as such a replacement or rewrite (the
watcher says both as one change) is taken for part of it and not said; a
page read again holds it. Telling the two apart would mean keeping every
journal's ids, or reading every journal whole at the start. A client keeping a
unit's history reads a page (`GET …/journal`) and adds what this says; a
line it already holds has the same `id`.

`review.requested` (`unit`, `stageId`, `at`, `origin`, `note?`) and
`review.answered` (the same with `decision`, `approved` or `rejected`) are
new (#209): a client kept no list of what waits for a person, and learnt of
a rejection by nothing, since a rejected stage stays `awaiting_review` and
only its `stateReason` changes. They are read with a unit's stages, from the
review records its journal gains (`approval-requested`, `approval-granted`,
`approval-rejected`, whoever wrote them: the stage's own gate when it
completes, `origin: "policy"`, the agent, a person through `…/approve`,
`…/reject` or `vpr`), one event per record, in order. They say the record as
written; whether a person's decision holds is the gate's, and the stage's
`stage.*` event says what it concluded. A unit read for the first time since
the start says the last record of each of its stages. Making a film, a scene or a shot publishes no event of its
own: its files' `file-changed` say it.

`file-changed` (#231) has `unit`, the key of the unit the path is in (absent
outside every unit), and `change`, which describes the path when the
watcher flushes, about half a second after the last change of it: `written`
(with `entry`, `file` or `folder`) when something is there, `removed` when
nothing is. Changes of one path within that window are one event, so a
write then a removal within it is only `removed`. A file replaced by a
rename (an atomic save, as `PUT …/file/*` makes) goes on being heard
(#240). On Linux the gateway watches each folder of the library (links are
not followed). Nothing in a `.cache/` folder is said or watched: the
renderer's and the measures' caches are the machine's own, and a render or
a measure writes many half-made files there that are no client's news. A folder moved in gives one event per path inside it; a
folder removed gives `removed` for it and, as far as they were heard before
its watch closed, for the paths in it: read a folder's removal as the
removal of everything under it; a folder
moved out or renamed gives one `removed` for the folder itself (and,
renamed within the library, `written` for its new name and each path in
it).
When the system has no watch to spare, the gateway warns once with how many
folders go unheard. On macOS and Windows the system watches the tree.
`render.progress` names in `data.unit` the unit being rendered as a person
names it (`film/scene`), which is a unit under the one asked for during a
cascade.

**The stream is not resumable.** An event's `id` is unique and increases
within one run of the gateway, but starts again with it, and the gateway
keeps no event once sent: neither route takes a `since` or a
`Last-Event-ID`, and SSE messages carry no `id:` field. A client that
reconnects reads again what it shows: a unit's status and its tree, its cut,
and its session with the agent with `?after=` its last entry.

### The library (authenticated)

What a client reads to list the library and draw a film's tree has a schema
in `@studio/contracts`, `library-answers.schema.json` (ADR-0063): the
gateway's tests hold each route's answer to it, and a client holds what it
receives to it with `validateLibraryAnswer` from
`@studio/contracts/src/library-answers.mjs`.

A unit's `title`, in every answer below, is its manifest's (`film.yaml`,
`scene.yaml`, `shot.yaml`; `channel.json`, `series.json`, `episode.json`), or
`null` when it has none (#207): a client shows the slug. The listing used to
answer the slug in words ("First Light") and the film routes the slug, two
names for one unit; one rule now answers all of them (`unitTitle` in
`@studio/contracts/src/unit-title.mjs`).

| Route | Answer |
|---|---|
| `GET /api/channels` | `ChannelList`: the channels and the films, each with its `kind` |
| `GET /api/channels/:channel/series` | `SeriesList`: a channel's series, a film's scenes in running order; `[]` for a project that is there with none; `404 CHANNEL_NOT_FOUND` for a project that is not there |
| `GET /api/channels/:channel/series/:series/episodes` | `EpisodeList`: a series' episodes, a scene's shots; `[]` for a series that is there with none; `404 CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND` or `SCENE_NOT_FOUND`, `LibraryRefusal`, for one that is not there (#200; it answered `[]`) |
| `GET /api/channels/:channel/series/:series/episodes/:episode` | `EpisodeDetailAnswer`: an episode or a film's unit in detail; `404` `CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`, `SCENE_NOT_FOUND`, `EPISODE_NOT_FOUND` or `SHOT_NOT_FOUND`, the first level that is not there, `LibraryRefusal` with `details.level` and `details.unit` (#200; it answered `200 null`) |
| `GET /api/films` | `FilmList`: each film with what of its `film.yaml` the film's schema takes (#202): `title` when it is a non-empty string (else `null`), `logline` when it is a string, `format` when it is a format the schema takes (else `null`). A film whose `film.yaml` breaks its schema is listed all the same, and its tree says what is wrong; the list used to copy the values unchecked, and one such film broke the whole answer's schema |
| `GET /api/films/:film/tree` | `FilmTree`; `404 no-unit` for a film that is not there |
| `GET /api/films/:film/reviews/waiting` | `ReviewsWaiting` (#209): `{ waiting, unread }`, every stage of the film, its scenes and its shots in `awaiting_review`, in running order, each with `unit`, `ref`, `level`, `stageId`, `name`, `outputArtifacts`, `request` (the last request for its review: `at`, `origin`, `note`; null when the journal holds none) and `rejection` (the stage's last answer when it is a rejection and no work was completed or take selected for the stage since, so the rejection of the work under review, standing through a request asked again with no new work; null otherwise); `unread`, the units whose stages could not be read, with why; `404 UNIT_NOT_FOUND` for a film that is not there |
| `GET /api/films/:film/journal` | `FilmJournal` (#228, #189): `{ film, entries, earlier, unread, malformed, unfinished }`, the journals of the film, its scenes and its shots as one list, newest first by event id, each entry with `unit`, `level`, `event` and `undo` (below); `limit` 1 to 200, 50 by default; `before` a cursor; `earlier` the oldest entry's cursor when there are older ones, `<id>@<unit>#<offset>`: an entry is its unit, its id and its line, newest first by id, then unit, then line, so a unit copied from another (with its ids) loses and repeats nothing across pages; a bare id asks the entries of a lower id; `unread`, each unit whose journal cannot be read, with the system's reason; `malformed`, each unit with lines that are no event, and how many; `400 BAD_REQUEST` for a query it does not take; `404 UNIT_NOT_FOUND` for a film that is not there |

A channel and a series are made with a name and a title, the rest optional
(#299): `{ slug, title, description?, pipeline?, style? }`. `slug` is the
engine's name, as every other route takes one (lowercase letters and digits,
single hyphens, at most 64 characters). `pipeline` is the text of the unit's
`pipeline.yaml`, read by the runtime's own reading of a declaration before it
is written: one the runtime would refuse for every episode under the unit
(`pipeline: 123`) is refused. `style` is a template by id or title, looked for
before anything is made and applied once the unit is.

A route makes a unit once and never over anything (ADR-0083): a person who
asks for a new channel never lands on one that is there. (The agent's
`pva_create_channel` and `pva_create_series` ensure a unit instead.) What is a
channel, a film or a series is what the listing shows: a series can be made
in any channel `GET /api/channels` lists, and a name it lists is taken by
what it lists it as. Two clients making the same unit at once get one 201
and one 409. A refused call keeps nothing it wrote, and removes nothing it
did not write: a file is taken back only while it is as the call wrote it, in
the folder the call made. A unit is built whole beside its place and given its name
in one step, so another writer making it, or a write the system refused, is
found before any of it is there (ADR-0098). On a style that does not hold, or one
with a file that is not the asker's to write, the unit's files and the style's copy are taken back, and whatever
something else wrote into it meanwhile stays, named in `details.left`. On a style that
could not be applied because the library was busy, or because somebody else applied the same one to the
unit first (`style-exists`; theirs is left whole), the unit stays: `201`, with `style: null` and
`styleNotApplied: { code, message }`, a sentence that says why and what to do. No route refuses
a unit that is there whole. A channel and a
series are no units: their journal says the changes of their own files alone
([below](#the-history-of-a-series-and-of-a-channel)) and starts empty; their making is said on the event stream,
`workspace` `unit-created` with `{ kind, channel, series, unit }`.

| Route | Answer |
|---|---|
| `POST /api/channels` | `201 ChannelCreated`: `{ kind, slug, title, createdFiles, style, styleNotApplied? }`, the files by their place in the library; `400 bad-slug` or `bad-input` with `details.field` (`slug`, `title` up to 120 characters, `description` up to 2000, `pipeline`); `409 name-taken` with `details.takenBy` (`channel`, `film`, or `folder` for what the listing does not show) and `details.unit`; `404 no-style`, `409 ambiguous-style`, `422` for a style that cannot be applied to a channel; `500 write-failed` for a write the system refused, nothing kept; `500 made-unfinished` for a unit that is there though what comes after failed, `500 making-not-known` where the disk does not say. Takes an `Idempotency-Key` |
| `POST /api/channels/:channel/series` | `201 SeriesCreated`: `{ kind, channel, slug, title, createdFiles, style, styleNotApplied? }`; `404 CHANNEL_NOT_FOUND` (`details.level`, `details.unit`) for a channel the listing does not show, or a film; `400` as above (a series' `description` up to 4000; `approach`, how its episodes are meant to be made); `409 name-taken` (`takenBy: "series"`, `unit: "channel/series"`); a style, and `500`, as above. Takes an `Idempotency-Key` |

### A series and its episodes (authenticated)

What a person does with a series and its episodes from an application
(ADR-0098). Only a channel's: a film's scenes and shots, which the unit
routes spell the same way, are `404 CHANNEL_NOT_FOUND` here and have the
film's routes. A name that is no unit's is `400 BAD_REQUEST`, `UNIT_NAME`
(ADR-0097). Bodies, queries, answers and refusals are
`series-answers.schema.json` in `@studio/contracts`
(`src/series-answers.mjs`). `…` is `/api/channels/:channel/series/:series`.

| Route | Answer |
|---|---|
| `POST …/episodes` | An episode, made once, as a channel and a series are: `EpisodeCreation`, `{ title, slug?, description?, request?, pipeline?, approach? }`. `slug` left out is made from the title; `request` is the words it is asked for with, written in `artifacts/episode-request.md`; `pipeline` is the text of its own `pipeline.yaml`, when it is not to run its series'; `approach`, its own parts of how it is made (below). `201 EpisodeCreated`: `{ kind, channel, series, episode, createdFiles, styleNotApplied? }`, `episode` as the listing gives it, `styleNotApplied` when which style it reads could not be noted, the library being busy. `400 bad-slug` or `bad-input` with `details.field` (a field that is none of these, a title no name can be made of, a pipeline that is not found); `404 CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`; `409 name-taken` (`takenBy`: `episode` or `folder`); `403 outside-library`; `500 write-failed`, `500 made-unfinished` and `making-not-known` as a channel's. Takes an `Idempotency-Key`. Journaled in the episode as `unit-created`, said as `workspace` `unit-created` |
| `GET` · `PUT …/episodes/:episode/manifest` | The episode's own record · `EpisodeManifestChange`, `{ set?: { title?, description?, approach?, places? }, expectedHash? }`; `places`, the ids of the places it uses, all of them, or null (ADR-0133). Both answer `EpisodeManifestAnswer`: `{ unit, level, title, description, manifest, identity, approach, approachUnread, problems, problemsLeft, hash }`: what the listing calls it by, `episode.json` and `episode.yaml` whole, and in `problems` each file that is `missing`, `unreadable` or `differs` from `episode.json`. A change is written in every file that says the title or the description (`episode.json`, `episode.yaml`, `.workspace/metadata.json`), making those missing that have some of it to say; a title nobody gave stays missing; with `expectedHash`, only when none of the three moved since, else `409 revision-conflict` and nothing written. `422 bad-manifest` for an `episode.json` that does not parse. Journaled as `manifest-changed`, said as `pipeline` `unit.manifest-changed`, when what the episode is called or about, or the places it uses, changed; like a film's manifest, what was there is not kept, and its entry has no `undo` |
| `GET` · `PUT …/manifest` | The series' own record, `series.json`, with how its episodes are meant to be made · `SeriesManifestChange`, `{ set?: { approach }, expectedHash? }`, which changes that alone. Both answer `SeriesManifestAnswer`: `{ unit, level, title, description, manifest, approach, approachUnread, problems, problemsLeft, hash }`. With `expectedHash`, only when the file has not moved since, else `409 revision-conflict`; without, a change that finds it moved is made again on what is there. A change is a line of the series' own journal (`GET …/journal?own=true`), `file-changed` of `series.json`, with its `undo`, except the line that makes the file (`change` `created`), whose `undo` is null. `409 FILE_BUSY` (retryable); `422 bad-manifest` for a `series.json` that cannot be read, or an approach that would not hold |
| `GET` · `PUT …/sheet-approval`, and `/api/channels/:channel/sheet-approval` | Who reviews the layout sheet of the episodes ([above](#who-reviews-a-layout-sheet)) · `SheetApprovalChange`, `{ approval: "review" \| "auto" \| null, expected? }`, null taking away what this level says. Both answer `SheetApproval`: `{ unit, level, approval, from, file, state, problem, declared, agent: { auto, why }, revision }`: what is in force, the level and the file that say it, and whether the agent's credential may have `auto` in force now, which `GET` always says: a `PUT` does not read the journals for it, and its answer has no `agent`, but to the agent where `auto` is in force. `403 operator` to it where not, in the words of `agent.why`; `409 revision-conflict` with `details.sheetApproval`; `409 unreadable` for a `settings.yaml` that does not parse, left as it is; `409 value-in-use` as of `PUT …/control`; `409 FILE_BUSY` (retryable). Every other value of the file stays, and the change is a line of the level's own journal, `file-changed` of `settings.yaml`, with its `undo` |
| `GET` · `PUT /api/channels/:channel/manifest` | `400 bad-unit`, always: a channel has no approach, each of its series says its own |
| `GET …/waiting` | `SeriesWaiting`: `{ channel, series, waiting, next, episodesRead, unread }`: each stage of each episode that waits for a person, by the episodes' names, with `unit`, `ref`, `kind`, `source`, `since`, `stage` (as the status route gives it to the caller, `reviewOf` with it), `request` and `rejection`. `kind`, the same whoever asks: `review`; `attendance` (only a person may take it, stale or not, and no other stage comes first); `holder` (a person has claimed it); `retry-limit`; `budget`. A layout sheet to sign is a `review` with `source: "files"`; so is an episode's spec asked, sent back or changed since (`stage.review`), whose `since` is when it was asked or sent back, null otherwise. `limit` 1 to 200, 50 by default; `after`, what `next` named: a call reads at most 200 episodes, so a short page can have a `next`. `review.requested`, `review.answered`, `review.invalidated` and the stages' events say when to ask again |
| `GET …/journal` | `SeriesJournal`: `{ channel, series, entries, earlier, unread, malformed, unfinished }`: the journal of the series' own files and its episodes' as one list, newest first by event id, each entry with its `unit` and `level` (`<channel>/<series>/_` and `series` for the series itself), paged and with `undo` as a film's; `limit`, `before`, `type` and `correlationId`; `own=true` for the series' own lines alone |

**How it is meant to be made** (`approach`, ADR-0082) is a film's, on a series and an
episode: `picture` (`sources`, `mostly`), `sound` (`voice`, `music`, `effects`, `ambience`) and
`direction`, every part optional. A series is made with one (`approach` in the body of
`POST /api/channels/:channel/series`), and so is an episode; one that does not hold is `400 bad-input`
there, with `details.field` `approach` and `details.problems`. In an answer, `approach` is what holds,
part by part and the sound field by field, each `{ value, from }`, `from` `episode` or `series`, or null
when neither says. In a change, `approach` is merged the same way: what is given replaces what it names,
null takes it back (an episode's part is its series' again), what is not named stays; one that would not
hold is `422 bad-manifest` with `details.problems`. Where a file is there and could not be read,
`approachUnread` names its level (`episode`, `series`), and a null is then *not known*, not *unsaid*. A
part written by hand that does not hold is read as not given, and `problems` has it, `invalid` with its `path`.
`problems` says the first few, 5 of each approach, 16 and 8 KiB in all, and `problemsLeft` counts the others; so do the
`details` of a refusal, 5 and `problemsLeft` when there are more. A `series.json` over 256 KiB, like a file of an episode's
record over 8 MiB, is not read, and is `unreadable`.

### Films (authenticated)

A film's units are addressed as `:film/units/:scene/:shot`, with `_` for the
level itself: `/api/films/tide/units/_/_` is the film, `…/units/010-shore/_`
a scene, `…/units/010-shore/020-close` a shot (ADR-0050). The library
listing (`/api/channels`) lists films beside channels with `kind: "film"`,
their scenes as series and their shots as episodes, and every episode route
works on a film's unit.

| Route | |
|---|---|
| `GET /api/films` · `POST /api/films` | The library's films · create one (never overwrites) |
| `GET /api/film-formats` · `GET /api/cut-effects` | The delivery formats a film can choose · the picture and sound effects a cut can use, with their parameters |
| `POST /api/films/:film/scenes` · `POST /api/films/:film/scenes/:scene/shots` | Create a scene · a shot |
| `GET /api/films/:film/tree` | The film in running order: every scene and shot with its manifest, its cut, where its renders stand, what to do next, and the render in progress |
| `GET /api/films/:film/reviews/waiting` | What waits for a person's review in the film, with the request and the last rejection of each stage (#209); kept current by `review.requested`, `review.answered` and the stages' events |
| `GET` · `POST /api/films/:film/footage` · `PATCH /api/films/:film/footage/:clip` | The footage log · bring files on this machine in · change a clip's entry (`footage-answers.schema.json`; an episode's is [below](#an-episodes-footage-authenticated)) |
| `GET` · `PUT …/units/:scene/:shot/manifest` | A unit's manifest · `{ set?, order?, expectedHash? }`, `UnitManifestChange` (#194): the fields and the order written together, only when the result holds; with `expectedHash`, only when the file is still in that state, else `409 revision-conflict` and nothing written (below). Both answer `UnitManifestAnswer` (#193): `{ unit, level, manifest, problems, hash }`, the manifest as its file holds it (open; null when the file is missing or does not parse, with the problem `missing` or `yaml`) and `hash`, the state it is in. A scene or a shot that is not there is `404 no-unit` on both (the read answered it 200 with the problem `missing`), and a film that is not there too |
| `GET` · `PUT …/control` | Who decides in a unit and in the levels under it, as the pipelines they run: `UnitControl`, with, of each value, the level and the file that say it, whether anything of it is `underWay`, and which unit of it is `unjudged`, and `warnings`, what a person choosing is told · `{ pipeline?, scenes?, shots?, expected? }`, `UnitControlChange`, null taking a declaration away: [below](#who-decides-in-a-film) |
| `GET` · `PUT …/cut` | The cut with its problems and status · `{ cut \| ops, expectedRevision }`: refused with `409 revision-conflict` when the cut moved on since it was read. `ops` are edited as the credential's: with the operator key a person's; with the gateway token the agent's, refused `400 bad-edit` to change, move, remove or ripple a clip a person locked, to touch a locked track, to lock or unlock, to add a track holding a locked clip (#229), or to change the place of a locked track, or of one with a locked clip, among the others (ADR-0113). A whole `cut` sent with the gateway token is held to the locks the same |
| `POST …/cut/undo` · `POST …/cut/redo` | Take back the last step of the cut · do again the step last taken back ([ADR-0112](../../../docs/adr/0112-a-cuts-history-is-its-own.md)): `{ expectedRevision }`, `CutStepBack` in `film-cut.schema.json`. The cut the step leads to is written as a new revision, one more than the cut's. With the operator's key, whoever made the step; with the gateway's token, the agent's, only its own (its edits, and the assemblies it asked for), and to do again only one it took back itself: `403 operator` for any other, and `400 bad-edit` when the step would change what a person locked. `409 nothing-to-undo` / `nothing-to-redo`, `409 revision-conflict`, `409 history-damaged` when the cut the step leads to is not kept any more as it was, `409 outside-change` for a cut held, `422 invalid-cut` when the cut it leads to no longer holds. Answers `CutAnswer` |
| `GET …/cut/check` | What a render would refuse or warn about, files and effects included; `?quality=final\|preview`, left out it is final, anything else is `400 bad-input` |
| `POST …/cut/assemble` | Make the cut from what is under the unit, or bring it in step: `{ media?, in?, seconds?, replace?, transition?, expectedRevision? }`, `CutAssemble` in `film-cut.schema.json` (#250). A body it does not take (a field it does not name, a value of the wrong kind) is `400 bad-input` with its `problems`, and nothing is written. With `expectedRevision`, refused with `409 revision-conflict` when the cut moved on from it; `0` stands for no cut, or one with no revision (its status says `revision: null`), and guards a shot assembled with `replace` from a cut made or mended meanwhile |
| `POST …/cut/frame` | One composed frame as an image: `{ frame, width? }`, answered `{ path, frame, url }`. A preview, written over in the unit's `.cache/previews/`: a cache, in no history and no listing (ADR-0088); `url` is under `/library/` as any file's, signed the same |
| `POST …/cut/render` | Start a render: `{ quality, from?, to?, cascade?, force? }`, `quality` `final` or `preview`, left out or `null` it is final; any other quality is `400 bad-input` and starts nothing. Answers `202` at once; one render runs per film |
| `DELETE /api/films/:film/render` | Stop the film's render in progress |

**A series' episode has a cut too** ([ADR-0116](../../../docs/adr/0116-an-episode-has-a-cut.md)), by the same routes under the episode:
`/api/channels/:channel/series/:series/episodes/:episode/cut`, and `…/cut/check`, `/accept`, `/undo`, `/redo`, `/assemble`, `/frame` and
`/render`, with a film's bodies, answers, refusals and events (`EPISODE_CUT_ROUTES`), and `level: "episode"`. What is its own:

- `GET …/cut/render` is the render in progress, `{ rendering }` (`CutRendering`), null when none is; `DELETE …/cut/render` stops it. One render
  runs per episode.
- `POST …/cut/assemble` lays the cut from the episode's sections, each by its rendered file, end to end, and from the sounds of its compiled
  timeline, one sound track for each of the timeline's (ADR-0131). It takes `{ replace?, expectedRevision? }`: a film's other fields are
  `400 bad-input`, named. It is laid whole or not at all, and renders nothing: `409 no-sections` when the episode has no timeline or it cannot be
  compiled; `409 sections-not-current` and `409 sounds-not-current`, with each section or file, its state and why in `details.problems`;
  `409 cut-exists` without `replace`, `409 locked` where a person locked a track that is laid or a clip of one, or
  another picture track that has sections on it, `409 format-differs` when the cut
  has other frames a second, `409 too-many-sources`. Other tracks, the markers and the master stay, and `notes` says so; the master's
  loudness is set to the timeline's when the master has none and the cut would otherwise be rendered at another, as when no timeline is stored.
  The assembly reads no file over 2 GiB to tell what it is, but a section the engine rendered as long. Its answer has
  `notLaid`, `[{ code, message, items? }]`: what the timeline says and the cut does not, or not the same.
- `GET …/cut/check` has a warning `source-changed` for each file that is not the one the cut was laid from: a take recorded again, a section
  rendered again. The hashes are in the cut's `metadata.assembled`: a client that writes a whole `cut` sends its `metadata` back.
- Its format is that of its compiled timeline when it is first written; `409 no-format` for a spec-driven episode whose timeline is not built.
- A clip's `project` is a file of the channel, by its path there: the channel's shared folders, its own series' (`series/<series>/…`), and the
  files of a channel source or another episode that the episode pins. Any other is a problem of the cut, `outside`.
- Its renders are in `output/cut/` (`status.final.path` is `cut/<id>.mp4`): `output/current.json`, the episode's deliverable, does not move.
- A film's unit asked for here is `404 not-an-episode`; an episode asked for as a film's unit `404 not-a-film`.

An entry of `GET /api/films/:film/journal` carries `undo` (and a unit's own
journal, for each of its `events`, the same in its `undo`; ADR-0084), what a client
asks to put back what its event changed, where the engine keeps what was
there (#189); no route of its own does it. A `file-changed` line that
`written`, `uploaded`, `restored` or `deleted` a file whose earlier content was
kept (`previous`) gives `{ kind: "restore", method: "POST", path:
"…/revisions/restore", body: { path, id, expectedRevision } }`, guarded by
what the event left: the revision it wrote, or `null` for a file it deleted;
the restore is refused with `409` when the file is no longer as the event
left it, a file made again at the path since a delete included, and nothing
is overwritten (a line with neither has no undo). When that earlier content is
no longer kept, `undo` is null and `noLongerKept` beside it says so,
`{ id, droppedAt }` (null for every other entry; in a unit's journal a list, one for
each of its `events`; ADR-0094). A `written`, `uploaded` or
`restored` line that put a file where nothing was (`fromNothing`; ADR-0088)
gives `{ kind: "delete", method: "DELETE", path:
"…/files?path=…&expectedRevision=…", body: null }`, the whole request in its
path: the delete made again, which keeps the file again. A
`take-selected` line with the take the stage stood on before (`previous`)
gives `{ kind: "select", method: "POST", path: "…/stages/:stage/select",
body: { attempt, expected } }`, refused when the take changed since. A
`cut-changed` line that is the cut's **last step** gives `{ kind: "cut-undo",
method: "POST", path: "/api/films/…/units/…/…/cut/undo", body: {
expectedRevision } }` (an episode's at its own address, `…/episodes/…/cut/undo`): the cut's own undo (ADR-0112), the same request the
cut's routes take, at the revision the cut had when the page was read. A cut
is taken back a step at a time, so every other `cut-changed` line has `undo:
null` and `cutStep` beside it says why (null for every other entry; in a
unit's journal a list, one for each of its `events`): `{ reason, last }`,
`reason` one of `earlier` (a later step goes first; `last` is the revision
that step made), `taken-back` (the cut's redo does it again), `not-a-step`
(the line is itself an undo or a redo), `not-kept` (the cut before it is not
kept, or it was the first cut), `changed-outside` and `held` (the cut was
changed outside the tools since), `persons` (it is the last step, and not the
agent's to take back, whose token asked). A `taken-back` says who by
(`takenBackBy`). The journal has no redo of its own: `POST
…/cut/redo` is the cut's. Every
other entry has `undo: null`; the other kinds are the engine's own records: a spend's
line too, which says in its `note` that undoing what it paid for does not
give the money back.

What a tool's run made is one step as well (ADR-0088): the lines of its files,
its spends and its `tool-run` line have the run's id as `event.correlationId`,
in every unit it wrote in. The `tool-run` line says how many files the run
changed (`data.files`) and, when it did not complete, names those it had changed
all the same, which stay (`data.partial`, the first 20): a step made in part.
What it made and could not put in its unit is named in `data.recovered`, where
the engine keeps it (`…/.cache/recovered/<run>/`): by paths of the library that
no route lists or serves, or by a whole path in the system's temporary folder
when no place of the library could hold it. What could be kept nowhere, or was
never fetched, is in `data.lost`, each `{ file, requestId?, address? }`: the
provider's id of the request and the file's address there, to fetch it again
with. The address is without its query, which may be what opens the file, and
absent when it was signed. One that has neither is lost for good.

`?correlationId=<id>` keeps one step's events, on a unit's journal and on a
film's, with `limit`, `before` and `earlier` as without it (and with `type`, on a
unit's): a step of thousands of files is shown, or undone, without paging the
journal around it. A unit's journal asked so has `elsewhere`: the other journals
of its film, or of its channel's episodes, that hold events of the step, each `{ unit,
level, events }` (`events` null when that journal cannot be read). A shot's run
has its spends on its film's ledger, for one. Ask them with the same
`correlationId`; a film's own journal route has them all in one list.

The `file-changed` lines one request made share its correlation id
(`event.correlationId`: the `X-Correlation-Id` sent, or the one made for it;
one sent is a UUID in lower case or a ULID, after
a word in lower case and `_` or not, and any other is refused `400
BAD_REQUEST` on every route), and are one step. A client
undoes a step by asking the `undo` of each of its entries, newest first, all
under one new `X-Correlation-Id`: the entries that makes are one step in
turn, undone the same way, which does the first again (ADR-0084). Each
request is guarded by itself: one refused `409` leaves the others as they are.
`POST {unit}/generations/undo` undoes a step whole or not at all
([below](#choosing-a-result-and-undoing-a-step-operator-only)).

#### The history of a series and of a channel

A series and a channel keep the history of their **own** files, those of none
of their episodes ([ADR-0118](../../../docs/adr/0118-a-series-and-a-channel-have-a-history-of-their-own-files.md)),
in a journal and a store like a unit's. In a line, an entry and an event the
channel itself is `<channel>/_/_` and the series itself `<channel>/<series>/_`.
Neither is a unit: the unit's address with those names is refused `400` as
before, and their journal takes `file-changed`, `step-undone`, `step-dropped`,
`step-finished` and `space-freed` lines, never a spend's, a run's or a stage's.

| Route | |
|---|---|
| `GET /api/channels/:channel/series/:series/journal` | `SeriesJournal`: the series' own lines and its episodes'. `own=true`: its own |
| `GET /api/channels/:channel/journal` | `ChannelJournal`: `{ channel, entries, earlier, unread, malformed, unfinished }`: the channel's own lines, its series' and their episodes'. `own=true`: its own. The query is the series' |
| `POST {level}/generations/undo` · `finish` · `drop` | A step of the level's own files, as a [unit's](#choosing-a-result-and-undoing-a-step-operator-only) |
| `GET {level}/space` · `POST {level}/space/free` | The level's own files and all below it, as a [film's](#the-space-a-unit-takes-authenticated) |

`{level}` is `/api/channels/:channel/series/:series` or `/api/channels/:channel`.
An entry's `undo` is a request at the address of the entry's own `unit`: one of
the series' changes the series' own files alone. A step asked at a series or a
channel is one of its own journal, so an episode's is `404 STEP_NOT_FOUND` there.
A film named so is `404`: it has its own routes.

`sections: true` at a level frees the files of the sections of every episode below
it, but for those being made and those its episode's cut cites, which stay as they do
at the [episode](#the-sections-of-an-episode).

A file belongs to the deepest level that holds it, whichever route or tool names
it: a series' file written through the channel's routes is in the series'
journal, by its path there; a file of a channel's source is the channel's; an episode's
through its series' or its channel's is in no journal, as before. An episode's
folder is an entry of its series, and a series' of its channel: renaming,
setting aside or deleting one is a line of the level above, and its own history
goes with the folder. A file moved from one level to another is one line, of
the level that holds both places.

A level with no journal has an empty history, and the first change of a file of
its own makes it. Where something else is in its place (a link, a pipe, a
folder), it is neither opened nor written: a change is made all the same, and
the level is in `unread`. An episode's `elsewhere` does not name these journals.

Making a film, a scene or a shot answers `201` with `FilmCreated`,
`SceneCreated` or `ShotCreated` of `film-units.schema.json` (#196): `{ level,
ref, path, createdFiles, existingFiles }`, and for a film `style`, the style
applied or `null`. `styleNotApplied`, `{ code, message }`, is there when the unit is made and
something of its style is not: for a film, the style asked for was not applied, or was, and its pin does not say so yet; for a scene or a shot, its pin does
not say yet which style it reads. `message` is a sentence for a person, with what to do. `ref` names the unit as every route does; `path` is its
folder, and the two lists are files, all as paths inside the library (`path` was a full path on the
gateway's machine until #307), `existingFiles` always empty. A unit is made whole or not at all, and once: where something has
its name it is `409 name-taken`, whatever the unit there lacks, with `details.takenBy` (`film`, `channel`,
`scene`, `shot`, or `folder` for what is none) and `details.unit`; until ADR-0125 it was a `201` that filled in what
was missing. `500 write-failed` keeps nothing, or says in `details.left` what stayed; `500 made-unfinished` names a unit that is there, and `500 making-not-known` one that may be (above). A client holds these
answers with `validateFilmUnits` from `@studio/contracts/src/film-units.mjs`.
What a film route refuses is the gateway's one error (below), `FilmRefusal`
of the same schema: `error` the code (`bad-input`, `bad-unit` for a shot
named without its scene, `no-unit`, `not-a-film`, `bad-manifest`, …),
`details.problems` what is wrong with the document it is about. The problems
were beside the code until #186. A request refused before the route runs (a
body that does not parse, `400 BAD_REQUEST`; one larger than the route
takes, `413 PAYLOAD_TOO_LARGE` with `details.limit`; no credential, `401
UNAUTHORIZED`) is in the same shape.

A cut's revision is a whole number from 1. A `cut.json` written from
outside with none a cut can have (none at all, 0, a negative, a fraction, a
word, or one at `Number.MAX_SAFE_INTEGER` or past it, where one more is the
same number) is named 0 by every writer: its status says `revision: null`
(it used to echo the value, and the film's tree broke its schema, #249), no
`cut.changed` is said of it, and a write or an edit guards it with
`expectedRevision: 0`, which `PUT …/cut` with `ops` now accepts on a cut with
no revision (it was refused 409, "at revision undefined").

A render reports over the event stream as `render.started`,
`render.progress`, `render.completed` and `render.failed`; an edit as
`cut.changed` (`unit`, `revision`, `previousRevision`, `by`, `change`): `by`
is whose credential wrote the cut through the gateway, `human` for the
operator's key and `agent` for the gateway's token, with `change` `edit` or
`assemble`; `file` when another process wrote it (the agent's tools, the
CLI), with no `change` (#229). It was `person` for every edit through the
gateway and `assemble` for every assembly, whoever asked: a client that
read `by` reads `change` for how, and `by` for who. `previousRevision` is
the revision the cut was at before the write; it used to be the request's
`expectedRevision`, which differs when the cut had none (a cut with no
revision is 0). `render.completed` and a unit's render pointers in the tree
(`status.final`, `status.preview`) carry `frames`, `durationSeconds` and,
for a render made since #245, `fps`, `width` and `height`; a pointer written
before has none of the three. A refusal carries its problems in `details.problems`, each problem
with the path of what it is about in the cut; `409 render-in-progress` also
names the unit being rendered in `details.rendering`, and says
`retryable: true`. Every cut route (`GET` and `PUT …/cut`, `…/cut/check`,
`…/cut/accept`, `…/cut/assemble`, `…/cut/frame`, `…/cut/render`) asked of a
scene or a shot that is not there answers `404 no-unit` before anything else,
and writes nothing (#254): the read answered `exists: false`, the check 200,
the render `409 no-cut`, the acceptance 403. A render another process has
taken the film's lease for and not yet written is said with null: `rendering:
null` in that refusal, and `unit`, `quality` and `startedAt` null in the
tree's `rendering` (#201; they were `?`, `final` and the empty string): all
three null, never some. A lease written with less than a unit's key, a
quality and a start is read the same way.

An edit of the cut (`PUT …/cut`, `POST …/cut/assemble`) and a change of the
manifest or the control (`PUT …/manifest`, `PUT …/control`) that changed a
value append a line to the unit's journal once made (#229, ADR-0070):
`cut-changed` (`change`, `edit` or `assemble`, and `undo` or `redo` for a
step of the cut's history, with `step`, the revision it had given the cut
and who had made it; `revision` and
`previousRevision`; how many `clips` and `tracks`) or `manifest-changed`
(`document`, `manifest` or `control`; the `keys` that changed), each with
`origin`, `human` for the operator's key and `agent` for the gateway's token.
A line that cannot be
appended is said in the gateway's log; the change stands and its answer is
the same.

**A cut's history.** Every write of a cut keeps the cut it replaced, whoever
wrote it: an edit, a whole cut, an assembly, the agent's own tool, a write
through a file route, a change made outside the tools once it is accepted.
The last 200 steps are kept, in the unit's `.cut/history/`. `history` in the
cut's answer says what can be taken back and what can be done again, the
nearest first, at most 20 of each:

```json
{ "undo": [{ "revision": 3, "by": "agent", "at": "2026-12-25T02:10:00.000Z",
             "change": { "clips": { "added": 1, "removed": 0, "moved": 1, "changed": 0 },
                         "tracks": { "added": 0, "removed": 0, "moved": 0, "changed": 0 },
                         "markers": { "added": 0, "removed": 0, "changed": 0 }, "other": false } }],
  "redo": [] }
```

`by` is `person`, `agent`, `assemble`, or `outside` for a change found on
disk, or the cut's file written whole with the gateway's token; `change`
counts what the step did, by comparing the two cuts, for a client to say in
its own words; `takenBackBy`, on a step of `redo`, is who took it back
(`person` or `agent`). The lists are by the credential that asks: with the
operator's key every step, with the gateway's token the agent's own, up to the
first that is not. `POST …/cut/undo` takes `undo[0]` back and
`POST …/cut/redo` does `redo[0]` again; each writes a new revision, a line
of the journal and `cut.changed` (`change: "undo"` or `"redo"`). Any other
write empties `redo`. The first cut of a unit is no step. A cut changed
outside the tools and not held is taken as a step first, so it is the one
taken back; a cut held is refused until a person keeps it. The agent has its
own steps through `pva_edit_cut` (`step`). A step by an `assemble` says who
asked for it (`askedBy`).

The two lists hold what can be done: when a cut that was kept is not there as
it was, or does not hold as a cut, its step and those past it are left out, and
`damaged` says so in a sentence. An answer to a write has `historyNotKept`, why,
when the cut was written and its step back could not be kept. No route of files
writes in `.cut/history/` (`403 ENGINE_RECORD`, `record: "cut-history"`).

A cut that was recorded and whose file is not there is no unit's first (ADR-0116):
`exists` is false, and `outside` says it is gone, with `hash` null and the
`recorded` revision. `takenAway` in it is a person's word: they deleted the file
or moved it, or kept it gone with `POST …/cut/accept`; nothing holds any more for
what they had locked. With no such word and something locked in it, it is `held`:
a new cut is refused to the agent, 409 `outside-change`. The next cut is written
with `expectedRevision` 0, or the recorded one, goes on from the recorded
revision, and the one before it is its step back. The agent's credential is
refused, 403 `operator`, a delete or a move of a cut that has a record or a
history, by every route of files; and a write of `artifacts/cut-record.json` in
any folder of a project, one set aside too.

It is the journal's history, not one
beside it: every step is a `cut-changed` line, whoever made it, and the
journal's `undo` on the line of the last step is this request.

What is not journaled yet (#229): through the gateway, a style's change
(`POST /api/style/:project/:series`, `PUT …/params/:param`, `PUT …/brief`,
`POST …/renew`, and a style applied when a film is made), footage taken in
or annotated (`POST /api/films/:film/footage`, `PATCH
/api/films/:film/footage/:clip`, and an episode's), a music render (`POST …/music/render`) and
an asset chosen (`POST …/assets/select`) write no line; outside it, a
file or a manifest changed by the agent's own tools or the CLI, which write
the library directly, writes none either. A cut changed by the agent's own
tools (`pva_edit_cut`, `pva_assemble_cut`) has its `cut-changed` line, written
by the same function with `origin: agent` (ADR-0112); the stream says it as
`cut.changed` with `by: "file"`. `origin` is the credential, not a person: a person in the
web studio who has not given it the operator's key sends the gateway's
token, and is recorded as `agent`, and two people sharing one operator's key
are one `human`.

The cut's routes answer as `film-cut.schema.json` says (#190), each named in
`FILM_CUT_ROUTES` of `@studio/contracts/src/film-cut.mjs`: `GET` and `PUT
…/cut` `CutAnswer`, `{ unit, level, cut, exists, hash, status }` (`cut` as
its file holds it, null when there is none or it is not a cut; `hash` the
SHA-256 of the stored file, null with no file; `status` where its renders
stand, `CutStatus` of `library-answers.schema.json`); `POST …/cut/assemble`
`CutAssembled`, the same with `notes`, and of an episode `notLaid`; each with `history`, below; `GET …/cut/check` `CutCheck`, `{
problems }`; `POST …/cut/render` `CutRenderStarted`, `{ rendering, quality,
startedAt }`; `DELETE /api/films/:film/render` `RenderStopping`, `{ stopping
}`.

### A manifest's state (#194)

A manifest's answer says which state its file is in: `hash`, the SHA-256 of
the file's bytes in hexadecimal, as the cut's answer has its own (`null` when
there is no file). A digest, not a revision: the agent and a person edit a
manifest on disk, the file has nowhere to keep a count that a hand edit would
not leave behind, and a digest needs nothing stored. A change sends it back
as `expectedHash`; when the file is no longer in that state the change is
refused `409 revision-conflict` with `details: { expectedHash, hash }` (the
state named, the state now), and nothing is written: read the manifest
again and repeat the change. The state is compared on the bytes the change
is applied to, in the same read, change and atomic rename as the write. Inside
the gateway that is one step: two changes sent at once with the same hash
are one `200` and one `409`. The agent's tools and a person's editor write
the same files from other processes, through no lock of the gateway's, so
the hash narrows the window in which a change can land on one it did not
see; it does not close it.

The order of what is under a unit (`order`) is kept in that unit's own
manifest (a scene's `shots`, a film's `sequences`), so `expectedHash` covers
it with the fields; the manifests of the scenes or shots it orders are not
read. Fields and order are one write: an order refused leaves the fields
unwritten too (they were written before the order was checked).

A read that found no file answers `hash: null`, and a change sends that
back as it is: `expectedHash: null` holds while there is still no file, and
the change is then answered as one of a unit with no manifest was before
(nothing to set or order, `200` with the problem `missing`; a field or an
order, `404 no-unit`); once a file has appeared it is `409
revision-conflict` with `expectedHash: null`. A state named for a file that
has gone since is `409` with `hash: null`. A change with nothing to set and
no order (`{ expectedHash }`, `{}`, `{ set: {} }`) compares the state and
writes nothing, so a file written by hand keeps its bytes and its hash; a
`set` whose values equal the file's still writes it back, laid out by the
YAML writer, as it did before #194.

`expectedHash` is optional: without it a change is applied to the manifest
as it is, as before, so two writers that change different fields both keep
theirs. The body is held to `UnitManifestChange`: one it does not take (a
field it does not name, `expectedRevision` among them, or a state that is
neither 64 hexadecimal digits nor null) is `400 bad-input` with its `problems`, rather
than a state dropped without a word.

### A level's files (authenticated)

At each level (`/api/channels/:channel`, `…/series/:series`,
`…/episodes/:episode`), `{level}/files` lists, creates, writes and deletes
files, and `{level}/revisions` keeps each file's earlier contents, in the
store of the level that holds the file, whichever level's route names it
(#251, [ADR-0077](../../../docs/adr/0077-one-file-one-key.md)): an episode's
file written through the channel's routes is kept in the episode's
`.revisions`, as through the episode's. What a channel's or a series' store
kept of a file below it before is read with the rest, newest first, and
restored from, and never written again.

When the level is a unit's folder (an episode; a film or a scene through the
channel's and the series' routes; a shot), each change made through these
routes and `…/file/*` appends a `file-changed` line to that unit's journal
(#229, ADR-0070); one of a channel's or a series' own files to the
[level's](#the-history-of-a-series-and-of-a-channel): `change` (`created`, `written`, `uploaded`, `moved`,
`deleted`, `restored`), `path` from the unit's folder, `kind`, `to` for a
move, `revision` when a file was written, `previous` (the id of the earlier
content kept, which `{level}/revisions/restore` takes; null when none was),
`fromNothing` (true when nothing was at the path of a file written, uploaded
or restored), `restored`, and `origin`; and the line's `correlationId`, which
the files of one request share. What the agent writes by itself in a turn, with
its own tools or a shell, has the same lines, written when the turn ends
(ADR-0090): `origin` `agent`, `change` `created`, `written`, `deleted` or
`moved`, and the turn's id (`turn_…`) as `correlationId`, one step. One whose
earlier content was not kept (a picture, a sound, a clip) says `notKept: true`,
with `previous: null`, and has no undo; one whose bytes were not read says
`revisionUnknown: true` and no `revision`. `origin` is `unknown` for one last
changed while a pipeline snapshot was being written in the unit: it may be
either's. What of a turn could not be recorded
is said by a `turn-unrecorded` line: `scope` `turn` or `part`, the `reason` in
sentences, and, when the files are known, their `count` and the first 20
`paths`, with `list`, the file of the unit that has them all
(`journal/turns/<turn>.json`). One of `scope` `touched` counts the media with only a newer time, not
read, which may or may not have changed. An
entry whose path goes through a link now, or is one, has no undo. A channel's and a series' own files have no
journal, and a change of a unit's own `journal/` folder writes no line (it
would go into the journal it replaced). The line never fails the change:
one that cannot be appended is said in the gateway's log.

Each answer below, and an episode's assets', is a definition of
`level-files.schema.json`, named for its route in `LEVEL_FILES_ROUTES` of
`@studio/contracts/src/level-files.mjs` (#191): the listing `LevelListing`,
a file made `FileCreated`, an upload `FilesUploaded`, a move `FileMoved`, a
write `FileWritten`, a delete `FileDeleted`, the earlier states
`RevisionList` and a restore `RevisionRestored`; through `…/file/*` a text
`FileText`, the episode's read of a folder `FolderListing`, the episode's
write `EpisodeFileWritten` and the channel's and the series'
`LevelFileWritten`; `GET …/episodes/:episode/assets` `AssetList` (the
manifest copied whole, open; its items untyped, since asset.schema.json's
flat attempts and the groups the select route reads do not agree yet) and `POST …/assets/select` `AssetSelected`. The
answers are the same at the three levels, but for `…/file/*`: only the
episode's lists a folder, and its write answers more than the others'.

A write at a level (`POST`, `PUT` and `DELETE {level}/files`, `/upload`,
`/move`, `/revisions/restore`, every `PUT …/file/*`) of a channel, a series
or an episode that is not in the library is refused `404` with the first
missing level's code (`CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`,
`SCENE_NOT_FOUND`, `EPISODE_NOT_FOUND`, `SHOT_NOT_FOUND`), before any lock
is taken or anything written; it used to make the level's folders, and the
unit then showed in the library (#200). Opening a review thread (`POST
…/reviews`) is refused the same way.

| Route | |
|---|---|
| `GET {level}/file/*` | A file: a text as `{ path, revision, size, mtime, content }`, anything else as its bytes, streamed, with `Range`; a folder as its entries. A text is sent whole up to the limit of a text (below). A larger one is answered `413 PAYLOAD_TOO_LARGE` with `details: { size, limit }` and `Accept-Ranges: bytes`, and asked with a `Range` its bytes come as a medium's do: `206` with `Content-Range`, `416` past its end, its own `Content-Type`, and no revision: a client that needs one hashes the whole file's bytes, as the gateway does (below). Below the limit a `Range` is not read: the text comes whole, in JSON |
| `GET {level}/revisions?path=&id=` | One earlier content's bytes, streamed with its `Content-Length` and its file's type, or the `Range` asked (`206`; `416 RANGE_NOT_SATISFIABLE` past its end); `404 NOT_FOUND` for an id there is not, `410 REVISION_NOT_KEPT` for one no longer kept (ADR-0094). Without `id`, the list: each with `contentAvailable`, false for one no longer kept, and then `droppedAt` when a person freed its space |
| `PUT {level}/files` | Write a file's text: `{ path, content, expectedRevision? }`, answered `{ path, revision, previousRevision }`. A record only the engine writes (below): `403 ENGINE_RECORD`. With `expectedRevision`, refused with `409 CONFLICT` when the file moved on from it, or is gone since it was read; without it, the file is written or created. `content` not a string, or a path that names a folder or goes through a file: `400 BAD_REQUEST` |
| `PUT {level}/file/*` | Write a file's text as `PUT {level}/files` does, refused `403 ENGINE_RECORD` as it is: `{ content }` (the channel's and the series' also take the text as a plain body). `content` not a string, or a path that names a folder or goes through a file: `400 BAD_REQUEST` (it was a 500). The revision read goes in `If-Match`: bare, quoted (`"…"`, an ETag's form) or weak and quoted (`W/"…"`), all one revision; a list (`"…", "…"`) of which any will do, refused with `details.expectedRevision` the list; one that names nothing (`""`, `W/""`, an empty item) is `400 BAD_REQUEST` and writes nothing (it wrote unguarded); `*` writes over whatever is there and is refused `409 CONFLICT` (`currentRevision: null`) when no file is; none writes or creates. Before, a quoted revision was refused 409 whatever the file held, and `*` created a missing file. In `PUT {level}/files`, an `expectedRevision` of `"*"` means the same. The episode's answers `{ path, revision, size, mtime, previousRevision }`, the channel's and the series' `{ ok, revision, path }` |
| `POST {level}/files` | Create a file `{ path, kind?: "file", content? }`, answered `201 { path, kind, revision }`, or a folder `{ path, kind: "directory" }`; `409 CONFLICT` when something is at the path; `403 ENGINE_RECORD` for a record only the engine writes, or a folder in one |
| `POST {level}/upload` | Files of any type, multipart, with an optional `dir` field first, answered `201 { level, uploaded }`. Every file is decided before any is written: one refused leaves none of the others written. A file whose path names a folder, or goes through a file: `400 BAD_REQUEST`, nothing written (it was a 500, after the files before it were written). One whose path leads out of the level through a link: `403 FORBIDDEN`, nothing written; it used to be written outside the level, which was a defect. What a file replaces is kept, as a write's is (ADR-0084). A record only the engine writes: `403 ENGINE_RECORD` |
| `POST {level}/move` | `{ from, to }`, answered `{ from, to }`, and [`linkedSettings`](#the-mode-of-what-is-moved) where there are some to say; `404` with no `from`, `409 CONFLICT` with something at `to`; `400 BAD_REQUEST` a folder to a place inside it, with `details: { path, other }` and nothing made, or to a path through a link that leads to nothing, with `details: { path }` (#501); `403 ENGINE_RECORD` moving a record only the engine writes, a folder that holds one without its owner, or a file onto one's place; `409 SET_JOB_UNDER_WAY` a folder with a 3D set that has a job (below). A link moved is the link |
| `DELETE {level}/files?path=&recursive=&expectedRevision=` | Answered `{ path, deleted: true }`; with `expectedRevision`, refused with `409 CONFLICT` as a write is when the file moved on from it, is gone, or is a folder or a link now (one that is no revision: `400 BAD_REQUEST`); a folder not empty needs `recursive=true` (else `409`); `403 ENGINE_RECORD` for a record only the engine writes, or a folder that holds one without its owner (a unit deleted whole takes its journal with it); `409 SET_JOB_UNDER_WAY` for a folder with a 3D set that has a job (below). A link deleted is the link, never what it leads to |
| `POST {level}/revisions/restore` | Put an earlier content back: `{ path, id, expectedRevision? }`, refused `403 ENGINE_RECORD` over a record only the engine writes, and with `409 CONFLICT` as the write is; `expectedRevision: null` asks that no file be at the path (the undo of a delete), refused with `409` and the file's revision when one is; `410 REVISION_NOT_KEPT` for one no longer kept |

A path that no file can have is refused on each of these but the listings, with why, and nothing is read or changed: `400 BAD_REQUEST` where
something would be made or written at it, and `404 NOT_FOUND` where it is looked for, to be read, moved, deleted or restored. It is one with a
NUL in it (in an address, always `400`), one longer than the disk takes, and one through a symbolic link that leads to itself (they were a 500). What may not be changed at such a path is said first, as at any other.

A `settings.yaml` that is no regular file, or is over 1 MiB, says nothing that can be told: the gateway's token is refused `403 operator` whatever it asks of
it, of its folder or of the level around it. A person moves it or takes it away.

**What a change replaces is kept, whatever its size and type**
([ADR-0084](../../../docs/adr/0084-what-replaces-a-file-keeps-what-it-replaced.md)):
by a write, an upload, a restore and a delete of a file, each made by the one
function of `@studio/contracts/src/file-history.mjs`. It is copied on disk, a
reflink where the file system has one, never read into memory; when it
cannot be kept (a full disk) the file is not changed. Nothing removes what is
kept by itself: a library that replaces large files grows by each, until a person
frees the space ([below](#the-space-a-unit-takes-authenticated)). Not kept: a folder
deleted with what is in it.

Both write routes write a file's text one way (#211;
[ADR-0065](../../../docs/adr/0065-a-text-file-is-written-and-read-through-the-gateway-in-one-way.md)): what the file held is
kept first as a revision (`reason: "edit"`, listed by `{level}/revisions` and
put back by its restore); the text is written to a temporary file beside it,
then renamed over it, keeping the replaced file's mode (a new file takes the
default). A path that is a symbolic link, or goes through one, is written
where it leads, inside the level: the link stays a link, and the earlier
contents are kept under the real file's path. One that leads out of the level
is refused `403 FORBIDDEN` and nothing is written. A rename makes a new file:
another hard link to the old one keeps the old text, as it did with the
episode's `file/*` before #211; the answer carries the new revision in
`X-Content-Revision`; and a file of an episode or of a film's unit is said
once on the event stream, `workspace` `artifact-written`, whichever route
wrote it (a channel's or a series' file only by the watcher's
`file-changed`). A temporary file left by a crash is not said, and is removed
by the next change of the same file (ADR-0084). No listing shows one, and what
a delete killed midway left is put back by the next listing of its place.

A create, a restore and a delete resolve the path as a write does, and are
refused `403 FORBIDDEN` where it leads out of the level. A create of a file
is written as a write is, and refused `409 CONFLICT` when something is at
its path; a create of a folder makes it where the path leads. A restore
keeps what it replaces (`reason: "restore"`), is written through a temporary
file as a write is, and is not said as `artifact-written`. A delete
keeps a file's content (`reason: "delete"`); a delete of a path that is a
link removes the link, never what it names. Writes, creates, restores and
deletes of one real file run one at a time, however its path is spelled
(the file, or a link to it): of two changes at the same revision, one is
made and the other is answered 409.

Every change of a file takes the lock of its one key (#251,
[ADR-0077](../../../docs/adr/0077-one-file-one-key.md)): the real path of its
nearest folder that exists plus the rest, case folded where the level's file
system folds it, so two spellings and a link are one file. A write, a
restore, a create, an upload (all its files at once), a move (both its paths
at once) and a delete take it; a folder's lock holds every file under it.
The lock holds across the processes of the machine (ADR-0084): it is also a
file in the library's `.locks/`, by the means of the spend ledger's. A change
waits for one another change holds, of the gateway or of another process, and is
answered `409 FILE_BUSY`, `retryable`, with nothing changed, when it does not
come free in 35 seconds (no tool holds one while it generates or renders);
a lock left by a process that died lapses in 30. A change whose own lock was
lost while it was made (the process was stopped, or the clock jumped) is
answered the same, and what it had taken away is back. A new file, and one
moved, never replaces what came to its path meanwhile. Of an upload's files, those written before it are named in
`details.written`, and stay, whatever stopped it (a full disk answers `500
INTERNAL` with them). Two names of an upload that are one file, or a folder
and a file in it, are `400 BAD_REQUEST` with `details: { path, other }`, and
nothing is written. A kept version whose bytes are no longer those its id says
is not restored: `409 REVISION_DAMAGED` with `details: { path, id }`. One no
longer kept: `410 REVISION_NOT_KEPT` with `details: { path, id, droppedAt }`, the
date null when nothing says when it went.

A change is judged by the whole library as it is just before it is made (ADR-0073), and `409
FILE_BUSY` says more, in `message`, each `retryable` with nothing changed: another
change of the library is not done, 10 seconds after this one asked for its turn; the library was
changed by others each time this change was judged, three times, or something was moved while the
request was served; and, to the agent's credential, a project of the library is on
a disk that does not answer. Then the agent changes nothing in the library until the disk answers,
or the project's link is taken out of it; a person's changes elsewhere are made.

<a id="who-decides-in-a-film"></a>
**Who decides, in a film and in a series' episode, is a person's to lower** ([ADR-0136](../../../docs/adr/0136-who-may-change-who-decides.md)).
The agent's credential is refused `403 operator` a change that would have a person asked less on work under
way, or that is not shown not to: of `PUT …/control`, of the keys `pipeline`, `scenes` and `shots` of a film's
`pipeline.yaml` files, of `pipeline` in an episode's, its series' and its channel's, and of the manifests in
the `pipelines/` folders they read, by any route that writes, uploads,
moves, restores or deletes a file. The rest of those files stays its own. `POST {unit}/execute` with a
`pipeline` that is not the unit's own is refused to it the same way. With the operator's key none of it is
refused. Before asking, `GET …/control` says it: where a value's `underWay` is true, the agent changes it only
to what asks as much; where its `unjudged` is `{ unit, why }` and not null, that unit is under way and what it
asks a person cannot be told as things are, so the agent is refused every change of the value until a person
puts that right. `why` is the refusal's own sentence.

`PUT …/control` answers, to anyone: `409 revision-conflict` when `expected`, the `revision` last read, is not
what is there, with `details.control` as it is now; `422 no-pipeline` for an id that names no pipeline of that
level that what the value is of can run; `409 inline` for a value the file defines in its own text, and `409
unreadable` for a file that cannot be read. Nothing is then written. A value that is read and is no pipeline's
id is replaced, or taken away with null. A manifest that cannot be read stops no person: `warnings` names it,
here and in `GET …/control`. `409 value-in-use` is for a value that another of the file is said by (`&name` and
`*name`): it would go, or change, with it.

A change leaves every other byte of the file as it was. Two kinds of file are written anew instead, with the same
values and other spacing: one whose whole text is in the `{ … }` form, and one where the key that is set stands
with nothing after it, or only a comment.

Two changes sent together, to one gateway or to two processes of the engine on one library, are judged as one
after the other: the second is judged with the first made, or answered `409 FILE_BUSY` with nothing written.

<a id="who-reviews-a-layout-sheet"></a>
**Who reviews a layout sheet is held the same way** ([ADR-0140](../../../docs/adr/0140-who-may-change-who-reviews-a-layout-sheet.md)).
It is `sheet.approval` in the `settings.yaml` of an episode's series, else of its channel: `review`, a person, or
`auto`, the agent's own reading. With an episode under way that it would reach, the agent's credential is refused `403 operator`
what takes a person's review away, by any route that writes, uploads, moves, restores or deletes a file, and by `PUT …/sheet-approval`.
What has a person review is its own to set at any time. Whether it may set `auto` is told by the episodes' journals:
where none is under way each is read, and the gateway answers nothing else meanwhile, half a second in a channel of 1000 episodes.

<a id="a-unit-under-way-stays"></a>
**A unit under way that asks a person is a person's to move** ([ADR-0141](../../../docs/adr/0141-a-unit-under-way-that-asks-a-person-is-a-persons-to-move.md)).
`POST {level}/move` and `DELETE {level}/files` of an episode, a shot or a scene where work is under way and a person is asked at some
stage, or reads its layout sheet, are refused to the agent's credential, `403 operator`, with the unit's name in the message; so are those of a folder
that holds one, of one that is set aside, and of its own record (`episode.yaml`, `episode.json`, `scene.yaml`, `shot.yaml`). A journal that cannot be read counts as work under way, and a pipeline
that cannot be told as one that asks. What is in such a unit is the agent's to move and delete as before, and with the operator's key none of it is refused.

<a id="the-mode-of-what-is-moved"></a>
**What the agent moves stays under as strict a mode** ([ADR-0140](../../../docs/adr/0140-who-may-change-who-reviews-a-layout-sheet.md)):
`POST {level}/move` of a series, an episode or any folder to where `agent.mode` would be `free`, and was not, is
refused to its credential, `403 operator`; so is any move of a series whose own mode is another than its channel's.
Elsewhere, to where the mode is as strict, or stricter, it may.
What is kept in a plain folder, or under a name that begins with `_` or a dot, is held by the settings it is kept with. A folder whose
`settings.yaml` is a link, or that has such a level in it, is made a series, a scene or a unit by a person alone, and the link is theirs to take
away; and nothing is taken out of a folder whose settings are a link, or say a budget, to be kept or read elsewhere. Nor is a unit that is kept in a series or a scene
that has a budget, in a plain folder or under such a name. The file that such a link leads to says of the mode and the budget what it did, where the folder is under
such a name among the levels. `403 operator` to the agent's credential.
To a person who makes a level of a folder that was none, the answer of the move says what its settings say now, and those of the levels in it, where they are read through a link:
`linkedSettings`, each `{ path, file, mode, budget, sheet, problem }`, null for what it says nothing of; absent where there are none.

**What may be spent is a person's to say** (ADR-0115). The agent's credential is refused `403 operator` a
change of a `settings.yaml`, of any level or in any other folder of a project, that would make, change or remove its `budget`, change the
`agent.mode` it sets, or leave the file unreadable; the rest of the file is its own. A move, a rename or a delete of its is refused the same way, whole,
where a level whose own settings set a budget is in what goes, where a unit would then be held to another budget
than it is, inherited ones too, or where a unit that spent under one would be deleted. What the
library's `.render` keeps of rented machines is a record of the engine's, `rentals`, where a link has a
route reach it; the prices a person writes there are refused to the agent, `403 operator`.

**The routes that write a unit's files beside these** are refused by the same doors: a review and its
messages, an asset's selection, a stage's take, an episode's or a film unit's manifest, a cut and its
control, footage, a style and its brief, a scene, a shot, a film, a channel, a series, an episode, also one begun
by `…/episodes/:episode/init`.
Each can answer the agent's credential `403 operator`, with `details.path`, where what it writes is a
person's; any credential `403 ENGINE_RECORD`, with `details: { path, record }`; and `409 FILE_BUSY`
as above. One that is both a record of the engine's and a person's file is `ENGINE_RECORD`, here as
in the file routes: it is not the operator's to write either. A unit is asked for with every file it is
made with: refused, nothing of it is made. A stage that is refused one of its files ends as failed, with
the refusal as its `reason`. `409 FILE_BUSY` is also the agent's when something of the library was moved
while its request was served, by any process of the engine; asked again, it is judged by the library as
it is then. And it is the agent's, in the whole library, where the engine's count of moves
(`.locks/moves`) is no file it can write: the message says so, and it is a person's to mend.

A route that puts a film unit's cut in its file (`artifacts/cut.json`) writes the engine's record of it too, or
neither: where the record may not be written, or the library cannot be looked at, it is refused as above and
nothing is written; where it could not be written after, what was there is back, and the answer is
`500 INTERNAL`, whose `message` says so, with `details.path`; it says that the file was written and its
record was not where it could not be put back. A `200` or a `201` says that both are written.

The agent's credential is refused `403 operator` (`FileRefusal`) what is a person's: a film unit's
`artifacts/cut-record.json`, a reference picture's record, a series' or a film's `cast.yaml`, the `location.yaml` of a channel's or a series' place, a unit's review thread
(`reviews/<id>.json`), a `settings.yaml` that would change `agent.mode`, by any path that leads there, or that would make a folder there; `film.yaml` made or removed in a project that is there; a
unit that holds a cut's record, or something guarded kept through a link, moved to a place of
another kind; and a folder moved to where a unit is read with one of these, or a record of the
engine's, in it. The message says what to do instead.

While a 3D set has a job at its provider, its folder is not moved, renamed or deleted, nor is its place's or any folder
round it below the level, and no other is moved to where it is: `409 SET_JOB_UNDER_WAY` (`SetJobRefusal`, ADR-0138), to any
credential, with `details: { path, set, step, askedBy }`. The job is noted by those names. It is collected, stopped or given up first
(`pva_location_sets`, which a person runs by `POST {unit}/tool-runs`, below); `message` says the call. With `step: null` the note of the job cannot be read, and a person lets the set go (`free`). A level moved or deleted whole takes its notes with it, and is not refused.

The records only the engine writes are refused to every route here that
changes something, `403 ENGINE_RECORD` with `details: { path, record }`
(`EngineRecordRefusal` of `level-files.schema.json`; #264), to any
credential, at every level, through any link or spelling: a unit's
`journal/events.jsonl` (`journal`) and `journal/agent-session.jsonl`
(`agent-session`), an episode's `artifacts/layout-sheet/review.json`
(`sheet-review`), a series' `templates/<id>/references/<ref>.json` and its
withdrawal (`reference`), anything in an episode's `reviews/references/`
(`reference-snapshot`), the render and report a reference that is not
withdrawn names (`reference-source`), anything in a `.revisions`
(`revisions`), anything in a `.locks` (`locks`: the lock files of a unit's
stages and of its spend ledger, and the mark that what is kept of an episode's
renders is the engine's, without which none of it is used and no section's record
is believed, ADR-0117; the library's own hold the mark of each open
turn too), the `set.json` of a 3D set, a film's or a place's, and anything in its
`jobs` (`place-set`: what the set holds, ADR-0138; a set's folder is still moved or deleted whole,
and none is made of a folder that was not one), anything in a `.place-jobs` (`place-jobs`: the jobs that 3D sets
have at a provider, ADR-0137, ADR-0138), anything in a `.making` (`staging`: what its tools at work are
making, which no listing shows), anything in a unit's `.cache/turns`
(`turns`: there while the agent's turn is, ADR-0090; so `.cache` itself is not
removed then) or `journal/turns` (`turns` too), anything in a unit's
`.cut/history` (`cut-history`: the cuts an undo puts back, ADR-0112), what is
kept of its cut while it is written or rendered (`cut-work`, ADR-0116: anything
in `.cache/media/cut-journal`, the lines of renders that wait for the journal;
`artifacts/cut.json.lock`, whoever writes the cut; `.cut/render.lease.json`,
whoever renders it; anything in `.cut/scratch`, what that render lays out), anything
in an episode's `.cut/sections` (`sections`: what each file of its sections was
made from), in the `segments`, `video`, `audio`, `loudness` or `stills`
of its `.cache/remotion` or its `.cache/remotion-sections` and in a unit's `.cache/media/cut-pieces`, and `.cut/pieces` where they were before (`render-cache`: what its renders, and its cut's, are made from without being drawn again,
ADR-0117, ADR-0116; no link is moved to one of an episode's, or on the way to one, and the agent makes no
unit that has one, nor renames it, nor puts a file at `.cache`, `.cache/remotion` or
`.cache/remotion-sections`, by itself or in a folder it moves; the room it takes is had back by taking the folder away on the disk),
and anything in a project's `.cache/media` (`media-copies`: what is measured of
its files, and their proxies, ADR-0111; a person drops either with
`POST {unit}/space/free`, and a project's `.cache` that holds any is removed by
hand). Reading them stays. A folder that holds one is refused too,
unless the record's owner is in it (a unit moved or deleted whole). So an
episode whose render a standing reference names is not renamed, moved or
deleted, short of its whole series: the refusal says the way out, which is
the operator's withdrawal of the reference (`vpr reference withdraw`). The
list is `@studio/contracts/src/engine-records.mjs`.

**One limit for a text: 8 MiB of its bytes** (ADR-0065) (`TEXT_LIMIT` in
`src/lib/text-limit.ts`). A read through `file/*` sends a text whole up to
it, and beyond it in ranges only (#234). A write of a longer text, by any
route (`PUT` and `POST {level}/files`, every `PUT …/file/*`), is answered
`413 PAYLOAD_TOO_LARGE` with `details: { size, limit }`, its size in bytes
once decoded, and nothing is written. The limit is a
text's, not that of what is kept (ADR-0084). Each of those routes takes a body of up to twice
the limit, 16 MiB (`FILE_BODY_LIMIT`): a text of the limit fits once its
quotes, backslashes and line ends are escaped as JSON. Before, a text
between 8 and 16 MiB could be written and not read back whole, and
`PUT …/file/*` took no body over 1 MiB.

A page of another origin that `allowedOrigins` holds reads these headers
too: every answer names `X-Content-Revision`, `X-Last-Modified`,
`Content-Range` and `Accept-Ranges` in `Access-Control-Expose-Headers`
(`EXPOSED_HEADERS` in `src/server.ts`; #230). Before, such a page got the
body and none of them: a medium's time, and which bytes of it a range
brought, were unreadable to it.

**A file's revision** is the first 16 hexadecimal digits of the SHA-256 of
its bytes, as they are on disk: the `revision` of the answers, the
`X-Content-Revision` header, and what `If-Match` and `expectedRevision` name.

A write or a restore refused over a newer file is answered, by every route,

```json
{
  "error": "CONFLICT",
  "message": "File changed since it was read (expected 1a2b…, found 3c4d…)",
  "correlationId": "uuid-v4",
  "details": { "path": "treatment.md", "expectedRevision": "1a2b…", "currentRevision": "3c4d…" }
}
```

with `currentRevision` `null` when the file is gone since it was read. Until
#211 the episode's `PUT …/file/*` answered `{ error: "Conflict: file has
been modified since last read", expectedRevision, currentRevision, path }`
and wrote a file gone since it was read; `PUT {level}/files` and the restore
had the two revisions only in `message`. The channel's and the series' `PUT
…/file/*` took no `If-Match` at all, and answered with `text/plain`.

### A file measured to be drawn small (authenticated)

`GET {level}/media/*` (#220,
[ADR-0081](../../../docs/adr/0081-a-files-measures-are-kept-by-its-hash-in-its-projects-cache.md))
answers what a timeline or a grid of takes needs to draw any file of a
channel, a series or an episode (a film's units through the same routes),
without loading it: `MediaMeasure` of `level-files.schema.json`.

```json
{
  "path": "assets/video/sky.mp4",
  "hash": "sha256:9f2c…",
  "kind": "film",
  "bytes": 81413,
  "durationSeconds": 2,
  "width": 320,
  "height": 180,
  "fps": 24,
  "hasSound": true,
  "posterUrl": "/api/channels/acme/series/s1/episodes/ep-01/media/assets/video/sky.mp4?part=poster",
  "sheetUrl": "/api/channels/acme/series/s1/episodes/ep-01/media/assets/video/sky.mp4?part=sheet",
  "peaksUrl": "/api/channels/acme/series/s1/episodes/ep-01/media/assets/video/sky.mp4?part=peaks",
  "proxy": { "state": "absent", "url": "/library/acme/.cache/media/9f2c…/proxy.mp4" },
  "measuredAt": "2026-12-18T10:00:00.000Z"
}
```

`kind` is `film` (a moving picture, with or without sound), `sound`,
`picture` (a still) or `other`, with a `reason`: a text is not read by
FFmpeg at all ("not a media file"), and nothing of it is kept, since what is
kept by a hash says what the bytes are, whatever a file holding them is
named; a file FFprobe cannot read, broken or
not media, is said by what FFprobe said of it, by its name. The addresses
are the same route with `?part=`, fetched with the same credential:

| Part | |
|---|---|
| `poster` | A JPEG 320 pixels wide: the middle of a film, or the picture. Null for a sound and for `other`, and when none could be made |
| `sheet` | A film's contact sheet (JPEG), as footage has: made at its first ask, then kept |
| `peaks` | `MediaPeaks`: `{ window, peaks: [[low, high], …] }`, the lowest and highest sample of the channels' mix per `window` seconds, as an edited recording's `.peaks.json`. 10 ms, wider for a sound longer than 10 000 windows (100 s), so no answer holds more than 10 000 pairs |

The answer and each part carry an `ETag` made of the file's hash and the
part (`W/"<hex>"`, `W/"<hex>-poster"`), weak since a measure made again holds
the same values at another time, and `Cache-Control: private, no-cache`: a
client may keep them, and asks with `If-None-Match` whether they still hold.
A tag that does is answered `304`, from the kept measure, measuring nothing
while it stands.

A part is listed only when its file was made and holds something. A part a
file does not have is `404 NOT_FOUND` with `details: { path, part }`, and so
is one cleaned away between its measure and its read. A kept measure whose
poster or peaks are gone (a `.cache` cleaned by hand) is not trusted: the
file is measured again, and its parts made again. No link under the cache
folder is followed: a hash folder or a part that is a link is not kept, and
the file is measured again in its place.

The file is found as `GET {level}/file/*` finds it, and refused as it
refuses: a path out of the level by its text, or through a link that leads
out of it, `403 FORBIDDEN`; a file that is not there `404 NOT_FOUND`, and so
is a dot file or one in a dot folder (`.git/config`, `.cache/…`), asked by
that name or reached through a link, as the library's mount answers it:
answered as not there, its being there is not told either; a
folder `400 BAD_REQUEST`, and so is a pipe or a device, which would hold
the read that hashes it. FFmpeg or FFprobe missing from the gateway's PATH
is `503 FFMPEG_UNAVAILABLE`; a measure past its time-out (2 minutes) `503
MEASURE_TIMEOUT`, `retryable`; one the gateway's stop ended `503
GATEWAY_NOT_READY`, `retryable`. A client that goes away is answered
nothing, and its going reaches no other client: one that asks after the
last waiting one left starts a measure of its own.

A measure is made at the first ask and kept by the SHA-256 of the file's
bytes in the project's `.cache/media/<hash>/` (`measure.json`, `poster.jpg`,
`peaks.json`, `sheet.jpg`): never beside the file, so it is in no listing,
no revision, no journal and no repository (`.cache/` is the machine's own,
ADR-0081). A second ask reads it; a changed file has another hash and is
measured again; the same bytes anywhere in the project are measured once.
The hash is remembered while the file stays the same file (its identity,
size and times, as git's index does), unless it changed in the last 3
seconds. Reading it is bounded as a measure is: one read of a file at a
time, under the same ceiling and time-out, ended when its last client goes
or the gateway stops. What a measure costs is bounded: one measure
of a file at a time (the other asks wait for it and have the same answer),
two at once in all (the others wait for a turn, and start nothing if their
client goes first), a time-out on each, and its FFmpeg killed when the last
client waiting for it goes away or the gateway stops. A measure is made in a
folder of its own and renamed into place whole: one that is ended leaves
nothing kept. The peaks are read from FFmpeg as a stream, and what is held
grows with the windows, never with the sound's length.

#### A file's proxy

A page that plays a cut's draft seeks in every file the cut names at each
move of the playhead
([ADR-0111](../../../docs/adr/0111-a-cuts-draft-is-played-by-the-page-from-proxies-the-engine-makes.md)).
A **proxy** is the light copy it seeks in: the same film at 540 pixels high
at most (never enlarged, an odd size made even), H.264 with a key frame every
12 frames exactly and no B-frame, the film's frame rate held constant, AAC
stereo when it has sound, its index first. A browser shows the frame asked
of it within a frame's time; an original with long groups of pictures takes
a tenth of a second, when it decodes at all.

`proxy` in the measure says where it stands, and asks for nothing:

| `state` | |
|---|---|
| `none` | No proxy is made of such a file; `url` is null and `reason` says why: a picture, anything that is not media, and a sound a page plays as it is (by its name: `.mp3`, `.wav`, `.m4a`, `.aac`, `.mp4`, `.ogg`, `.oga`, `.opus`, `.flac`, `.weba`, `.webm`). Any other sound gets one, sound alone |
| `absent` | None was asked for yet |
| `queued` | Asked for, waiting its turn |
| `making` | FFmpeg is making it; `progress`, 0 to 1, once FFmpeg has said and the film's length is known |
| `ready` | It is at `url` |
| `failed` | It could not be made; `reason` says why, by the file's name |

`GET {level}/media/<path>?part=proxy` asks for it and answers `MediaProxy`,
the same object: `202` while it is `queued` or `making`, `200` otherwise,
`Cache-Control: no-store`. No request waits for a proxy. The first ask of a
file never measured waits for its measure, as the measure's own request does.

```json
{ "state": "making", "url": "/library/acme/.cache/media/162a…/proxy.mp4", "progress": 0.5 }
```

`url` is a path under `/library/`, there from the first answer: a media
element sends no header, so a client signs it as any library path (`POST
/api/library/signatures`) and plays it by ranges. Something is at it only
when the state is `ready`. The mount serves that one name of the measures'
folder, through no link, and nothing else of it.

Proxies are made in the background, **one at a time for the whole gateway**,
in the order asked. Each may take 10 minutes and 4 seconds for each second of
the film. Its end is said on the event stream, to every client: `workspace`
`proxy-ready` with `{ project, hash, url }` and `proxy-failed` with `{
project, hash, reason }`, `project` the channel or the film and `hash` the
measure's. A client that does not follow the stream asks the measure again:
its `ETag` carries the proxy's state once one was asked for
(`W/"<hex>-making50"`, `W/"<hex>-ready"`), so a kept answer is told when it
moved, and reading it costs a read of what is kept.

A proxy is kept beside the measure, `.cache/media/<hash>/proxy.mp4`, by the
file's bytes: a changed file has another, and the same bytes anywhere in the
project have one. It is written under a name of its own and renamed into
place whole; a file that changed while its proxy was made keeps none (`failed`,
and the next ask makes the new bytes'). The gateway's stop ends the one being
made and says nothing of it; what a gateway that was killed left half-made is
removed when one starts. A film FFmpeg cannot decode is `failed` and is not
tried again while the gateway runs; a failure of the moment (a time-out, the
file moved or changed, FFmpeg ended by another, a full disk, another change of
the library at work) says which it was, and is tried again at the next ask.
`proxy.json` beside a proxy says what was made, by its hash: another file at
the proxy's name is not `ready`, and is replaced at the next ask. No route of
files writes in `.cache/media/` (`403 ENGINE_RECORD`, `record:
"media-copies"`).
The route refuses as the measure does. A project whose `.cache` or
`.cache/media` is a link has no measure and no proxy: `409 ENGINE_FOLDER` where
it leads inside the project, `403 FORBIDDEN` where it leads out. Footage keeps
its own copy (`footage/proxies/`), which this does not replace.

### A unit's pipeline (authenticated)

`POST …/snapshot` resolves the unit's pipeline into a snapshot, and `POST
…/init` makes an episode with the runtime. A snapshot of a unit that is not
in the library, and an init in a channel or a series that is not, are
refused `404` with the first missing level's code (`CHANNEL_NOT_FOUND`,
`SERIES_NOT_FOUND`, `SCENE_NOT_FOUND`, `EPISODE_NOT_FOUND`,
`SHOT_NOT_FOUND`), writing nothing: both made the folders of any names they
were asked (#200). A runtime that ran and refused is `422 RUNTIME_REFUSED`;
one that could not be reached `503 RUNTIME_UNREACHABLE` or
`RUNTIME_TIMEOUT`. Init answers `200 { ok: true, data }`, for an episode it
begins and for one that is there, which it leaves as it is; `data.path` is
its folder by its place in the library (it was a full path on the machine). It
takes an `Idempotency-Key`.

A unit's stages are read and moved under
`/api/channels/:channel/series/:series/episodes/:episode` (a film's unit with
`_` for a level itself): `GET …/status`, `…/journal`, `…/takes`, and `POST
…/stages/:stage/claim`, `…/complete`, `…/approve`, `…/reject`, `…/select`,
`…/execute`. The answers of `GET …/status`, `…/claim`, `…/complete`,
`…/approve`, `…/reject`, `GET …/takes` and `…/select` are definitions of
`production-answers.schema.json` (#195), named for each route in
`PRODUCTION_ROUTES` of `@studio/contracts/src/production-answers.mjs`:
`StatusAnswer`, `OutcomeAnswer` (a claim's, a completion's, a decision's and
a selection's) and `TakesAnswer`, as the operator and the agent are each
answered: the operator's status names an open claim's `lease.leaseId`, the
agent's never does. When the runtime's service refuses, each answers `200 {
ok: false, error }`, `ProductionRefusal`, `error` the runtime's
`ExecutionError` (`code`, `message`). A request the gateway refuses before
the service decides (a body its schema does not take, a `reviewOf` not of its
form: `400 VALIDATION`; a stale one: `409 CONFLICT`; no credential) is
answered in the gateway's one error (below). The
stages, outcomes and takes are closed: a field the runtime adds goes into
the schema with it. The other routes' answers have no schema yet.

`GET …/journal` answers `UnitJournal` of `journal-answers.schema.json`
(#228): `{ unit, events, undo, earlier, malformed, unfinished }`, a page of the unit's journal
in the order of its lines, oldest first; `undo[i]` is what puts back what
`events[i]` changed, as a film's entry says it, or null. `limit` is 1 to 200, 50 when the
query has none; `before`, a cursor, asks the events just before it;
`earlier` is the cursor of the oldest event when the journal holds older
ones (with `type`, older ones of that type), null otherwise: `<id>#<offset>`,
the event's id and where its line starts, since a journal may hold an id
twice (a bare id is taken too: its last line); `malformed` counts the
lines that do not parse or are no event this version reads, which are not
served. `400 BAD_REQUEST` for a `limit` out of bounds (`0` is not
"everything"), for anything else the query does not take (a parameter it
does not name, a cache-busting one such as `_` or `t` included: both journal
routes take `limit` and `before`, and this one `type`), and for a `before`
the journal does not hold; `404 UNIT_NOT_FOUND` for a unit that is not in
the library; `500 JOURNAL_UNREADABLE` for a journal that is there and cannot
be read, with the system's reason and no path; a unit with no journal yet is
an empty page. It used to answer `{ events }`, the last `limit` lines read
and parsed whole at each request, `limit=0` all of them, and `200 { events:
[] }` for a journal it could not read. Each journal is read once and kept
while its device, inode, size, mtime and ctime are unchanged; what was
appended is read on its own, and a page reads its own lines alone. A journal
removed and made again is read as a new one, whatever inode it was given; one
made again while a request reads it has the request begin again from it, once,
and is refused as above when it is another one again; one removed meanwhile
too, and the answer is then that of a unit with no journal, or `404` when its
folder went with it. The
gateway keeps the lines of its journals (31 bytes a line, 35 where ids are
out of the order of the lines) up to 128 MiB, some 4.3 million lines; a
journal past that bound keeps a summary (a few hundred bytes, and some 2 KB
a megabyte of journal: where each block of some 64 KiB of lines starts, with
the lowest and the highest id in it), and its pages are read from its file:
a unit's backwards from the cursor's line, a film's from the blocks whose ids
may be on the page. The pages are the same whatever the order of a journal's
lines (one merged by git holds two branches' lines in blocks, ADR-0045); one
whose ids are spread across its blocks costs more of them a page. A film read
again is never read whole again: the lines kept are not dropped for another
journal before they were left unread for a minute.

Where a person set an earlier journal of the unit aside, `aside` lists those, oldest first
([ADR-0142](../../../docs/adr/0142-a-units-full-journal-is-set-aside-by-a-person.md)): `{ file, bytes, state }`, `state` being
`kept`, `changed` (of another length), `gone`, or `unnamed` for a file that no journal says was set aside. What is older is
there: asked with `aside=<file>`, the page is of that journal, by the same `limit`, `before`, `type` and `correlationId`, and every `undo` in it
is null. `400 BAD_REQUEST` for one that is not among them, that is gone or that is `unnamed`. A film's, a series' and a channel's list have `aside` as
`[{ unit, journals }]` and no line of theirs; `GET …/generations` has it as a unit's journal.

`POST …/journal/aside` sets the unit's full journal aside, and work goes on in a new one: `JournalAsideRequest`, `{ dryRun? }`, answered
`JournalSetAside`, `{ unit, dryRun, merged, aside, carried, inGit, money?, journal? }`. `aside` is the old one, kept; `carried.stages[].takesLeft` are the takes
that can be chosen no more, so ask with `dryRun` first and show them, with the `status`, `take` and `decision` each stage will have, `again` for one that begins again and `stale` for one that was done on what that had made; `inGit` says that the unit is in a folder of git, where the others' work is taken in before and this
sent at once after. The operator's only: `403 OPERATOR_REQUIRED`. `409`, with nothing changed: `JOURNAL_HAS_ROOM`, `JOURNAL_TOO_LONG`, `JOURNAL_TOO_MUCH_TO_CARRY`,
`JOURNAL_NOT_A_FILE`, `JOURNAL_LINE_UNREADABLE` (`details.line`), `JOURNAL_CARRIED_DIFFERS` and `JOURNAL_STAGE_UNTOLD` (`details.stageId`), `TURN_UNDER_WAY` (`details.unit`), and `FILE_BUSY`, retryable; `404 UNIT_NOT_FOUND`, also of a unit that goes meanwhile.
On the stream each line is said once across the change, the new journal's first, `journal-set-aside`, among them: on that one a client reads the unit's page again.

`GET …/status` answers `{ ok, data: { pipeline, source, stages } }`, and `journals`, `[{ unit, bytes, room, state }]`, while the unit's journal, or that of the level it pays from, is
past three quarters of its room (`near`), or has none (`full`: no new work is recorded until a person sets it aside). `JOURNAL_MERGED` in place of a status: two copies of the channel were
merged, and a person sets the journal aside, whatever its length, which makes one of it: `merged` is then true, and `money` says what was spent. Each stage is
as a claim by the caller would see it (#218): with the operator's key, a
stage that declares `autopilot: false` and has nothing else holding it reads
`runnable`; with the gateway's token (the agent's) it reads `blocked` by
attendance. It used to answer for the agent whoever asked. Beside the
sentence `stateReason`, a stage carries:

- `stateReasonCode`, what holds it: `dependencies` (a stage it depends on
  has not completed), `attendance` (a person has to take it), `review` (a
  review is outstanding, on a stage it depends on or on its own work, or the
  review gate could not be asked; on a `completed` stage, nobody is asked about
  it now and an earlier rejection still holds what follows, until it is run
  again and gives something else in place of what was rejected, or a file that says what
  is asked could not be read, and the sentence names it, ADR-0135), `budget` (no budget guard, or the guard
  refuses: `budgetRefusal` then has the ledger's own code, `BUDGET_EXHAUSTED`, or
  `BUDGET_UNREADABLE` with the `level` and the `file` a person has to mend), `stale` (what it was built on changed after it ran),
  `retry-limit` (a failed stage that may not be retried), `spec-sent-back` (it
  is built from a spec a person sent back, ADR-0107). Absent when
  nothing holds it, and when the stages follow a series episode's files
  (`source: "files"`).
- `attended: true` on a stage that declares `autopilot: false`, whoever asks.
- `acceptance`, who accepts what it makes, on every stage, whoever asks and
  whatever its state: before it runs, while it waits and after
  ([ADR-0126](../../../docs/adr/0126-a-stages-status-says-who-accepts-it.md)).
  `{ by }` is `nobody` (it is done when its work is done), `person` (only a
  decision signed by a person accepts it), `agent` (the agent's own approval is
  enough, and a person's counts too), `files` (the stage follows the episode's
  files: nobody is asked, and the files being there and matching complete it) or
  `unknown` (the series' template cannot be read, or the pipeline asks for a
  review no approval satisfies, `auto`: the stage then never completes, whoever
  approves it, and holds those after it; no shipped pipeline asks for it); `{ by: "rule", rule }` is
  a check the engine runs, by its name, which no approval stands for. On a film's units and an
  episode without a spec it is what the pipeline asks. On an episode that
  follows its files (`source: "files"`) `check` is the series rules its template
  names (`<id>@<version>`), `sheet` a person, or the agent where the operator set
  `sheet.approval: auto`, `render` the rule `render-audit`, and the others
  `files`; its `spec` becomes what the pipeline asks once somebody asks for its
  review or decides on it. A spec a person sent back is a person's.
  It says who can accept a stage, not that a person's rejection holds: where it is
  `agent`, the agent can approve again what a person has just rejected, and the
  stage completes.

A failed stage keeps the state `failed`, and carries the code a claim by the
caller would be refused with: to the agent, `attendance` for an attended
stage; to whoever asks, `budget` when the budget guard refuses its next
attempt, and `retry-limit` at its limit.

A claim's `blocked` outcome carries the same code as `reasonCode` when its
refusal is one of these.

**The event stream reads stages as the agent sees them**, whoever listens:
an operator's client reads an attended stage `runnable` from `/status` and
`blocked` in its `stage.*` event (`newState`), and an event says nothing when
the stage moves only for the operator. Read `/status` for what the operator
may do; take an event as the sign to read it again.

A claim (`…/claim`) or a run (`…/stages/:stage/execute`) of a stage that has
completed, or waits for its review, is refused unless the body says `rerun:
true` (#235): the outcome is `blocked` with `reasonCode: "completed"` (for a
stale stage, `reasonCode: "stale"`, as `/status` says it, with a sentence
saying a rerun brings it up to date), and nothing is leased or written. It used to reset the stage and run it again,
dry run included. A dry run (`would-run`) and a claim (`claimed`) say what the
claim is as `claimKind`: `first`, `retry` (the stage failed, or its claim
lapsed; a claim given back is not a try, so a stage whose only claims were
given back is `first`) or `rerun`; `status` says the same of each stage as `claimKind`
(absent while it runs). A failed stage at its retry limit reads `failed` with
`stateReasonCode: "retry-limit"` and the claim's sentence, and its claim is
`blocked` with the same code.

`POST …/stages/:stage/approve` and `…/reject` decide a stage that waits for its
review. With the operator's key the decision is signed. With the gateway's token
(the agent's), an approval of a stage under human review is recorded as a request
for the operator (`outcome.status: "requested"`), and a rejection of one is refused:
`outcome.status: "blocked"`, `reasonCode: "operator"`, and nothing is recorded
(#210). It used to be recorded as a request to approve, and answered as one.

A decision says what it is about (#215). `GET …/status` gives a stage that
waits for its review (`awaiting_review`) a `reviewOf`, and `GET …/takes` gives
each stage with a selected take one: an opaque string naming the selected
take's attempt and its files' bytes. They differ on a stage already approved:
`/takes` names its take (it hashes every file anyway), `/status` does not,
since no decision is made on it there and naming it would mean reading its
files at every poll. Send it back as `reviewOf` in the body of `…/approve` or
`…/reject`. If the stage's take is another, or its files are not those bytes,
by the time the decision is made, nothing is written and the answer is `409
CONFLICT` with `details: { stageId, reviewOf, currentReviewOf, attemptNumber
}`: what was sent, and what is there now. The comparison is made under the
stage's lock, with every file hashed, so a change `…/status` did not see is
still caught. A `reviewOf` not of the form `<attempt>:<64 hex digits>` is a
request got wrong: `400 VALIDATION`, and nothing is written (it was a 409).
Asked with the operator's key, a decision without `reviewOf` is refused `400 VALIDATION`
and nothing is written (ADR-0099): it is about what the person was shown. A request to
approve names nothing. `vpr` takes `--review-of`; without it the decision is made on the
files as they are, and its record says so (`reviewOf: null`). A stage
whose completion predates recorded digests has no `reviewOf` in `…/status`
(its files would have to be hashed on every read); `…/takes` gives one.

**An episode's spec** is decided on by the same two routes, stage `spec`
([ADR-0099](../../../docs/adr/0099-an-episodes-spec-sources-and-footage-from-the-application.md)).
A spec-driven episode's stages follow its files (`source: "files"`) and no claim
completes them, so its status says where that review stands in the stage's
`review`: `state` (`unreviewed`, `requested`, `approved`, `rejected`, `changed`,
`invalid`, `unverifiable`), the last `decision` with its `at`, `origin` and
`note`, a `reason` with its `reasonCode` and the engine's own words alone in `detail`, `reviewOf`, what to send back with a decision, and `files`,
each with its revision as the file routes answer it: a client shows the spec at
that revision and sends that `reviewOf`. The status is asked again when the two
differ. A spec nobody was asked about is `completed` when its file is; one that
was sent back, asked about, or changed since it was decided on is
`awaiting_review`, `stateReasonCode: "review"`, and the stages built on it have
`dependenciesMet: false` while their own state still says what their files show.
A spec changed after a decision writes no line in the journal: it is said as
`review.invalidated` (`unit`, `stageId`, `code`, `changed` or `invalid`,
`decision?`, `at?`, `reason`). A decision on a spec with placeholders left, or
that does not load, is `blocked` with the reason and `reasonCode: "unfinished"`; one
on a stage that a run holds for a moment is `blocked`, `stage-held`: it may be sent again.
So is a claim, a completion or a decision while another writer holds the unit's ledger (ADR-0139):
nothing was recorded, and a claim stays open.

**A spec sent back holds the building of its episode**
([ADR-0107](../../../docs/adr/0107-a-spec-sent-back-holds-the-building-of-its-episode.md)) until a
person approves it: an edit of the spec, a request for its review, the agent's approval, another
pipeline or another name for the episode does not free it. While it holds, the status' `data` and its
`spec` stage have `hold` (`SpecHold` of the contracts): `code` `spec-sent-back`, `unit`, `stage`,
`origin` (`human`), `at`, `note?`, `reviewOf?`, the `stages` and the `tools` held, `lapsed?`, why an approval given since does not
count (`{ why: "unverified" }`, or `{ why: "renamed", as }`: the spec's `episodeRef` has then to name the episode as it is now before it can be approved), and `message`, a
sentence to show. A client offers no build then, and says why.

- `POST …/stages/spec/approve`, with the operator's key and the hold's `reviewOf`, frees it. It is taken
  whatever the unit's pipeline is by then, also where it has no such stage, asks no review of it, or
  cannot be read. With the gateway's token it is recorded as a request.

- A claim or a run of a held stage (`timeline` and what depends on it) is `blocked`, `reasonCode:
  "spec-sent-back"`, whoever asks. A stage of another name that builds is refused as it starts:
  `failed`, by the same `reasonCode`, and an attempt of it is spent.
- A person's run of `pva_layout_sheet` or `pva_compose_video` (`…/tool-runs`) is taken and ends `failed`,
  its `result.details` the same `SpecHold`. The agent's call is answered with the same.
- A run under way when the spec is sent back ends. What was built before stays, and a later stage
  still reads as its files show it, with `dependenciesMet: false`.

A spec changed since it was approved, or that nobody decided on, holds nothing: the render then asks
for the layout sheet's approval alone, and with `sheet.approval: auto` for no one's.

A decision recorded by this gateway cannot be read by an older one
([ADR-0069](../../../docs/adr/0069-a-decision-names-what-it-is-about.md)):
`reviewOf` is signed, even when `null`, so an older engine reading the same
library finds the signature wrong, reads the decision as invalid, and the stage
waits for its review again, with the stages after it held. Older contracts
refuse the field in the gate review schema. Nothing is approved that was not;
the only way back is to decide again with the older engine.

A take whose files are no longer as recorded (#232): `GET …/takes` gives each
stage's `drifted` (the paths, as before) and `drift`, the same files each with
its `kind`, `changed` (its bytes differ) or `missing` (it cannot be read); it
hashes every file. `GET …/status` gives the stage's `take.drift` in the same
shape when there is any, found cheaply enough to poll: each file is stat-ed,
and hashed only when it was modified after the take was recorded or selected
(an edit that sets its time back before then is seen by `…/takes` alone).
A stage that waits for its review is the exception: every file of its
take is read, as a decision about it would read it, hashed once and again only
when its stamp (time, size, change time, inode) moves, so its `take.drift` and
its `reviewOf` see every edit (#215). No
event of its own says a drift: the edit's `file-changed`, which names its
`unit`, is when to read the status again.

`POST …/stages/:stage/complete` with `{ leaseId, released: true, reason? }`
gives a claim back when nothing failed (#237): the outcome is `released`, the
journal records `stage-released`, the stage is left as it was before the
claim (`pending` for a first run, `completed` for a rerun, `failed` for a
retry), and the stage's retry limit does not count it. `{ failed: true }`
still records a failure, which counts. A release needs the claim's
`leaseId` (a body with none is `400`, a wrong one `blocked`, `reasonCode:
"holder"`). The refusal of a wrong id names the open claim's to the operator
only (#216); it used to name it to whoever asked. A gateway from before #237
reads a `stage-released` it does not know as an attempt left open, failed once
its lease lapses.

**The operator takes an attended stage for the agent** (#216,
[ADR-0068](../../../docs/adr/0068-the-operator-takes-an-attended-stage-for-the-agent.md)).
`POST …/stages/:stage/claim` with `{ forAgent: true, ttlMs? }` and the operator's
key takes a stage that declares `autopilot: false` for the agent to perform: the
outcome is `claimed` with `forAgent: true`, the journal's `stage-leased` carries
`forAgent: true` beside `attended: true`, and `/status` gives the stage's
`lease.forAgent: true` while it is open. To the operator alone, `/status` gives
the open claim's `lease.leaseId`, which gives it back (`…/complete` with
`released: true`; the studio's "Take it back"). It lasts `ttlMs` (at least 60000) or two
hours, never more than `AVG_AGENT_CLAIM_MAX_TTL_MS` (eight hours when unset); a
longer one is `blocked`, and `ttlMs` without `forAgent` is `400`. With the
gateway's token `forAgent` is refused (`blocked`, `reasonCode: "operator"`), and
on a stage that does not declare `autopilot: false` it is `blocked` too.

The agent's claim of a stage held for it (`…/claim` with the gateway's token) is
answered with that claim, `claimed`, `forAgent: true`, its `leaseId` and
`expiresAt`, and writes nothing (a dry run answers `would-run`, `dryRun: true`,
without the id); it used to be refused by attendance. A run
(`…/execute`) is not answered so. The agent then completes it with that
`leaseId`, as any claim. When the claim lapses, the agent's claim is refused by
attendance again.

**Who closes a claim on a stage that declares `autopilot: false`**: the
operator; the agent only a claim taken for the agent. Otherwise `…/complete`
(outputs, `failed` or `released`) is `blocked`, `reasonCode: "holder"`, and
nothing is written. This is new: the gateway's token completed or gave back the
operator's own claim of such a stage with its id. A claim renewal is not
offered; take a longer `ttlMs`.

### A channel's sources and a unit's pins (authenticated)

Material made once in a channel, and the episodes that read it
([ADR-0035](../../../docs/adr/0035-shared-material-is-pinned-never-copied.md),
[ADR-0099](../../../docs/adr/0099-an-episodes-spec-sources-and-footage-from-the-application.md)).
Answers and bodies are `source-answers.schema.json`'s; `{unit}` is
`/api/channels/:channel/series/:series/episodes/:episode`.

| Route | |
|---|---|
| `GET /api/channels/:channel/sources` | `ChannelSources`: each with its title, status, procedure, size (`files`, `bytes`) and `hash`, the state it is in |
| `GET {unit}/pins` | `UnitPins`: each pin with its own `hash`, its source, the stages that read it (`usedBy`), `sourceHash`, the source's state now, and whether it `moved` since it was pinned (`changed`) |
| `PUT {unit}/pins/:pin` | `PinMake` `{ source, usedBy, paths?, expectedSource? }`; `201 PinMade`. Never replaces one: `409 pin-exists` |
| `POST {unit}/pins/:pin/renew` | `PinRenew` `{ expectedHash?, expectedSource? }`; `PinRenewed`, with the stages to be done again (`affected`). With nothing changed, nothing is written |
| `DELETE {unit}/pins/:pin?expectedHash=` | `PinRemoved`, with the stages to be done again |

`expectedSource` is the source's state as it was shown (a source's `hash`, a pin's
`sourceHash`), `expectedHash` the pin's: `409 source-changed` and `409 pin-changed`
when it is no longer that. Also refused: `404 unknown-source`, `unknown-pin`; `400
unknown-stage`, `self-pin`, `invalid-pin`, `bad-input`; `409 style-pin` for the pin
the unit's style keeps; `409 linked-source` for a source, or an episode, that is a link:
it is listed with that said, and not used; `409 pin-busy` (`retryable`), after 3 s, when
another process holds the pin. A pin made or renewed is
answered when every file pinned has been read: about a second a GiB. Each writes
a `file-changed` line the history can undo, and a renewal and a removal a
`staleness-marked` one of the same step; each is said as `pin.changed` (`unit`,
`pin`, `change`, `affected`, `by`).

### An episode's footage (authenticated)

`GET` and `POST {unit}/footage`, and `PATCH {unit}/footage/:clip`: the routes of a
film's log, by the same functions, on an episode
(`footage-answers.schema.json`, ADR-0099). Nothing of an episode's pipeline reads
it: it is a record. The bodies are closed: a field they do not have is `400
bad-input`. A note (`PATCH`), an episode's or a film's, takes `tags`, `notes`, `licence`,
`origin`, `scene` and `shot`, never what the ingest found. On a film's own unit (`_/_`) it is the film's log; a scene's or a shot's
is `400 bad-unit`.

A file that is no media does not stop the others, on an episode and on a film alike: the answer is `201` with
`refused`, each such file by its place in `files` and its name, with `error` `unreadable-media` and why. When none came
in it is `422 unreadable-media`, the same list in `details.refused`. Any other refusal (a file that is not there, `404 missing-file`) ends the request where it is met and is the
whole answer: files of no media met before it are not said, and those that came in stay in. With no FFprobe on the gateway's machine no file can be told, and the
answer is `503 FFMPEG_UNAVAILABLE`.

### A unit's review threads (authenticated)

A review thread is a person's and the agent's conversation about one thing of
a unit (an episode, or a film's shot, scene or the film with `_` for the
level), one file per thread in the unit's `reviews/`. What the routes answer
is the thread as it is stored, and that is the contract (ADR-0080, #187):
`review-thread.schema.json`, held by the gateway's tests on every route and
by a client with `validateReviewThread` from
`@studio/contracts/src/review-thread.mjs`.

| Route | Answer |
|---|---|
| `GET …/episodes/:episode/reviews` | `ReviewThreadList`: `{ threads }`, the unit's threads and those written where threads went before layout 2, each once. A file of `reviews/` that is not a thread is not listed |
| `GET …/reviews/:threadId` | `ReviewThread`; `404 THREAD_NOT_FOUND` for none by that id, `500 INTERNAL` for a file that is there and is not a thread |
| `POST …/reviews` | `{ anchor, body? }` · `201` `ReviewThread`, with one message `open` when there is a body; a unit that is not there, or is removed meanwhile, is refused 404 (ADR-0079) and nothing is made |
| `POST …/reviews/:threadId/messages` | `{ body, status?, agentStatus? }` · `201` `ReviewMessageAdded`: `{ thread, message }`. An `author` in the body is taken and ignored |
| `PATCH …/reviews/:threadId/messages/:messageId` | `{ status?, agentStatus?, body? }` · `ReviewThread`; `404 MESSAGE_NOT_FOUND`; `403 NOT_THE_AUTHOR` for a `body` sent with another credential than its author's: nothing of the request is made |
| `PATCH …/reviews/:threadId/resolve` | `ReviewThread`, every message `resolved` |

Each change of a thread is made on the thread the one before it left: of
several sent at once none is lost, and a reply is in the thread's order as its
answer has it. An event is sent for what the thread holds. That holds in one
gateway: two gateways on one library do not wait for each other, and may still
write over one another's change of a thread.

A message is of whoever's credential sent it: `operator`, a person, with the
operator's key; `pi`, the agent, with the gateway's token. A client that has
only the token writes as the agent, and what it answers does not call the
agent, nor does a thread it opens. The words of a message are changed with its author's credential alone;
`status` and `agentStatus`, and resolving a thread, with either. A message
keeps the author it was stored with. The thread's file is a
person's to change, move or delete by the file routes (`403 operator` for the
agent's credential); a unit renamed or deleted whole takes its threads with it.
No stage makes one, nor any other person's file or record of the engine's, nor
what says what a unit is (`film.yaml`, `scene.yaml`, `shot.yaml`,
`episode.json`, `episode.yaml`, `.workspace/metadata.json`) or its
`pipeline.yaml`, nor `.workspace/contract.json` and `reviews/threads.jsonl`,
wherever the unit is kept (a link its owner made, ADR-0097). One that is itself a
link to a file of another project does not protect that file: a stage of that
project may replace or remove it. A completion that names one among its `outputs`
fails with the reason, and one in a folder it names is left out of the take. A take chosen or replaced leaves such a
file as it is, and the outcome's `reason` says which. A render that a golden
reference names is put back with its take as any file of it, and is not taken away
for a take that does not have it. A unit's cut (`artifacts/cut.json`) that the engine
keeps a record of is not taken away for another take either; the take that has one
puts it back when a person asks, what was changed of it kept, and when the agent does
the selection is refused before any file is replaced (ADR-0116). A take that could not be put in place answers
`blocked`: its `reason` names what is in the way, of which attempt the files in
place are, and which take is still selected; it says to select it again only
where that alone can finish it. So does the `reason` of a completion beside a take
a person chose, when that take could not be put back.

What somebody changed of a take's file is in no take. Before a selection, a
completion or the claim of a rerun lets it be replaced or removed, it is kept in the
unit's file history as the file routes keep what they replace: the journal says it
(`file-changed`, with the id in `previous`; `kept` at a claim, when the file is not
changed yet), and the outcome's `reason` names the file and the id, which `POST
…/revisions/restore` takes. Where it cannot be kept the file is not touched, and
the answer says so. Three things this does not do:

- **An edit made while a stage is performed is lost** when the performer writes
  that file: nothing of the engine's is there then. The completion answers
  `completed`, with no reason, and nothing was kept.
- What a performer wrote before it claimed the stage reads as an edit: the claim
  keeps it and names it. The completion does not, when the attempt has it.
- So does what a failed attempt left. Each next claim keeps it whole, and says it
  "had been changed since its take was made", though nobody edited it: two files
  and two failed attempts are four copies. A render is copied in full each time
  where the disk cannot share a copy's blocks. The stage's retry limit bounds it,
  and a person frees the space as that of any kept version.

A thread is `{ id, anchor, episodeSlug, messages, createdAt, updatedAt }`:
`anchor` is a string, `<kind>/<target>` (`render/<file>`, `script/scene-3`,
`cut/clip/<id>`); `episodeSlug` the unit as `channel/series/episode`; each
message `{ id, author, body, timestamp, status?, agentStatus? }`, `author`
`operator` or `pi`, `status` `open`, `resolved`, `wont-fix` or
`acknowledged`, `agentStatus` `thinking`, `executing`, `waiting` or `done`.
A thread has no status of its own: it is open while one of its messages is.
The answer has the fields the schema names and no other a file may hold
beside them; the file keeps them. Until #187 the contract described another
thread (`apiVersion`, `kind`, a thread `status`, an anchor object,
`comments`) that no route served.

### A unit's session with the agent (authenticated)

What a person and the agent said and did about a unit — an episode, or a
film, a scene or a shot with `_` for the level itself — is kept by the
gateway in the unit's folder, `journal/agent-session.jsonl`, one entry a
line, and is there after a restart (ADR-0064). Every answer, body and
refusal below has a schema in `@studio/contracts`,
`agent-session.schema.json`; a client holds what it receives to it with
`validateAgentSession` from `@studio/contracts/src/agent-session.mjs`.

| Route | Body | Answer |
|---|---|---|
| `GET …/episodes/:episode/agent/session` | — | `200 AgentSessionPage` |
| `POST …/episodes/:episode/agent/messages` | `AgentMessage`: `{ text, references? }` | `202 HandedOver`, or `502 NotHandedOver` |
| `POST …/episodes/:episode/agent/stop` | — | `200 AgentStopAnswer`: `{ stopped }` |

(`…` is `/api/channels/:channel/series/:series`.)

- **Read.** `{ unit, agent, state, session, entries, earlier }`: the unit
  with its `level`; the agent (`backend`, `label`, and `unavailable`: why
  it cannot take a message or be stopped through the gateway and what to
  do instead, for a person to read, word for word the message of the 503
  below, or `null` when it can); `state` is `none` (no live
  session: never started, or ended), `idle` or `working`; `session` is the live session
  (`sessionId`, `createdAt`, `lastActiveAt`, and `runs`: the `model` and
  `effort` it runs as its backend last said them, `null` when not said,
  and `choice`, `held` when it runs the studio's latest choice, else
  `next-turn` or `next-session`) or `null`; the agent also says the
  studio's `choice`, `defaultModel` and `takesHold`, as `GET /` does; `entries` oldest
  first, the latest page by default. `?limit=` is 1 to 200 (50 by default),
  `?before=<id>` the page before, `?after=<id>` what came since (to catch up
  after a missed event); not both. `earlier` is the id to ask `before` with,
  `null` at the record's start. A page asked with `after` holds the oldest
  `limit` entries after it, so a full one may not be all: a client that
  receives `limit` entries asks again after the last one, until a page
  comes short.
- **Message.** `text` is not blank; each reference is a unit by its key
  (`{ "unit": "film/scene/_" }`) or a path inside the unit (`{ "path":
  "artifacts/cut.json" }`). The person's entry is recorded first, then the
  turn is handed to the unit's session (made if there is none) and the
  answer is `{ entry, handedOver: true }`. When the hand-over fails, a
  `turn-end` with `outcome: "failed"`, the reason, and `answers` (the
  entry's id) is recorded after the entry and the answer is `502 { entry,
  handedOver: false, failure }`. That `turn-end` ends no turn, even when
  it lands while one is in progress: it says the message it answers was
  not taken.
- **Stop.** Interrupts the turn in progress; `stopped` says whether there
  was one. The turn ends on the record as `stopped` when the agent's own
  end of it comes. A message sent as the turn before it ends may not be
  counted by the agent's end of that turn: between that end and the
  agent's first word of the next turn, the state reads `idle` and a stop
  stops nothing. What the agent says or does opens a turn again; a turn no
  message began (the agent's own) has a `turn-end` and no `turn-start`.
- **Refused:** `400 BAD_REQUEST` for a query or a body the schema does not
  take (with `details.problems`), recording nothing; `404 UNIT_NOT_FOUND`
  on all three for a unit that is not there; `503 AGENT_NOT_WIRED` for a
  message or a stop when the gateway cannot converse with its agent: no Pi
  or Codex it can drive was found, Codex is not logged in or could not be
  asked, or its configuration undoes the `pva` server (the read
  still answers, with `state: "none"`, the reason in `agent.unavailable`
  and what the record holds, and no process is started).

An entry has `id` (a ULID, increasing along the record) and `at`, and is
one of: `person` (`text`, `references`); `turn-start` (`origin`:
`message`, `review` or `request`; `answers`, the person's entry, when the
origin is a message); `agent` (`text`, `subagent`); `tool` (`name`,
`toolUseId`); `tool-end` (`toolUseId`, `failed`); `turn-end` (`outcome`:
`done`, `failed` or `stopped`; `costUsd`, `turnCostUsd` and `turns` when
they are known (never under Codex, which says no cost in money); `error` when it failed; `answers` when it is a message not
taken). `costUsd` is the backend's running total for the live session the
turn ran in (Claude's `total_cost_usd`, which the SDK keeps over the
session), not the turn's cost: `turnCostUsd` is that, the difference from
the total at the session's turn before. A client shows a turn's cost from
`turnCostUsd` and the session's from the latest `costUsd`, subtracting
nothing. `turnCostUsd` is to the billionth of a dollar, and when the agent
folded several messages into one turn it is that turn's cost for all of
them, not the first's alone. It is absent when it is not known: a resumed
session's first turn; a result that is a startup failure, or an error
whose total is zero (the SDK may zero such a total); a total that went
down (reset or zeroed); and the turn right after any of these, or after a
turn with no total. It is never worked out from an older total. Both are
estimates, not a bill.
A `turn-end` without `answers` ends the first turn open; one with
`answers` ends none (#217). A record written before `answers` was said
holds a message not taken as a failed `turn-end` without it, right after
the message with no `turn-start` between them. A tool's input and output are never
recorded. Each entry, once written, is published on the event stream's
`pi` channel as `session-entry`, with the unit's key as `episodeSlug` and
`{ entry }` as data. The record is not a file the studio lists or edits:
no listing of a unit's files offers it, and the `workspace` channel's
`file-changed` never names it.

The web studio's agent bar sends its message here. One whose answer was lost is
sent again as it was first sent, under its first key, whatever the page shows by
then; the same words meant for another file by now are that message, and the bar
says so: written once more, they are a message about it. The tab keeps it, a
reload included, until an answer comes. After `409 REQUEST_KEY_UNANSWERED` the
bar says that it is not known whether the agent has it, and after
`409 REQUEST_KEY_LET_GO` that the agent never had it; only "Send as a new
message" sends its words under another key. Two limits: another tab knows nothing
of it, and the same words written there are another message; and in a browser
whose storage for the page is full or off, a reload forgets it, so that its words
sent after one can reach the agent a second time.

`/api/intent`, `/api/ui/pending` and `/api/ui/respond` are mounted by no gateway: they
answer 404.

### This copy's person (authenticated)

A person is a public key, made from their operator key (ADR-0121), and what they
call themselves (ADR-0127). In `people.schema.json`, held with `validatePeople`.

| Route | Body | Answer |
|---|---|---|
| `GET /api/person` | — | `200 PersonHere` |
| `PUT /api/person` (operator only) | `PersonChange`: `{ name }`, 1 to 80 characters or `null` | `200 PersonHere` |

- `{ key, name, replaced, why? }`. `key` is who they are; `null` with `why`, a sentence
  to show, where none can be made: an operator key somebody set by hand, or a runtime
  that lacks what it needs. The studio then works as it did without one.
- **`replaced`** is `null`, or `{ at, decisions, more }`: the operator key is another
  than this studio had, and that many decisions of the library do not count with it.
  `more` says that there may be others: at most 500 units and 64 MB are read, when the
  gateway starts. It stays until they count again: `vpr person replace-key
  --old-key-file <file>` carries over what the key before shows, or a person decides
  again. The gateway says the same in its log.
- The same `PUT` with the gateway's token is refused `403 OPERATOR_REQUIRED`.
- A program that holds no operator key never names another chosen take than one that
  does: where a take was chosen by a receipt it cannot check, and that would change
  which take is the stage's, it names none (`selected: null`, with why in `refused`)
  and a claim of the stage is `blocked`, `reasonCode: "operator"`. Nothing ends that
  for such a program yet. The gateway holds the key, and answers which.
- In a channel that several people decide in, a stage's `review`, a take's `selected`
  and a waiting stage's `rejection` have `who`: `{ standing, permits, by?, name? }`. No
  channel can be shared yet.

### The agent's model and effort (authenticated)

The studio chooses one model and one effort level for the gateway's agent,
each optional; a session started from then on runs them (ADR-0078). Both
answers have a schema in `@studio/contracts`, `gateway-info.schema.json`.
The fields they add to `GET /` and to a unit's page are additive for a
client that ignores fields it does not know; a client generated earlier
that validates strictly (`AgentRun` and `LiveSession` are closed) must be
generated again.

| Route | Body | Answer |
|---|---|---|
| `GET /api/agent/models` | — | `200 AgentModels` |
| `PUT /api/agent/choice` (operator only) | `AgentChoiceBody`: `{ model, effort }` | `200 AgentChoiceAnswer` |

- **What it can run.** `{ backend, known, models, reason?, askedAt }`. Each
  model has its `id` (what a choice names), `label`, `description`,
  `resolvesTo` (the model an alias runs, when said), `isDefault`,
  `takesEffort`, its `efforts` (the levels it takes, lowest first) and its
  `defaultEffort` when said. The list comes from the backend itself and
  never starts a turn: Claude's `supportedModels()`, from a live session or
  from a query started without a message and closed once it answers; Pi's
  `get_available_models`, from a Pi started only for the question (a Pi
  with no provider's key lists none); Codex's `model/list`, from a live
  app-server or one started for it, without a login. So a read of this
  route can cost the start of a process, and under Claude one that reaches
  Anthropic's servers and writes Claude Code's own files in its home, logged in
  or not. The answer is kept ten minutes; a failure, or a list with no model,
  ten seconds. Each question is bounded (a live Claude
  session 10 s, a query started for it 30 s). When the backend cannot be
  asked, or does not answer in time, `known` is `false`, `models` is empty
  and `reason` says why.
- **Who chooses.** The operator: the request carries the operator key, as
  a decision does. The same request with the gateway's token, which the
  agent holds, is refused `403 OPERATOR_REQUIRED` before its body is read,
  and nothing changes: what the agent's model and effort cost is the
  person's to decide. The list is read with either.
- **Choose.** `model` and `effort` are each a name without blanks, or
  `null` for the default; both are given, so `{ "model": null, "effort":
  null }` clears the choice. The answer is `{ backend, choice, defaultModel,
  takesHold, checked, unchecked? }`. When the list is known, a model it
  does not name (by `id`, or by the model an alias `resolvesTo`) or a level
  the model does not take — the chosen model, else the default one — is
  refused. A clear asks for no list; a choice waits for it at most 20 s.
  When it is not known by then, or the default model is not in it, the
  choice is kept with `checked: false` and why in `unchecked`; the backend
  refuses what it cannot run when the session starts or at its next turn,
  and says so on the event stream as `pi-stderr`.
- **Where it is kept.** `agent-choice.json`, beside the operator key, or
  the file the gateway's `agentChoiceFile` names (never inside a library):
  `{ "choices": { "<backend>": { "model", "effort" } } }`, mode 0600,
  written whole and renamed. It survives a restart and holds no key. A
  choice in it the schema does not take is read as nothing chosen, and said
  once on the gateway's log by the file's path and the fields' names. The
  file's place is judged by its entry: a link inside a library is refused
  even when it leads outside.
- **When it takes hold.** A session started after the choice runs it. A
  live one takes it as `takesHold` says: `next-turn` (Claude, between turns
  by `setModel` and `applyFlagSettings`; Codex, on the next `turn/start`,
  not on a steer) or `next-session` (Pi, started with `--model` and
  `--thinking`, since its live commands write the operator's Pi settings).
  Never during a turn. A live session that cannot take it says
  `next-session`, never `held`: Claude refused `setModel` or
  `applyFlagSettings`, or did not answer within 10 s (the message behind
  it goes to the session as it is); a Codex thread started with a chosen
  model, whose own model Codex never said, is cleared at its next session.
- **Refused:** `400 BAD_REQUEST` for a body the schema does not take (with
  `details.problems`); `422 MODEL_NOT_OFFERED` and `422
  EFFORT_NOT_OFFERED`, each with a sentence naming what is offered;
  `503 AGENT_NOT_CHOOSABLE` on both routes when the gateway runs no agent
  or its model cannot be chosen, not `retryable`: it does not change by
  waiting. Each is `AgentChoiceError`, the gateway's one error (ADR-0079),
  with the request's correlation id (it said one of its own).

A unit's session page (below) names the same `choice`, `defaultModel` and
`takesHold` in its `agent`, and its live `session.runs` what that session
runs.

### The models there are (authenticated)

| Route | Query | Answer |
|---|---|---|
| `GET /api/models` | `channel`, `provider`, `input`, `output`, `role`, each optional, each once; `series` (with `channel` and `role`), `episode` (with `series`) | `200 ModelList`: `{ models, roles, unusable, choice? }` |

With `channel` and `role`, `choice` says which model would do that work in that unit
now (ADR-0096); `series` and `episode` name an episode, or a film's scene and shot, `_`
for the level itself. `binding` is the model and by which rule it was chosen (`unit`,
`pipeline`, `default`) and where that is said, or null with `refused` saying why;
`usable` and `why`, whether it can be used here (null: not asked); `wouldDo`, the other
models whose types fit; `tools`, each tool that asks for that work, whether a call that
names no model `uses` the choice (null when that depends on what else the call says: a
voice's name, an approval), and what it does with it, `said`. A unit that is not
there is `404 UNIT_NOT_FOUND`.

What `pva_list_models` answers, by the same function (ADR-0091): every model the
studio's packages declare, whoever runs it, with what it takes and makes, its
parameters as a JSON Schema, its price and where it runs. `provider` is `fal`,
`comfyui`, `codex`, `local`, `elevenlabs` or `atlas`; `input` and `output` are a
kind of medium (`text`, `image`, `video`, `audio`, `model3d`, `motion`, `splat`,
`posed-frames`, `word-timing`). `channel` is a channel's or a film's slug, and
adds its own ComfyUI workflows, which hide the library's and the built-in ones of
the same name. A workflow that cannot be used is in `unusable`, with why.

`roles` is every kind of work a tool asks a model for (ADR-0092), with the tools
that ask (`askedBy`), whatever the query was; each model has the ids of those its
types fit, and `role` narrows the models to those that fit one. That is a filter,
not advice: fitting types do not say that a model is good at the work.

No provider is asked: a model in the list may lack its key, its server or its
files. What a call costs is `pva_estimate_cost`'s to say. The answer and the
query are in `model-profile.schema.json`, held with `validateModelProfile`.
Refused: `400 BAD_REQUEST` for a query it does not take (with
`details.problems`), `404 CHANNEL_NOT_FOUND`.

### The archives a person can search (authenticated)

| Route | Answer |
|---|---|
| `GET /api/archives` | `200 ArchiveList`: `{ archives: [{ id, name, site, use, media, key, ready, why?, licences, licencePerItem, previews, search }] }` |

Every provider of media, then every provider of stills of films, as each declares itself
([ADR-0109](../../../docs/adr/0109-what-a-search-found-is-shown-by-the-engine.md)). `use` is
what its results are for: `material`, by their licence and the channel's policy, or
`reference-only`, never material of a cut. `key` is `{ name, set }`, as `GET /api/keys` says it, or
null when it needs none; `ready`, whether a search made now would ask it, and `why` not. `licences`
are the kinds its items can have, by the names a channel's settings use, and `licencePerItem`
whether each says its own. `search` is the tool that searches it and what it is asked `by`: each with
the tool's `param`, and `values` when it takes only those (a site's genres). The same for every
unit; no provider is asked. In `archives.schema.json`, held with `validateArchives`.

**What a search answers** is the `details` of a run ([below](#a-tool-the-operator-runs-authenticated))
of `pva_search_media` (`MediaSearch`) or `pva_search_reference_pictures` (`ReferenceSearch`), in the same
schema. `leftOut` of the first is `{ licence, size }`: how many are not among the candidates because the
policy does not allow their licence, and how many because they are too small. Each candidate and each
still has **`preview`**, its small picture:

- a path, `/library/.archive-previews/<name>`, signed or read as [a library
  file's](#the-librarys-files-get-librarypath-signed-address-or-token) is, or null when the archive gives none.
  `previewUrl` is the provider's own address, for nobody to draw;
- fetched from the provider when it is first asked for, at the provider's pace, and kept by the engine
  outside the library, 256 MiB and seven days at most. film-grab.com gives one a second;
- a PNG, a JPEG, a GIF or a WebP, with the type its bytes have and `nosniff`; an SVG comes as a PNG of it.

Refused (`PreviewRefusal`), once the credential is good: `404 PREVIEW_NOT_KNOWN` when no search since the
gateway started named it, or 20,000 previews were named since: search again; `502 PREVIEW_UNAVAILABLE`, with
`retryable` unless the site has it no more; `502 PREVIEW_HOST_REFUSED`, `502 PREVIEW_TOO_LARGE` (over 8 MiB)
and `502 PREVIEW_NOT_A_PICTURE`. Of a preview that is an SVG and was not drawn, `details.reason` is why, one of
`PreviewReason`: `too-slow` and `too-busy` are of the moment, and come as `PREVIEW_UNAVAILABLE`, `retryable`;
`not-started` and `no-bound` are this installation's fault, `502 PREVIEW_DRAWING_UNAVAILABLE`: no SVG is shown until it
is mended; the others are the picture's. The search's result is whole without it. A still's is waited for 5 seconds, any other's 15.

A run keeps a mebibyte of `details`: past it they are null, the previews with them, and the run's `cut` says so. 60
candidates are within it whatever the archives, and several hundred of most: ask fewer archives at once, or a smaller
`limit`, to have more.

### Characters, casts and places (authenticated)

| Route | Answer |
|---|---|
| `GET {level}/characters` | `200 CharacterList`: `{ at, characters, problems, limits }` |
| `POST {level}/characters` | `201 CharacterChanged`: `{ character, problems, limits }`; the operator's key |
| `PATCH {level}/characters/:id` | `200 CharacterChanged`; the operator's key |
| `POST {level}/characters/:id/copy` | `201 CharacterChanged`, of a series or a scene; the operator's key |
| `GET {level}/cast` | `200 CastRead`: `{ at, path, exists, revision, roles, problems, limits }` |
| `PUT {level}/cast/:role` | `200 CastRoleChanged`: `{ at, path, revision, role }`; the operator's key |
| `DELETE {level}/cast/:role?expectedRevision=…` | `200 CastRoleChanged`, its `role` null; the operator's key |
| `GET /api/films/:film/places` | `200 PlaceList`: `{ at, places, problems, limits }` |

`{level}` is `/api/channels/:channel` (a channel or a film) or that with `/series/:series` (a
series, or a film's scene). Read by a person's credential and the agent's alike (ADR-0120), and changed by a person's (ADR-0129, ADR-0134);
in `character-answers.schema.json`, held with `validateCharacterAnswer`.

**Characters**: the level's own, then those of the level above that none of its own hides: a series
sees its channel's, a scene its film's. One that takes the place of another says which in `hides`;
the two are never merged. `state` is `usable`, `broken` (its record cannot be used, and a casting
passes it over) or `not-read`. Each has its `forms`, each form its `releases`, and each release what
its folder holds: the `entry` to open, a `preview` picture, `clips`, `sheets`, `face`, and in
`record` what its `form.json` says. Every path is relative to the `at` of its character:
`GET {that level}/file/<path>` serves it. `revision` is the state its `character.yaml` was read at, null when it was
not opened, and `likeness` the real person it is drawn from, with what permits it.

**A character, made by a person** (`CharacterCreation`): `{ id, name, summary?, nature?, voice?, likeness?, tags?,
identity?, backstory?, performance? }`. It is the level's own, a draft with no form, and the last three are its texts. An id
that is taken is `409 character-exists`, whatever is there; an id of the level above's is not taken, and hides that one, as
`hides` in the answer says. **And changed** (`CharacterChange`): `{ name?, summary?, nature?, status?, voice?, likeness?, tags?,
defaultForm?, form?, expectedRevision }`. What is left out stays, and null takes away. `form` is `{ id, title?, description?,
current? }`, of a form it has; `current` is the release that a new casting takes, and the roles that are cast keep theirs, as
they do when it is `retired`. A `likeness` is sent whole. `expectedRevision` is the `revision` read, and the answer has the next one.
Its texts are files, `{level}/file/characters/<id>/character.md`. A character of the level above is changed there: here it is `404
no-character`, which says so. What is replaced is kept: `{level}/revisions?path=characters/<id>/character.yaml` lists it,
`{level}/revisions/restore` puts it back, and the change is a line of the level's journal; a making is one step, undone whole at the
address of what has the journal: `{level}/generations/undo` of a channel or a series, `{unit}/generations/undo` of a film (`…/series/_/episodes/_`) or a scene (`…/series/:scene/episodes/_`). The agent
has its tools, `pva_create_character` and `pva_update_character`, and its credential is refused here and, for `character.yaml`, by the file routes, which also keep it from moving or deleting the
folder of a character.

**A series' own copy of its channel's character** (`CharacterCopy`), or a scene's of its film's: `{ expectedRevision }`, the
`revision` of the one above as it was read. The record, the files it names and its releases are copied whole, and the answer is the copy, with the
other in `hides`. The level sees the copy from then on, and later changes of the other do not arrive. A role that holds it by its id keeps the
release it pinned. Never over anything: `409 character-exists`. It is one step of the level's journal, whose line of `character.yaml` has
`copiedFrom`. It takes the space of the releases again where the disk cannot share it, and one of over 2 GiB, texts and releases together, is refused.
A channel and a film have no level above them: `400 BAD_REQUEST`.

**A rig or a model of a unit, published as a form** of a character is a run of `pva_release_model` at the unit (`POST
{unit}/tool-runs`), whose `character` is an id alone: `owner/id` is `400 BAD_PARAMS`. Its files are lines of the journal of the level
whose the character is, and it is undone there. Asked for again as it was, it answers the release there is.

**A cast**: each role with what it pins and its `state`: `ready`, `behind`, `on-paper`, `unpinned`
or `broken` as `pva_cast` says them, with the released files read again and compared; or
`not-checked`, when that could not be told, with why in `reason`: it is not to be shown as ready.
`castAt` is the level whose `cast.yaml` gives the role. A film's scene has its own roles, then those
of the film that it does not cast itself: the ones a shot there is filmed with. `exists` is whether
the level has a `cast.yaml` of its own: `false` is a series or a film that has cast nobody, or a scene
that has the film's cast as it is. While a scene's own cannot be read, none of the film's is given: which
the scene casts anew is not known. A level whose name the tools refuse has no role, and a problem `name`.
`revision` is the state the level's own `cast.yaml` was read at, null when there is none or it could not be opened.

**A role, cast by a person** (`CastRoleChange`): `{ character, form?, release?, name?, standing?, voice?,
note?, expectedRevision }`. The role is made, or cast again where it is in the cast. `character` is an id
as the level sees it, or `owner/id` with the level or the one above it as the owner. Another owner's character is taken for the
role that holds it, so a role read can be sent back in another release, and is else `400 other-owner`. Left out, `form` is the character's default and `release` the
form's current one; a release named is pinned whether it is later or earlier, which is how a role goes to
v2 and back. A name, a standing, a voice or a note left out stays as it was, and an empty name, voice or
note is taken away. `expectedRevision` is the `revision` read, null for no `cast.yaml`; the answer has
the next one. The other roles are not touched. At a film's scene it is the scene's own cast that changes: a role
it shows of the film's is given anew for the scene alone, from the film's name, standing, voice and note, with a `revision` that is
null while the scene has no `cast.yaml`. There a bare id is the scene's own character when it has one of that id, as `found` in the
answer says; `owner/id` names the film's. And
`DELETE` of one is `404 no-role`, saying that it is the film's. What is replaced is kept: `{level}/revisions?path=cast.yaml`
lists it, `{level}/revisions/restore` puts it back, and the change is a line of the level's journal. The agent casts with its tool,
`pva_cast`, and its credential is refused here and, for `cast.yaml`, by the file routes.

**Places**: a film's, each with its text (`locations/<name>.md`) and its `sets`, each with its
pictures, posed files, splats, meshes, views with their stills and plate, licence, and the steps
that are `pending`.

**What is not read is said.** No link is followed below the level's folder, nothing that is no
regular file is opened, and a `form.json` or a `set.json` over 512 KB, a `character.yaml` or a `cast.yaml` over
256 KB, is not parsed: each is a problem
`{ code, at, path, message }` on its entry, or beside the list: 20 an entry, 500 an answer. A role
behind a link is `not-checked`, though the agent's tools follow the link and use what it leads to.
`too-costly` is a YAML record that took over 5 seconds, or more memory than it is given, to read;
`not-read` one whose turn did not come while the engine read others'; `too-large` also one that says
over 1 MB with its aliases written out, or whose merges copy as much. A `too-costly` one is tried
again after a minute, and until then answered as it was: its `message` says in how many seconds to
ask again. One that could not be read otherwise is tried at every ask. The agent's tools have none of these limits, but that they too read no
`cast.yaml` over 256 KB: such a record is to be shown as not known here, and not as one that cannot be used.

**Ceilings.** An answer has at most 500 characters, 500 places and 200 roles; 50 forms of a
character, 100 releases of a form, 50 sets of a place, 50 views of a set and 500 stills of a view;
of a record, 100 clips, 200 pictures, 500 posed files, 50 meshes, 10 splats. It looks at 20,000
files, lists 10,000 names of a folder and 40,000 in all, reads 4 MiB of records, for 10 seconds
those in YAML (5 for one) and waits 10 for their turns, compares 2 GiB of released files, and is itself about 4 MiB. One that was
reached is in `limits`: `{ what, most, left, at, path }`, how many were left out, when that is
known, and the first place where. There is no paging.

Refused: `404 CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND` or `SCENE_NOT_FOUND`; `404 no-cast` for the
cast of a channel; `404 not-a-film` for the places of one. A change of a role (`CastRefusal`), with nothing
written: `400 BAD_REQUEST`, `bad-slug` and `other-owner`; `403 OPERATOR_REQUIRED`; `404 no-role` for one to take out that is not
there; `409 CONFLICT` when the cast moved on, with `details.currentRevision`, and `FILE_BUSY`; `422
no-character`, `no-form`, `form-needed` (several forms and no default) and `no-release`; `422 invalid-cast` for a
`cast.yaml` that is not one; `422 too-large` for a cast that would be over 256 KB, or whose metadata cannot be written out; `422 not-read` for a `cast.yaml` or a character that is a link, or a record
that could not be read, or a `cast.yaml` with a byte that is not UTF-8, with why in `details.problem`. A character made or changed
(`CharacterRefusal`), with nothing written: `400 BAD_REQUEST` and `bad-slug`; `403 OPERATOR_REQUIRED`; `404 no-character`; `413 PAYLOAD_TOO_LARGE`; `409
character-exists`, `CONFLICT` with `details.currentRevision`, and `FILE_BUSY`; `422 no-form`; `422 invalid-character` for a
`character.yaml` that is not one, and for a change that would make it so, a release or a form it has not among them; `422 release-changed` for a copy with a release whose files are not what was released, or not there; `422 other-disk` for a copy where `characters` is on another disk than its level; `409 ENGINE_FOLDER` where a folder the engine keeps its work in is a link or a file; `422 too-large`,
`link` and `not-read`, as for a cast.

### Places of a channel and of a series (authenticated)

| Route | Answer |
|---|---|
| `GET {level}/places` | `200 LevelPlaces`: `{ at, places, missing, problems, limits }` |
| `POST {level}/places` | `201 PlaceChanged`: `{ place, limits }`; the operator's key |
| `PATCH {level}/places/:place` | `200 PlaceChanged`: `{ place, limits }`; the operator's key |

`{level}` is `/api/channels/:channel` or that with `/series/:series`, of a channel: a film's places are
`GET /api/films/:film/places`, and here a film is `404 a-film`
([ADR-0133](../../../docs/adr/0133-a-channel-and-a-series-have-places-of-their-own.md)). Read by either credential, changed by a
person's; in `place-answers.schema.json`, held with `validatePlaceAnswer`.

**A place** is `{ id, at, path, state, revision, name, text, pictures, tags, createdAt, hides, instead, sets, usedIn, problems }`. A series sees its
own places and then its channel's; one of its own takes the whole place of its channel's of the same id, which `hides` names, and
the two are never merged. `state` is `usable`; `broken`, when its record is not one: it is passed over, and `instead` names the place that is
used while it is; or `not-read`, for a link or a record past a ceiling: which of the two is used is then not known, and is to be shown so. `path` and each
picture's `file.path` are relative to the place's `at`: `GET {that level}/file/<path>` serves them. A picture that is not there has `there: false`.
`usedIn` are the episodes of the level asked, `{ series, episode }`, that name the place in their record (`places`, by `PUT …/episodes/:episode/manifest`), as each
one's series sees the id. An id that episodes name and no place that can be used has is in `missing`, `{ id, namedIn }`: it fails nothing.

**Its 3D sets** (`sets`, [ADR-0137](../../../docs/adr/0137-the-3d-sets-of-a-channels-and-a-series-places.md)) are each `{ set, askedBy, job }`. `set` is a
`PlaceSet`, as a film's place has them, with its paths from the folder of the place's `at`. `askedBy` is the episode that began it,
`{ series, episode }`, or null when its record does not say. `job` is what it has under way at the provider, or null: `{ step, askedBy, startedAt, heard }`. A set has
one job at a time, and the episode in `askedBy` collects it, by asking for the step again; `heard: false` when the provider's answer
was not. A set whose first job is under way has no folder yet: it is said with its `set` `not-read` and that step in `pending`. A set is made by the agent's tools, or by a person with `POST {episode}/tool-runs` (`pva_location_set` and the three after it): the episode of the address
pays. The sets of a place that is `not-read` are not said.

**When a series' own place is taken away** (its folder or its `location.yaml`, by the file routes), the series sees its channel's of the same id
again, and the answer says so by its `at`: nothing of the channel's was lost while it was hidden. A `location.yaml` deleted by itself is
among the versions kept, and `{level}/revisions/restore` brings the series' own back; a folder deleted whole is not kept.

**Made** (`PlaceCreation`): `{ id, name, text?, pictures?, tags? }`. Never over one that is there, whatever its record holds: `409 place-exists`.
**Changed** (`PlaceChange`): `{ name?, text?, pictures?, tags?, expectedRevision }`; what is not named stays, `pictures` and `tags` are given
whole, null takes a thing away. `expectedRevision` is the `revision` read; the answer has the next one. Only the level's own: at a series, its
channel's is `404 no-place`, with that said. To have a series' own, make one of the same id there. A picture is a file of the place's folder,
`{ path, note? }` with the path from `locations/{id}/`: put it there with `{level}/upload` or `{level}/files`.

What is replaced is kept: `{level}/revisions?path=locations/{id}/location.yaml` lists it, `{level}/revisions/restore` puts it back, and each
change is a line of the level's journal, with its undo. The agent has its tools (`pva_create_place`, `pva_update_place`): its credential is refused here and, for
`location.yaml`, by the file routes, `403 operator`.

What is not read is said, and the ceilings are those of [characters, casts and places](#characters-casts-and-places-authenticated): 500 places, and
the files, bytes and problems of one answer. One that is reached is in `limits`, also when a place was made or changed: the change is whole, and its `usedIn` may not be; an episode's record over 512 KB, or that is a link, is not read, and is a problem beside the list.

Refused (`PlaceRefusal`), with nothing written: `400 BAD_REQUEST` for a body or an id that does not hold; `403 OPERATOR_REQUIRED`; `404
CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`, `a-film`, `no-place`; `409 place-exists`, `CONFLICT` with `details.currentRevision` when the place moved on, `FILE_BUSY`;
`422 invalid-place` for a `location.yaml` that is not one, left as it is, and `not-read` for one that is a link, is in one, or could not
be read, or where a file is in the place of `locations/` or of the place's folder, with why in `details.problem`.

### What a level's research holds (authenticated)

| Route | Answer |
|---|---|
| `GET {level}/research/sources` | `200 ResearchSources`: `{ sources, problems }` |
| `GET {level}/research/references` | `200 ResearchReferences`: `{ references, unrecorded, problems }` |

`{level}` is `/api/channels/:channel`, with `/series/:series`, with
`/episodes/:episode`; a film, a scene and a shot by the same three. What informs a
production and does not end up in it (ADR-0095): the answer has the level's own
records, then those of the levels above it, the nearest of each id. Each says the
level that holds it (`at`), its `path` there and its `revision`, by which that
level's file routes change or delete it. `unrecorded` are the pictures of
`references/` with no record; `problems`, the records that cannot be read and those
a nearer one hides. A reference's picture is `reference.file.path`, relative to
`at`. In `research.schema.json`, held with `validateResearch`.

A record is made by a run of `pva_add_research_source` or
`pva_save_reference_picture`; what a text cites is a run of `pva_citations`, which
only reads. A picture whose `use` is `reference-only` is refused as material: footage
and a cut answer `409 reference-only` with the sentence to show.
A picture's record says whether it may be used, so only a person changes one: with the
agent's credential every file route refuses it, `403 operator`, alone or in a folder.
Refused: `404 CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND` or the unit's own code,
`400 BAD_REQUEST` for a shot named without its scene.

### The sections of an episode

[ADR-0117](../../../docs/adr/0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own.md).
Each section of an episode's timeline can be rendered alone, to
`output/sections/<section>.mp4`. Laid end to end they are the episode, frame for
frame, with no sound.

| Route | Body | Answer |
|---|---|---|
| `GET {unit}/sections` | — | `200 EpisodeSections` (`episode-sections.schema.json`), to either credential: each part of the episode in order, with its place and length in frames, its `state` (`current`, `stale`, `failed`, `missing`), whether one is being made now (`rendering`), why it is not current (`reasons`, a code and a sentence), and its `file`, whose `path` is what a clip of a cut cites. Frames in no section are the parts `before-<id>` and `after-<id>`; a timeline with no sections is one part, `whole`. `ownSound` names the items whose kit plays a sound, which is in no file. `leftOver`, the files of sections the episode no longer has. While the episode cannot be compiled, `problems` says why and nothing is `current`. `404 UNIT_NOT_FOUND`; `409 NOT_AN_EPISODE` for a film's unit |

A person renders them by running `pva_render_sections` (`{ sections?, force? }`)
with `POST {unit}/tool-runs`: those named, or every one that is not current. It
draws on the gateway's machine, at no cost. The file is the
episode's as any other, in its history: one changed or put back by hand is told
by its bytes, and is current only when they are what would be drawn. What each
was made from is recorded in `.cut/sections/`, where no route of files writes
(`403 ENGINE_RECORD`, `record: "sections"`). In an episode that no engine which keeps
them so has rendered yet, they are not believed: a file is `stale`, for `record`. A person frees the files, and not the records, with the unit's
space (`sections: true`): those whose bytes a record names. Which of them a clip
of the episode's cut cites is said: here by `citedByCut` on each section and each
of `leftOver` (true while its file is not there, too), and in a `UnitSpace` and a `SpaceFreed`, a dry
run's included, by `sections.citedByCut`, how many, and `sections.cited`, their
episodes and paths. **Freeing space keeps those**, at the episode, its series and its
channel, and says them in `sections.kept`: `files`, `bytes` and `each`, `{ unit, path,
why }`, `why` being `cited`. Where the cut is there and cannot be read, `citedByCut` is
null, the episode is in `sections.unread`, and all its sections are kept, `why`
`unread`. A person has those go too with `citedSections: true` beside `sections: true`:
a clip whose section went has no picture until it is rendered again. One put there by
hand, or written over since, stays, and is among the answer's `strays`. A
section whose id no file can be named after (longer than 128 characters, or
another's) has the reason `name`, and is not rendered.

`sections.changed` (`unit`, `sections`: `id`, `state`, `rendering`) says on the
stream those that are no longer as they were last said, whether a render or a
changed file did it; `state` is null for a section the episode no longer has.
Nothing is said of an episode none of whose sections was ever rendered, nor of
what changes in the series' templates or the channel's kits until a file of the
episode does: ask the route when the episode is opened.

### The space a unit takes (authenticated)

What the engine keeps of a unit beside its files, and freeing it by a person's
hand ([ADR-0094](../../../docs/adr/0094-a-person-frees-the-space-of-what-is-kept.md)). Every answer, the
body and the refusal have a schema in `@studio/contracts`, `unit-space.schema.json`,
held with `validateUnitSpace`. `{unit}` is
`/api/channels/:channel/series/:series/episodes/:episode`; a film is with its scenes
and their shots, a scene with its shots. `{unit}` is also a series' address or a
channel's (`/api/channels/:channel/series/:series`, `/api/channels/:channel`): its own
files, `level` `series` or `channel`, with everything below it, and the line of what is
freed is in its own journal.

| Route | Body | Answer |
|---|---|---|
| `GET {unit}/space` | — | `200 UnitSpace`: the kept versions, file by file and the largest first; the previews; the media index (the channel's or the film's, one for all its units); the proxies of the files (`proxies`, the channel's or the film's too, kept by a file's bytes: ADR-0111; `halfMade`, those being made or left by a gateway that was killed); what is measured of the same files, their posters, sheets and drawings of sound (`mediaMeasures`, with its own `halfMade`); the cuts that the units' cuts replaced (`cutHistory`, ADR-0112: what an undo puts back, never freed); the files the episode's sections were rendered to, with their records (`sections`, ADR-0117); the records of the agent's turns; what tools could not put in place. Each with its bytes and `again`: whether it can be made again, how, and what that costs. `bytes` is their total and not all there is: `notMeasured` says what it leaves out (the pieces of a cut, a channel's own files' versions, other caches), to be shown with it |
| `POST {unit}/space/free` | `SpaceFreeRequest`: `{ dryRun, olderThanDays?, keepLast?, keptVersions?, previews?, mediaIndex?, proxies?, mediaMeasures?, sections?, citedSections? }` | `200 SpaceFreed`. With `dryRun: true`, what the same request would drop, file by file, and nothing changes. With `false`, **operator only**, the drop, which cannot be undone |

Versions replaced more than `olderThanDays` days ago go (30 by default, 1 at least),
never the last `keepLast` of a file (5, 1 at least), nor one a file holds now or a
record still points at: `spared` says how many stay, and why. `previews: true` and
`mediaIndex: true` drop those whole; `proxies: true` drops every proxy of the channel's or
the film's files, and `mediaMeasures: true` what is measured of them (posters, sheets, the
drawings of sounds), each made again when it is next asked for. `sections: true` drops the
files of the episodes' sections, but for those a cut cites; `citedSections: true` those too. A file being changed at that moment is left, and
is in `skipped`. The journal of the unit asked has one line, `space-freed`; `journaled`
is false when nothing went, or when the line could not be written, and it is then written
at the gateway's next start or the next run. Refused: `400 BAD_REQUEST` with
`details.problems`; `403 OPERATOR_REQUIRED` for a drop with the gateway's token;
`404 UNIT_NOT_FOUND`; `409 FILE_BUSY` (retryable) while space of the same channel or film is
being freed; `409 ENGINE_FOLDER`; `409 RECORD_UNREADABLE` when a record that may point at a
kept version cannot be read, with `details.record`, its path in the library, and
`details.records`, every one that is so for the same reason: a
link to what is not there (a disk that is off), to a folder the library is in, or out of
the library to more than 100,000 folders and records or to a record of more than 64 MiB; a
manifest that does not parse. `409 UNIT_ELSEWHERE`, with `details.unit`, when the unit asked is a
link out of the library, or a link of another channel (`details.link`) leaves the library and leads back to it; `409
LINK_NOT_TOLD`, with both, when it could not be told whether one does, or when a disk did not answer
in 10 seconds (at once while it is known not to), and the message says why and
what can be done. A drop that ended so after something went has `details.freed`: `count` versions,
`others` (previews and the index's files), `journaled`, and `removing`, the path of what was asked to
go and is not confirmed, which may still go; the journal's line has it as `unconfirmed`. A dry run ends when its client goes away; a drop does not. One below a film that is asked is left, and is in `skipped`. A file whose
unit is a link has its real `folder`, which can be another channel's.
A file in the engine's folders that the engine did not name is counted in nothing and
left: both answers name it, in `strays`. The read is fit for a panel that opens, not to be
polled.

### A tool the operator runs (authenticated)

From a client the operator does what the agent does, by the same tools: the
gateway calls the `execute` the agent calls (ADR-0085), in its own process, or
in another for a tool that would keep it from answering (ADR-0093).
Every answer, the body and the refusal have a schema in `@studio/contracts`,
`tool-runs.schema.json`, held with `validateToolRuns`. `{unit}` is
`/api/channels/:channel/series/:series/episodes/:episode`: an episode, or a
film's unit as `<film>/<scene>/<shot>` with `_` for a level itself.

| Route | Body | Answer |
|---|---|---|
| `GET /api/tools` | — | `200 RunnableTools`: `{ tools: [{ name, label, description, parameters, kind, readOnly, units, several }] }`; `several` is `{ param, most }` for a tool that can make several results of an asset in one run (ADR-0106), else null |
| `POST {unit}/tool-runs` (operator only) | `ToolRunRequest`: `{ tool, params? }` | `202 ToolRun`, started; `200 ToolRun`, ended, for a `readOnly` tool |
| `GET {unit}/tool-runs` | — | `200 ToolRuns`: `{ runs }`, latest first |
| `GET {unit}/tool-runs/:run` | — | `200 ToolRun` |
| `DELETE {unit}/tool-runs/:run` (operator only) | — | `202 ToolRun`, asked to stop |

- **Which tools.** Those that make or transform a media file in one unit, the
  research ones (an archive's file fetched, a source started, footage brought
  in and noted…), and the read-only ones that offer their choices (voices,
  workflows, what is ready, styles, the budget…): one list, with why each is
  in it, and why some that would belong are not yet (`LEFT_OUT`), in
  `studio/agent/mcp/operator-tools.ts`. `kind` is `image`, `video`, `voice`,
  `music`, `sound`, `model3d`, `edit`, `research` or `read`; `parameters` is the tool's own
  JSON Schema; `units` where it works: `episode`, `film` (its scenes and shots too), or both. The first request that needs the tools loads them, which takes
  some seconds.
- **The unit is the address's.** The parameters that name it (`channel`,
  `series`, `episode`; `film`, `scene`, `shot`; `project`) are filled from it:
  a form leaves them out, and `source` with them. Sent, they must name the
  same unit. A film's tool is run on a film's unit, and one that works on the
  film itself (a location's set) at `<film>/_/_`, or at an episode, for a set of a
  place its series sees: that episode asks for it, and pays (ADR-0137); one made for a series'
  episode (`pva_compose_video`, `pva_layout_sheet`,
  `pva_compose_multitrack_video`, `pva_extend_episode`) is refused on a film's
  unit. The rest is held to the tool's schema, and a parameter it does not
  have, or another unit named below the top, at any depth, is refused, not
  dropped.
  Any name may be in what a tool hands on as data: `pva_comfyui_run`'s
  `inputs` (each `batch` run's too), `pva_edit_audio`'s `recipe`,
  `pva_synthesize_speech`'s `voiceSettings`, `pva_retarget_clip`'s `map`.
- **What it would cost, first.** `pva_estimate_cost` (`{ tool, params? }`)
  only reads, and answers at once with a `CostEstimate` in
  `result.details`. Its `params` are the other tool's, held as that tool's
  run would be: the unit is filled in from the address, and another unit or a
  parameter that tool does not have is refused (`$.params.episode`). What is
  missing is let through, and a value the tool would not take is the answer
  `would-be-refused`. `tool` is one `GET /api/tools` lists; any other is
  `400 BAD_PARAMS` at `$.tool`. It reserves nothing: the unit's journal gets
  the run's own `tool-run` line and no other.
- **The jobs of a 3D set** (ADR-0138) are seen and closed with `pva_location_sets`, at `<film>/_/_`, or at an episode, for the places its series sees. It is not
  `readOnly`: the answer is `202`, and the run is read again. `result.details.sets` are `{ location, set, of?, record, jobs, unread }`. A job is `{ step, startedAt, askedBy, isYours, operationId, neverSent, price, provider }`: `askedBy` the film, or the episode at which it
  is closed; `isYours` whether that is the unit asked; `price` as the engine has it (`usd`, and `priced: false` when none is known); `provider` is `{ state, done, askedAt, problem }`, asked as the list was made, or null when it was not (no key, or the provider was not heard to have the job). `unread` are `{ step, why }`: what
  cannot be read of its jobs. `params.cancel` is `{ location, set, step }` to stop a job; with `giveUp: true` it is closed on the person's word and the provider is not asked; `{ location, set, free: true }`, a person's alone, lets a set go whose job cannot be read. What was spent stays spent. A refusal ends the run `failed`, with why.
- **A run**: `{ id, unit, tool, kind, readOnly, origin, params, state,
  startedAt, endedAt, cancelRequestedAt, updates, updatesDropped, cut,
  result, error, reserved, settled }`. `params` as sent; `reserved` and `settled`
  what it put aside and what it cost, by its ledger, once it ended (null while it
  runs, and when it has nothing there or it is not known); `updates` what the tool said so far (the latest
  500); `result` its `content` and `details` as it gave them; `error` why it
  did not complete. A path of the library in what a tool says is from the
  library's top. `cut` names what was too large to keep whole: `updates`,
  `content` (a mebibyte), `details` (a mebibyte, then null).
- **Its end.** `completed`, `failed` or `cancelled`. A `DELETE` tells the tool
  by its signal, and the run is `running` until the tool has stopped: it is
  `cancelled` when it ended because of that, `completed` when it gave its
  result all the same, `failed` when it broke for another reason.
  `cancelRequestedAt` says a stop had been asked, whatever came of it. A run
  is `running` until its line is in the journal: one that reads as ended has it.
- **In a process of its own**: `pva_synthesize_sound`, `pva_music_render`,
  `pva_stitch_video_clips` and `pva_render_graphics`. The run is the same to a
  client, but takes some seconds more to begin. Two such runs work at once: the
  next is `running` and says in its `updates` that it waits. A `DELETE` ends it
  in 3 s at most, 8 when it is putting files in place, with every program it
  started, and it is `cancelled`. One whose process died is `failed`, and
  `error` says how.
- **On the event stream**, channel `pipeline`: `tool-run.started`,
  `tool-run.progress` (at most four a second), then `tool-run.completed` or
  `tool-run.failed` (`state` `failed` or `cancelled`, and
  `cancelRequestedAt`). None carries the
  parameters or the result: read the run.
- **In the journal.** Each run that ends, a read-only one's too, appends one
  `tool-run` line to its unit's journal: `tool`, `origin`, `outcome`,
  `correlationId` (the run's id), `params` as sent, `files` (how many it
  changed), `error` when it did not complete and `partial` (those it had
  changed all the same), `recovered` and `lost` (what it made and could not
  put there), `assets` (what it was asked to make, and the version of the
  prompt of each), `cancelRequestedAt` when a stop had been asked. It has no `undo`:
  the lines of the files it made, which carry the same id (the event's own
  `correlationId` on both), have theirs. What the tool spends is on the unit's ledger with
  the actor `human`. The agent's call of a tool that makes files leaves the same
  line, `origin` `agent` (ADR-0105). A run that generates an asset has a line when it
  starts too, `tool-run-started`, before the `202`. A text over 16 KiB, or what is
  over 64 KiB together, is not in `params`: `left` says its place, length and hash, and the
  file of the unit that has it (`path`), written as the run starts. A read-only tool's line has all of them.
- **Waiting for a person.** `waitsFor` is `cost-approval` on a run that made nothing because
  what a rented machine may cost is to be approved first: here, on its line and in the
  listing of generations alike. Read it, not the state (`completed` here, `failed` in the
  journal) nor the words. Absent from any other run.
- **In memory.** The gateway holds the runs, the latest 200 that ended and,
  apart, the latest 20 of read-only tools; a restart forgets them.
- **Refused** (`ToolRunRefusal`): `403 OPERATOR_REQUIRED` with the gateway's
  token, which the agent holds; `404 UNIT_NOT_FOUND`; `400 BAD_REQUEST`;
  `404 TOOL_NOT_RUNNABLE` for a tool `GET /api/tools` does not list;
  `400 UNIT_MISMATCH` and `400 BAD_PARAMS`, with `details.problems`;
  `409 TOOL_RUNNING` while a run on the unit makes the same asset, whatever its
  tool, or, of a tool that names none (a cut's render), while it runs on the unit at all, `details.run` its
  id, `retryable` (never for a read-only tool, which may run several times at
  once); `409 TOO_MANY_RUNS` while 4 runs of the tool are at work on the unit for
  other assets, `details.runs` their ids, `retryable`: what they put aside is
  asked of the budget one at a time, so together they never pass it; `404 RUN_NOT_FOUND`; `409 RUN_ENDED` for a stop;
  `503 TOOLS_UNAVAILABLE` when the tools could not be loaded (the log says
  why); `503 GATEWAY_NOT_READY` while the gateway stops.

What is not checked: whether the agent works on the same unit, a claim, a
lease or a stage. The tools check none when the agent calls them.

### How a unit's assets were made (authenticated)

`GET {unit}/generations` answers each time an asset of the unit was made, or
asked for, newest first, by a person and by the agent alike (ADR-0105). Its
query, answer and refusal have a schema in `@studio/contracts`,
`generations.schema.json`, held with `validateGenerations`. It is read from the
journal, the records and the kept versions, so it is the same after a restart.

| Query | |
|---|---|
| `asset` | only this asset's: its path in the unit with no extension, `assets/images/s1` |
| `kind` | only assets of this kind: `image`, `video`, `voice`, `music`, `sound`, `model3d`, `unknown` |
| `limit` | 1 to 100, 20 by default; a page may hold fewer, or none, and have more after it |
| `before` | what `earlier` named, for the page after |

- **A generation**: `run`, `asset`, `kind`, `tool`, `by` (`human` or `agent`),
  `at`, `endedAt`, `state` (`running`, `completed`, `failed`, `cancelled`, or
  `unknown`: it began, whoever ran it is gone with no word, and no line of the journal says
  that the asset was put in place whole), `afterStop`, `error`,
  `prompt` (`text`; `path` and `textRevision`, the file and the version of it
  that is that text; `revision`, when this run wrote it; `keptId` when the file holds another
  now), `params`, `seed`,
  `references`, `binding`, `reserved` and `settled` with `spendOf` (`asset`, or
  `run` when several assets were paid for together), and `results`. A run that makes
  several assets has one for each, with its own state, reason and cost.
- **Order and pages.** By when each began, and one keeps its place when it ends.
  Go on while `earlier` is not null, however few a page holds: it ends once it has
  looked at 3,000 lines of the journal, or holds half a mebibyte.
- **A long text** (over 16 KiB) is not in the answer: `textLeftOut` and `textBytes` say it,
  and it is read at `path`, in the file or as `GET {unit}/revisions?path=&id=<keptId>`.
  `paramsLeftOut` says the same of any other parameter: `at` (`$.instruct`), `bytes`, `path`, `keptId`.
- **A result** is a file: `path`, `revision`, `inPlace` when the file holds those
  bytes now, else `keptId`, which `GET {unit}/revisions?path=&id=` answers them by;
  `available: false` when neither has them (a person freed the space); `address`, where they are
  played or shown from, with ranges, signed as any `/library/` address is; and the
  `record` beside it, said the same way. It has its number in the run, `result`, its `seed`, what was
  `reserved` and `settled` for it, and `choosable`: whether it can be put in place.
- **After the gateway stopped with no time to end a run**, that run reads `running` until its name's lease is over (30 s at
  most), then `unknown`; or `completed`, where the journal says that the asset's file was put in place with its record, or that the step was finished, and nothing of the run is `unfinished`: `afterStop` then says by whom (`by`, null when no line does) and how many results had been `asked`, `endedAt` when, and
  `settled` stays null while what was put aside is open. It is not a lost one to make again; that the file was taken away by hand since is told by its result's `inPlace`, not by `state`. Meanwhile `{unit}/tool-runs` does not have it, a new run of the asset is taken (`202`), and
  choosing a result of the asset is refused, `409 TOOL_RUNNING`, `retryable`.
- **Several results of one run** (`count` of `pva_generate_image`) are one generation: `results`
  has each that was made, the first in place unless another was chosen, and `notMade` each that was not, with why.
- **`assets`**: each asset of the page, and the one asked, as it stands: its `files`, the
  `revision` of the first (what a choice is asked at)
  (`twin` when two have one name: `s1.jpg` and `s1.png`), its `prompt` file, and
  `plan`, what the file the pipeline reads says for it, with `differs`.
- **A prompt** is `prompts/<asset>.txt`, a file of the unit like any: written by
  the file routes, or by the agent, it is a new version and nothing is
  generated. A run writes there the text it was given as it starts, so one that
  fails has its version too.
- What an older engine did not say is null: the agent's runs before this left no
  line, and are known by the records they wrote.
- **Refused** (`GenerationsRefusal`): `400 BAD_REQUEST`, `404 UNIT_NOT_FOUND`,
  `500 JOURNAL_UNREADABLE`.

### Choosing a result, and undoing a step (operator only)

| | Body | Answer |
|---|---|---|
| `POST {unit}/generations/choose` | `{ asset, run, result?, expectedRevision }` | `GenerationChosen`: `{ asset, run, result, step, files, takes, takesLeft }` |
| `POST {unit}/generations/undo` | `{ step }` | `StepUndone`: `{ undone, step, files }` |
| `POST {unit}/generations/finish` | `{ step }` | `StepFinished`: `{ step, files }` |
| `POST {unit}/generations/drop` | `{ step }` | `StepDropped`: `{ step, files: [{ path, state }] }` |

The last three are also at a series' address and a channel's, for a step of its own files.
Each is one step of the history (ADR-0106): every file or none, each change with its line in the
journal under the `step` answered, and a line that says what it was, `result-chosen` or `step-undone`; a step dropped has one too, `step-dropped`, and one finished after a stop, `step-finished`, with who finished it.

- **Choosing** puts a result in place with its record. `result` is its number in the run, 1 when it is not
  said; `expectedRevision` the asset's `revision` as the listing said it, null for no file. What it takes the
  place of is kept, a file of the same name in another format too. `step` is null when it was in place already.
- **Of a line of narration**, the takes that were the line in place are this one from then on (`takes`),
  to be aligned again; `takesLeft` says which could not, or may be it and are not shown to be, and why.
- **Undoing** takes a run's id, a choice's `step`, or an undo's, which does the first again. Every file
  goes back to what it held before the step, or is taken away when nothing was there.
- **A step a process was stopped in** is said by `unfinished`, in this listing and in the unit's journal,
  and by a film's and a series' journal as `[{ unit, steps }]`: a step is
  `{ step, what, by, at, files: [{ path, state }], message, finish, drop }`, each file `done`, `owed`, `lost` (owed, and what it was to hold is no longer kept) or `changed` by something else since.
  `finish` is the request that makes it whole, under its own id; null once a file is `lost` or `changed`:
  `drop` is then the request that drops it, which changes no file; the next choice or undo over one of its files does too. `message` says all of it to a person.
  One whose record cannot be read is `what: "unreadable"`: its `step` is the record's name, `by` and `at` are null, `files` is empty, and it is dropped. Until it is finished, another
  step over its files is refused, `409 STEP_UNFINISHED` with `details.step`. So is any step once fifty wait to be finished
  in the unit: `details.step` is then the oldest, and `details.waiting` how many.
- **Refused** (`GenerationsRefusal`), and no file changed: `403 OPERATOR_REQUIRED`; `404 RESULT_NOT_FOUND`,
  `STEP_NOT_FOUND`; `409 CONFLICT` when a file is not as it was read, or as the step left it, with
  `details.path`, `currentRevision` and `changedBy` (`{ step, origin, at }` of what changed it, null when the history does
  not say), and `takes` when what is in the way is the takes of a line of narration, aligned or changed since: choose the
  earlier result instead, and they follow it; `409 TOOL_RUNNING` while a run makes the asset, `details.run`,
  `retryable`; `410 REVISION_NOT_KEPT`; `409 REVISION_DAMAGED`; `409 NOTHING_TO_UNDO`; `409 NOT_UNDOABLE`
  when something the step changed was not kept; `409 FILE_BUSY`, `retryable`; `403 ENGINE_RECORD`, `FORBIDDEN`.

## Error Responses

Every refusal of every route is one shape (ADR-0079, #186), `GatewayError`
of `@studio/contracts` (`gateway-error.schema.json`, held with
`validateGatewayError`):

```json
{
  "error": "ERROR_CODE",
  "message": "Human-readable description",
  "correlationId": "uuid-v4",
  "details": {},
  "retryable": true
}
```

`error` is a code, `SCREAMING_SNAKE` for the gateway's own and `kebab-case`
for a family's (`no-unit`, `render-in-progress`); `correlationId` is the
request's `x-correlation-id` (an answer given again, `Idempotency-Replayed`, has the first request's) when it sent one (held to the shape of the
engine's own ids: another is refused `400` and not said back), else one
made for the request (the log says the same), whatever built the refusal (an
empty one was echoed empty, and some refusals said an id of their own); `details` is absent when there is nothing to
add; `retryable` is said, `true`, only by a refusal that means "not now"
(`GATEWAY_NOT_READY`, `RUNTIME_UNREACHABLE`, `RUNTIME_TIMEOUT`,
`PI_DISCONNECTED`, `PI_TIMEOUT`, `ADAPTER_UNREACHABLE`, `TOO_MANY_REQUESTS`,
`MEASURE_TIMEOUT`, `render-in-progress`, `cut-busy`). A runtime that ran and refused is not
one: `422 RUNTIME_REFUSED`, below. Nothing else is added. A family's refusal
(`FilmRefusal`, `FileRefusal`, `JournalRefusal`, `LibraryRefusal`, …) narrows
it. No refusal says where the library is on the gateway's machine (#255): a
file of a level that is not there is `404 NOT_FOUND` with `details.path` as
asked (a channel's and a series' `file/*` answered Node's message, with the
full path; the episode's `{ error: "File not found", path }`), a folder asked
as a file `400 BAD_REQUEST` (it was a 500), a path out of the level `403
FORBIDDEN` (it was `{ error: "Path traversal not allowed" }`). A route's
refusals are held to this by `test/one-error-shape.test.ts`, which asks every
route the gateway registers.

A request body is taken up to 1 MiB (`DEFAULT_BODY_LIMIT` in
`src/server.ts`), except by the routes that write a file's text (`PUT` and `POST
{level}/files`, every `PUT …/file/*`), which take up to 16 MiB
(`FILE_BODY_LIMIT` in `src/lib/text-limit.ts`, twice the limit of a text). A larger body is answered 413
`PAYLOAD_TOO_LARGE` with the refusing route's limit in `details.limit`.
Uploads are multipart and capped on their own.

**Error codes:**

| Code | HTTP | Meaning |
|------|------|---------|
| `UNAUTHORIZED` | 401 | Missing or invalid Bearer token; a library file asked without a signed address or a token |
| `NOT_FOUND` | 404 | Unknown route; a file of a level that is not there, with `details.path` |
| `CHANNEL_NOT_FOUND` | 404 | A channel or a film that is not there, with `details.level` and `details.unit` |
| `SERIES_NOT_FOUND` · `SCENE_NOT_FOUND` | 404 | A series, or a film's scene, that is not there (#200) |
| `EPISODE_NOT_FOUND` · `SHOT_NOT_FOUND` | 404 | An episode, or a scene's shot, that is not there (#200) |
| `THREAD_NOT_FOUND` · `MESSAGE_NOT_FOUND` | 404 | A review thread, or a message of one, that is not there, with `details.threadId` (and `details.messageId`) |
| `NOT_THE_AUTHOR` | 403 | Other words for a message of a review thread, with another credential than its author's, with `details.threadId` and `details.messageId` |
| `TOO_MANY_REQUESTS` | 429 | Asked too often; `retryable` |
| `VALIDATION` | 400 | Request body/param validation failure |
| `BAD_REQUEST` | 400 | Invalid request (e.g. path outside library roots, a body that is not JSON; a film's shot named without its scene, with `details.reason: "SHOT_OUTSIDE_SCENE"`); also any other 4xx a refusal carries, with that status |
| `CONFLICT` | 409 | A write or a restore of a file over a state the caller did not read, with `details.path`, `details.expectedRevision` and `details.currentRevision`; also a create or a move onto a path that is taken, and a folder not empty, without `details`; and a stage's approval or rejection whose `reviewOf` no longer names what is there (#215), with `details.stageId`, `details.reviewOf`, `details.currentReviewOf` and `details.attemptNumber` |
| `FILE_BUSY` | 409 | A change of a file, or of a folder, another change holds, which did not come free, or was taken while it was changed; one whose turn in the library did not come; the agent's, when something in the library was moved since its request began: ask again; and the agent's, while a project of the library is on a disk that does not answer. `message` says which; `retryable`, and nothing changed but the files `details.written` names (an upload); `details.path` when a file's own route refuses |
| `REVISION_DAMAGED` | 409 | A restore of a kept version whose bytes are no longer those that were kept (their hash is not its id's), with `details.path` and `details.id`; nothing changed (ADR-0088) |
| `REVISION_NOT_KEPT` | 410 | A restore, or a read, of a version that is no longer kept: a person freed its space, `details.droppedAt`, or removed it by hand (null), with `details.path` and `details.id`; nothing changed (ADR-0094) |
| `ENGINE_FOLDER` | 409 | One of the engine's own folders in the unit (`.making`, `.revisions`, `.requests`, `.cut`, `.cache/previews`), or the project's `.cache/media`, is a link, or a file: nothing was written, read or removed through it. Take it away and ask again (ADR-0088). For `.cache/media`, `GET {level}/media/*` and `GET {unit}/space` answer it, and it is taken away on the disk: no route of files writes there, for anyone (ADR-0111). A render of an episode or of its sections is refused by the same code for `.locks`, `.cut`, `.cache/remotion` and `.cache/remotion-sections`, and what is in them (ADR-0117): no route answers it for those, and a tool's run ends `failed` with the folder named in its `error` |
| `REQUEST_KEY_MALFORMED` | 400 | An `Idempotency-Key` that is not one, on a route that takes it, with `details.header`; nothing was started (ADR-0103) |
| `REQUEST_KEY_REUSED` | 422 | An `Idempotency-Key` sent before with another route or body, with `details.takenAt` when that request is over; nothing was started |
| `REQUEST_KEY_AT_WORK` | 409 | An `Idempotency-Key` whose request is at work in another gateway on the library; `retryable`, with `Retry-After` |
| `REQUEST_KEY_UNANSWERED` | 409 | An `Idempotency-Key` whose gateway is gone and whose answer is not known, with `details.takenAt`, `details.started` and `details.work`; nothing was started again |
| `REQUEST_KEY_ANSWER_NOT_KEPT` | 409 | An `Idempotency-Key` whose work was done and whose answer is not kept, with `details.status` and `details.read` |
| `REQUEST_KEY_LET_GO` | 409 | An `Idempotency-Key` whose request was refused before anything was started, with `details.status`: nothing starts with it; a new key is safe (ADR-0124) |
| `SET_JOB_UNDER_WAY` | 409 | A move, a rename or a delete of a folder that is or holds a 3D set with a job under way at its provider, with `details: { path, set, step, askedBy }`; collect the job, stop it or give it up first; nothing changed (ADR-0138) |
| `operator` | 403 | The agent's credential asked, of any route that writes in the library, a change of what is a person's (a cut's record, a reference picture's, a `cast.yaml`, a `location.yaml` of a channel or a series, the settings that choose `agent.mode`, who decides in a film under way (ADR-0136), what makes a film, a unit that holds one of these), by whatever path or link leads there, with `details.path`; `message` says what to do; nothing changed. A film's routes answer it also for keeping a cut |
| `ENGINE_RECORD` | 403 | Any route that writes in the library asked, by whatever path or link leads there, to change a record only the engine writes (a unit's journal, its session record, a signed review or reference, a reference's snapshot or the render it names, a `.revisions` store, a `.making`, a `.requests`, a `.cut/history`, a project's `.cache/media`), or to read or list a `.requests`, which no route does (ADR-0103), with `details.path` and `details.record`; nothing changed |
| `FORBIDDEN` | 403 | A path the library mount will not serve (e.g. one with `..`); a library address whose signature does not open it, with `details.reason` (`SIGNATURE_INVALID`, `SIGNATURE_EXPIRED`, `SIGNATURE_TOO_LONG`); any request under a `Host` the gateway is not configured for, `details.reason: "UNKNOWN_HOST"` |
| `PAYLOAD_TOO_LARGE` | 413 | A body over the route's limit, with that limit in bytes in `details.limit`; or an upload over the multipart caps, with the plugin's message and no `details.limit`; or a text read through `file/*` over the most it sends whole, with `details.size` and `details.limit` |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | A body of a content type no parser takes |
| `RANGE_NOT_SATISFIABLE` | 416 | A `Range` past the end of a file on the library mount or of a level's `file/*`, with `details.size` (the medium's answered an empty body) |
| `JOURNAL_UNREADABLE` | 500 | `GET …/journal`: the unit's journal is there and cannot be read; `message` has the system's reason (`EISDIR`, `EACCES`…), never a path |
| `UNIT_NOT_FOUND` | 404 | A film's journal; a unit's session routes, and the production routes that read or run its pipeline (status, journal, takes, execute, claim, complete, approve, reject, select, rerun-plan): no such unit in the library |
| `AGENT_NOT_WIRED` | 503 | A unit's session routes: the gateway cannot converse with its agent |
| `OPERATOR_REQUIRED` | 403 | `PUT /api/agent/choice` asked with the gateway's token: only the operator chooses the agent's model and effort; also the release of a spend reservation |
| `MODEL_NOT_OFFERED` | 422 | `PUT /api/agent/choice`: a model the agent's backend does not offer |
| `EFFORT_NOT_OFFERED` | 422 | `PUT /api/agent/choice`: a level the model does not take |
| `AGENT_NOT_CHOOSABLE` | 503 | The agent's model routes: the gateway runs no agent, or its model cannot be chosen |
| `GATEWAY_NOT_READY` | 503 | Server not fully initialized, or stopping (a measure of `GET {level}/media/*` it ended); `retryable` |
| `RUNTIME_UNREACHABLE` | 503 | The runtime could not be started, or stopped before it answered; `retryable` |
| `RUNTIME_TIMEOUT` | 503 | The runtime did not answer in time; `retryable` |
| `RUNTIME_REFUSED` | 422 | `POST …/snapshot`, `POST …/init`: the runtime ran and refused (a pipeline that is not there, a declaration that does not parse), in the words it printed with the library's place taken out, `details.exitCode`; never `retryable` (a snapshot answered every failure `503 RUNTIME_UNREACHABLE`, retryable, and init `200 { ok: false, error }` with the runtime's own text) |
| `PI_DISCONNECTED` | 503 | Pi RPC process disconnected |
| `PI_RPC_ERROR` | 503 | Pi RPC returned an error |
| `PI_TIMEOUT` | 503 | Pi RPC timed out |
| `FFMPEG_UNAVAILABLE` | 503 | `GET {level}/media/*`: FFmpeg or FFprobe is not on the gateway's PATH (where it looks for them), with `details.path` |
| `MEASURE_TIMEOUT` | 503 | `GET {level}/media/*`: the file's measure ran past its time-out and was ended, nothing kept, with `details.path`; `retryable` |
| `ADAPTER_UNREACHABLE` | 503 | Extension bridge disconnected |
| `INTERNAL` | 500 | Unexpected server error (details never leaked) |
| `CONFIG_ERROR` | 500 | Configuration error (at startup) |
| `TOKEN_ERROR` | 500 | Token file error (at startup) |

## Security Properties

- **Loopback-only by default.** Binding to `0.0.0.0`, `::`, or any
  non-loopback address requires `allowNonLoopback: true` AND a valid
  `tls` configuration (cert + key). Wildcard binds are rejected without
  both settings.
- **Cryptographically generated token.** `crypto.randomBytes(32)` as
  base64url, stored with `0o600` permissions.
- **Constant-time token comparison.** Prevents timing side-channel attacks
  on the Bearer token.
- **Log redaction.** Every line of the log, at every level and whatever
  wrote it, is held to one rule as it is written: what a header, a field, a
  parameter of an address or a variable names as a credential (`Authorization`,
  a token, a signature, a key, a password) is `[REDACTED]`, and so is what
  follows `Bearer`. An address keeps its path and its other parameters. What
  nothing names (a key in a folder's name, `?t=<key>`, one alone after a `?`,
  a field whose name says nothing) cannot be told from another word, and is
  logged; so is a short value with no quotes after a name and a colon
  (`password: hunter2`), which reads as a sentence. A text of a line longer than
  16,384 characters is cut there, and says how long it was: `… (cut: n
  characters)`. The audit's entries are held to the same rule.
- **A file is never a page of the gateway's.** Every answer says
  `X-Content-Type-Options: nosniff`. A file is sent as the picture, the sound,
  the video, the text or the data it is by its name; one a browser would run
  (HTML, XML, a script) is sent as `text/plain`, and one the gateway does not
  know as `application/octet-stream`. An SVG is `image/svg+xml`, with a
  `Content-Security-Policy` under which it draws and runs nothing: an `<img>`
  shows it as before.
- **An answer does not say where things are on the machine.** A file of the
  library is named from the library's top (a style's `path`, its `dir`, what it
  `replaced`), or by its unit; a template of the engine's own has `path: null`,
  and is named by its `id` and `origin`. What a tool run says names the
  engine's own files as `(engine)/…`. In a refusal's words, and in what
  `/health` and the agent's routes say of the program they found, the home
  folder is `~`. `GET /` says the libraries' real places, to whoever holds the
  token.
- **No credential exposure.** The browser never receives Pi credentials,
  provider secrets, or unrestricted filesystem access.
- **Library root confinement.** File access is restricted to configured
  library roots. Symlink traversal is resolved before comparison.
- **An address names units, and nothing else.** Every parameter of a route's
  path is held before the route is asked, after the credential
  (`src/workspace/unit-address.ts`, ADR-0097): a unit's names (`:channel`,
  `:series`, `:episode`, `:film`, `:scene`, `:shot`, `:project`) are each one
  folder's name, decoded once, without a slash, a backslash, a NUL or `..`,
  that does not begin with `.` or `_` (but for a film's `_`); any other
  parameter (a stage, a thread, a run) is one name. Otherwise `400
  BAD_REQUEST`, with `details.reason` `UNIT_NAME`. A folder's name need not be
  a slug: `Vol. 2` is addressed percent-encoded. A unit named in a query or a
  body is held the same, at any depth, but where the word is a document's own
  (a cut's clips, a manifest's `set`, a style's values, the `scene` and `shot` a
  clip of the footage was shot for). A unit
  its owner keeps on another disk, through a link in the library, is served by
  the routes of a unit as another is; `/library/` does not follow the link.
- **No file without a credential.** `/library/` serves a file to a signed
  address for that one path until its time, or to the token in the header
  (ADR-0071); a link out of the library is not followed.
- **Only under its own names.** A request whose `Host` is not a loopback name
  at the bound port, nor one `allowedHosts` lists, is refused.
