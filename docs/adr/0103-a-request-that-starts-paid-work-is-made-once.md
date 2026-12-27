# ADR-0103: A request that starts paid work is made once

## Status

Proposed; accepted when the change that implements it (#333) is merged. Builds on
[ADR-0064](0064-the-gateway-keeps-a-units-session-with-the-agent.md) (a message of the agent's
session), [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (a tool run),
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (the engine's own folders)
and [ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md) (a unit's names). Amends
[ADR-0079](0079-the-gateway-refuses-in-one-shape.md) in one point, said below. Amended on 2026-12-27 by
[ADR-0124](0124-an-error-says-whether-its-requests-key-is-still-held.md): a key whose request started
nothing is refused from then on, and is not free to be sent again (decision 6). Extended by
[ADR-0125](0125-making-a-unit-takes-a-request-key.md): what makes a unit takes a key too.

## Context

A request can be sent once and reach the gateway twice. When a connection is cut before any of
the answer came, a browser's network stack may send the request again by itself, and so may a
proxy or a client's library. HTTP lets a client say which requests are one; the gateway had
nowhere to read it, and a second message with the same words is also something a person sends.

On most routes a repeat is refused, or finds its work done. On some it is a second piece of paid
or long work. What each did with one:

| Route | A repeat, without a key | Where what it starts is recorded |
| --- | --- | --- |
| `POST {unit}/agent/messages` | a second entry and a second turn | `journal/agent-session.jsonl` |
| `POST {unit}/reviews` | a second thread; a second turn when the unit's session is live | `reviews/` |
| `POST {unit}/reviews/:threadId/messages` | a second message; the same | `reviews/` |
| `POST {unit}/stages/:stage/execute` | blocked while the stage is leased, or completed; with `rerun`, or after a failure, a second attempt | `journal/events.jsonl` |
| `POST {unit}/execute` | the stages after, or the one that failed again | `journal/events.jsonl` |
| `POST {unit}/tool-runs` | `409` while the run goes on, then a second run | memory, and a line of `journal/events.jsonl` |
| `POST /api/films/:film/units/:scene/:shot/cut/render` | `409` while it goes on, then the render reused, or made again with `force` | the unit's `output/` |
| `POST {level}/music/render` (a channel, a series, a unit) | `409` while it goes on, then a second render | beside the sound file |
| `POST /api/films/:film/footage`, `POST {unit}/footage` | the file known by its hash once it is in; two at once copy it twice | the log in `footage/` |

An episode has no route of its own for its render, nor for narration that spends: both are a
stage's `execute` or a tool's run, and are covered there.

## Decision

1. **A client makes a key for one piece of work and sends it in the header `Idempotency-Key`.**
   A header and not a field: the bodies of these routes are of six families, some closed, some
   handed whole to a package or a tool, and a field would be written into each and taken out
   again. It says something of the request, not of the work. It is also the name other services
   use, so that a client's library may know it.
2. **A repeat gets the first answer and starts nothing**: the same status, the same body to the
   letter, and `Idempotency-Replayed: true`. For a refusal given again this amends ADR-0079: its
   correlation id is the first request's, under which the log has what happened.
3. **A second request while the first is at work waits for its answer.** Told that it is in
   flight, a client that never had the first answer would have to ask again until it had one, and
   the network stack that repeated the request cannot. The wait is the work's own length, which
   the first request would have waited too.
4. **The same key with another request is refused**, `422 REQUEST_KEY_REUSED`: another route,
   another name in its address or another body. The body is compared as JSON with each object's
   fields in one order. A key is known by the credential that sent it, too: the agent's token is
   not answered with what the operator was.
5. **A key is taken before the work and answered after it.** It is a file made exclusively, so
   two gateways on one library cannot both have it. The answer is written before it is sent,
   whether or not the connection is still there.
   - **What is about to start is noted beside the key before it starts** (`workStarts`): the run by
     its id, the message by its entry's, the stage. So no work is ever under way that the key says
     nothing of, and work that cannot be noted is not started.
   - **A key at work has an owner**: its gateway's machine and process, and the time of the key's
     file, which the owner renews every 10 s. Another gateway on the library, while the owner
     lives, answers `409 REQUEST_KEY_AT_WORK`, `retryable`, with `Retry-After`: wait, and ask again
     with the same key. On the owner's machine a process that is gone is known at once; on another
     it is thought gone 5 minutes after its last renewal, more than any program holds the gateway's
     thread for.
   - **A key whose owner is gone** stays taken: `409 REQUEST_KEY_UNANSWERED`, and nothing is
     started, then or by the gateway itself later. The refusal lists what was noted with how it
     ended by the unit's records: the message's turn, the run's line in the journal, the stage's
     attempts, the clips that are in. `details.work` is `not-begun` only where the records, which
     are written before the work, show that it never began: a new key is safe then. Only a record that
     is not there, or that is read whole, shows it: one that cannot be read, or has a line cut short,
     proves nothing. Everywhere else it is `not-known`, and the message says that a new key may pay for the work twice.
6. **What started nothing lets its key go**: a `4xx`, a `503`, and a `500` that came before anything
   was noted as about to start, as a review's thread that cannot be read. The engine knows it there,
   and a key that repeated the failure after its cause was mended would help nobody. The request is
   asked again **with a new key**, `retryable` or not, and the old one is answered
   `409 REQUEST_KEY_LET_GO`. This said until 2026-12-27 that the same key would start the work later: a
   client told of the failure could not then use a new key safely, since the first request, arriving
   late, would start the work beside it (ADR-0124). After the note a `500` keeps the key: it may have
   come after a provider was paid. So does a `4xx` where some of the work is done (`workStarted`): a
   stage's run, footage of several files.
7. **The keys are kept in the level's folder, `.requests/`**, a file a key, beside what they
   started: they are there after a restart, and go when the unit does. It is a folder of the engine's own (`makeEngineFolder`): a link at it, or at a key's
   file, is refused, no route of a level's files writes in it, and no listing or watcher says it.
   Nor is it read: an answer is its credential's (4). The engine's other records are readable by the
   file routes; this one is refused to every route that takes a path, in its address, its query or
   its body, by where the path is and by where it leads (one hook, `registerUnreadGuard`). A tool's
   call is refused before the tool runs when any text of it, at any depth, is such a path, by its
   words or by where it leads from the library or from a level the call names
   (`holdFromEngineOnly`, where every tool is registered); a test gives one to every text of every
   tool. `guardPath` refuses it too, for the tools that hold a path by it. Left as it is: what a
   tool runs for its caller, a terminal's typed commands or a scene's Python, opens what the
   machine's user can, and so does an agent's own shell, which reads the library's folder as it
   always could. They find there what the unit's journal, session and files already say, but for the
   result of a tool that only reads, which the journal does not keep.
   Not in `journal/`, as each unit has: a piece of music is rendered at a channel's or a series'
   level too, which has none.
8. **One function serves it** (`studio/gateway/src/requests/keys.ts`): two hooks, over the list
   `REQUEST_KEY_ROUTES` of the contracts, which a client reads too. A route joins by its line
   there. A test holds that every other route that is posted to is in `LEFT_OUT`, with why.
9. **The key is a client's text.** It is 16 to 128 letters, digits, `.`, `_`, `:` and `-`; any
   other is refused, `400 REQUEST_KEY_MALFORMED`. It names a file only as its SHA-256, with the
   credential's kind. It is written nowhere as it came, logged nowhere, whole or in part, and said
   in no answer: a client may have made it of something it should not.
10. **The web studio sends one with each of its requests to these routes**, put on by its two
    clients from the same list.

### What bounds the store

**A key is kept for thirty days whatever their number, and past that while it is among its level's
latest thousand** (one let go is not counted there, ADR-0124)**.** The oldest go first. A repeat a network makes comes within seconds, and one a
client makes on purpose within days. So a conversation, which is not cut, outlives the keys of its
older messages: a key sent again after that starts its work again. A count alone could let go of a
key an hour old in a busy unit, so neither bound acts without the other: within thirty days what
bounds the store is the work itself. The files are looked at when the gateway first takes a key at
a level, and at each hundredth after.

A key is some 450 bytes and its answer. **An answer is kept up to 256 KiB, and a level's keys take 16
MiB together at most.** The first holds every answer of these routes but one that carries a very
long text back, or a reading tool's long result (up to some 2 MiB). The second is the latest
thousand at 16 kB each, where an answer is some hundreds of bytes to a few kB. Past either the key
stays, with the status it was answered with, and a repeat gets `409 REQUEST_KEY_ANSWER_NOT_KEPT` with
where to read what the work made: it is not done again. The oldest answers go first, down to 12 MiB,
so that it is not looked at again for every answer; one at work has none to lose. The bound is held
after each answer, by the gateway that wrote it: two gateways can be over it by what one wrote since
the other looked. Keys alone, at 450 bytes, are bounded as said above and not by it.

### What counts and moves a level

- **The space a unit takes** (ADR-0094) does not count `.requests/`, and says so among what is not
  measured. **Freeing space** does not touch it: a key let go early would let its work be done
  again. The age above is what frees it.
- **A unit renamed** takes its keys with it, as its journal. A key was sent for the unit's old
  name: with the new one it is another request, refused, and with the old one there is no unit.
- **A unit copied** by hand takes them too, and they mean nothing there, for the same reason. The
  engine copies no unit.

A key is found by its name, so the check costs the same among any number: measured with a new key
and its repeat each time, a level with 5000 keys took 0.95 to 1.11 times what one with a single key
did, over four runs (a test holds it under 3). A new key and its repeat, on a route whose work is
replaced by nothing, took 1.75 to 1.87 times two requests
without; what a route notes adds one write of the file.

### What is left out

- `cut/frame`: a second's work into a cache, asked at each move of a playhead, whose keys would
  be kept for good.
- `cut/assemble`, `cut/accept`: moments, no spend, and `expectedRevision`, when it is sent, refuses a second.
- `claim`: the lease refuses a second while it holds; whoever claims does the work. `complete`,
  `approve`, `reject`, `select`: a line about a state that a second finds changed or the same.
- `snapshot`, `rerun-plan`, `pins/:pin/renew`, `music/check`, the styles' routes: moments, no spend.
- Files made, uploaded, moved and restored: what they replace is kept, and an upload's body is a
  stream, which would be read whole to be compared.
- What makes a unit: ADR-0083 makes it once. (It takes a key since ADR-0125.)
- `space/free`: a second finds gone what the first dropped.
- `pi/start`: one session a unit, and no turn.
- `keys/:provider/check`: nothing is made, and its answer is kept a while.
- `/api/intent` is mounted by no gateway: the web studio's agent bar, which posts to it, starts
  nothing.

## Consequences

- A client that sends no key is served as before.
- A client that means to have a thing done twice makes two keys. One that keeps a key over a
  person's second click would have the second click answered with the first's work.
- A stage's `execute` that is answered `200` with a `blocked` outcome is answered: its key gives
  that again. To ask later, make a new key.
- A read-only tool's run with a key is one run too: its line in the journal is one.
- A tool run's `202` is given again after a restart, though the gateway no longer holds the run:
  the unit's journal has its line.
- A level renamed while its request is at work leaves the key taken with no answer.
- `details.read` of a tool's run is the run, which the gateway holds until it restarts and for its
  latest 200: past that it answers `404 RUN_NOT_FOUND`, and the unit's journal has the run's line, with
  its outcome (`GET {unit}/journal?correlationId=<the run's id>`), and not what it said.
- A cut's render replays its `202` though the render was in the gateway that stopped. Nothing says
  that it died: no event, and no line. A client reads it from what is there: `rendering` is null in
  the film's tree, since a render's lease falls with its process, and the cut's `status` names no
  render newer than before. It then asks for the render with a new key; nothing was paid.
- `details.started` for a stage lists every attempt at it since the key was taken: a later one may be
  somebody else's. The runtime gives an attempt its id, and the key does not know which was its own.
- A key let go past both bounds can have its work done again. One at work is renewed by its owner and
  is never old; one whose owner is gone, or cannot write to the disk, ages as any other, however long
  its work would have been.
- The contracts' compatibility check passes, and that says nothing of this change: it holds its own
  example cases to the policy and reads no schema's difference. By that policy a value added to a
  closed list is breaking; the contracts' README says which were.
- A restore of a library from a copy brings back the keys the copy has, with the work they
  started. A key sent since is not known there, as its work is not.
- The gateway does not try anything again by itself, and a provider's own keys are not used: a
  call a tool repeats inside one run is that tool's matter.
