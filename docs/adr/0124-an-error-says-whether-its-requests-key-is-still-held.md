# ADR-0124: An error says whether its request's key is still held

## Status

Proposed; accepted when the change that implements it (#399) is merged. Extends
[ADR-0103](0103-a-request-that-starts-paid-work-is-made-once.md) and amends its decision 6 (2026-12-27): a key
whose request started nothing is no longer free to be sent again. Keeps to the one shape of
[ADR-0079](0079-the-gateway-refuses-in-one-shape.md).

## Context

ADR-0103 has a request with a key do its work once. A failure before the work was about to start
gave the key back; one after it kept the key. The error a client read was the same in both cases, and
each asked for the opposite: with a key kept, asking again with it gives the same error for ever; with
one given back, a new key was safe only if no earlier request under the old one could still arrive.
A client whose first request had no answer cannot know that, and neither did the engine: the key's
file was removed, so a request that came late under it was the first again, and started its work
beside the new key's. A test held one back until the second had failed: it was answered `202`, and
its run was started.

## Decision

1. **An error to a request that sent a key, on a route that takes one, says what became of the
   key**: `details.requestKey` (`KeyedRefusal` of `gateway-error.schema.json`), whatever refused it, but
   for the bare `503` Fastify gives while the gateway closes, which no hook sees: it is read as `kept`.
   - `kept`: the key is held. The same request with it starts nothing and gets the same answer, or
     that of the request that holds it. The work may have begun: a new key may pay for it twice.
   - `freed`: nothing was done under it that was paid for or is left, and nothing will be while it is
     remembered (3). A new key is safe, and is the only way to ask again.
   - `not-taken`: the refusal came before the key was looked at (a credential, a body that is not one,
     a level that is not there), or what became of it could not be written. It says nothing of another
     request with the same key, so the key is sent again, with what was refused mended. Without this
     third value a `401` would have to promise something the engine has not looked at.

   The one error of these routes in another shape, a message the agent did not take (`502`), has
   `requestKey` beside its other fields. A key's own refusals say it too: `REQUEST_KEY_UNANSWERED` is
   `freed` where `work` is `not-begun`, and `kept` where it is `not-known`.
2. **A key let go is remembered, and refused from then on**: `409 REQUEST_KEY_LET_GO`, with the
   status its request was refused with in `details.status`. It is the same file of the same store,
   marked: made exclusively when the key was taken and never removed since, so there is no moment in
   which a late request finds nothing, in this gateway or in another on the library. The mark is
   written before the answer is sent, and `freed` is said only once it is.
3. **It is kept for thirty days, as a key that holds something, but takes nothing from those**: it is
   not counted among a level's latest thousand, nor in the 16 MiB its keys take. A refusal costs
   nothing, and a thousand of them must not push out the key of paid work. So past thirty days it is
   removed whatever its number, at the first look at a level with more than a thousand files. A key
   let go is some 400 bytes. Within thirty days their number is bounded by the refusals alone.
4. **A connection that drops with no answer is as ADR-0103 has it**: the same request is sent again
   with the same key. If the first never arrived, the work is done; if it is at work, its answer is
   waited for; if it failed before the work, the answer is `REQUEST_KEY_LET_GO`; if after, the same
   error again. None of the four does the work twice.
5. **A request is answered once, its connection there or not.** Fastify answered a second time when a
   connection closed under an error, or under an answer a route returns, and the second threw where
   nobody catches it: the gateway's process ended, with every run at work in it. A hook lets no second
   answer through once the connection is gone (`requests/one-answer.ts`).

6. **What a gateway that is gone left is read once it is known to be gone.** Whoever finds a key with no
   answer asks first whether its gateway lives, then reads the key again, and judges by that alone: the
   work may have been begun, done and answered since the first reading. A key found changed is judged
   anew, five times at most; one that goes on changing is somebody's at work, and is answered
   `409 REQUEST_KEY_AT_WORK`: wait, and send the same key.
7. **Work that cannot be noted is not started**, also where the keys' folder has gone: the request is
   answered `500`, `not-taken`, or `freed` where the disk took the mark after all.

### What a client may now do

- On `freed`, ask again with a new key at once, with no warning that the work may be paid for twice:
  one new key for the piece of work, however many answers the old one gets, a suspended gateway's late
  `503` among them.
- On `kept`, stop sending the same key in the hope of another answer: look at what the unit has, and
  warn before a new key, as now. The warning is left for this case alone.
- After a dropped connection, send the same key again, and do what that answer's `requestKey` says.

### A gateway killed between the note and the start

`REQUEST_KEY_UNANSWERED` says `not-begun` already where a record that is written before the work has
nothing of it: a message's entry, a stage's lease. For a tool's run it stays `not-known`. Its
`tool-run-started` line does not prove by its absence that the run never began: only a tool that
makes an asset has one, and a run goes on when its line could not be written (ADR-0105), so a paid
call can be under way with no line. To be sure, a run would have to be refused when the journal cannot be
written, or the key be told that the line was not; both change what a run does when its unit's journal
is at fault, for a window of milliseconds. A piece's render, a cut's and a footage's have no record
of their start at all.

### What is closed, and what is not

Closed, each with a test: a request that arrives late under a key let go, in the same gateway, in
another, or in one started since; a key judged by what was read before its gateway did the work and
went; a mark or a note that cannot be written, the disk full or the folder gone; a pipe, a folder, a
link or a torn file in a key's place, which starts nothing and is never `freed`.

Closed too, as far as clocks agree: a gateway that was silent for five minutes, suspended or cut off
from the library, while it held a key whose work had not begun. Another may have thought it gone and
called the key `freed`, so it does not begin when it wakes: it answers `503`, `retryable`, `freed`. It
looks at its own last beat that reached the disk, once the note is written, and remembers a silence
that a later beat would hide.

Open:

- **A silence that begins between the note and the unit's own record**, for a message and for a
  stage's run: the key says that the work was to begin, the record that is written before it says
  nothing yet, and another gateway that finds this one silent for five minutes says `not-begun`,
  `freed`. The one that wakes there goes on. The window is the moment between two writes. For any other
  work the key is `kept` from its note on, so a silence before the provider's call pays for nothing twice.
- **Clocks.** The five minutes are by each machine's clock. One set back while its gateway is silent, or
  two that differ by minutes, let a gateway begin that another thought gone. So can a virtual machine
  that was paused and wakes with its clock behind: it does not see its own silence.
- **A beat stuck for minutes** that lands after later ones puts the time of the key's file back, until
  the next beat: another gateway may think this one gone meanwhile.
- **`kept` can say too much**: a gateway that reads a key between the note and the mark of one that
  refuses to begin finds work noted that was never started, and warns for nothing.
- On one machine a process that has ended is known by its id, and no time is waited for, but where
  that id was given to another process since: the five minutes count there, and the key is answered as
  one at work until they are over.

## Consequences

- **A client that waits on a `retryable` refusal and sends the same key again gets
  `REQUEST_KEY_LET_GO`.** Nothing is started or paid; it asks with a new key. `retryable` still says
  that the request may succeed later, `requestKey` with which key: `REQUEST_KEY_AT_WORK` is
  `retryable` and `kept`. The web studio makes a key for each call, and changes nothing.
- A client on earlier contracts does not know the code `REQUEST_KEY_LET_GO`: it reads a `409` in the one
  shape, whose message says what to do. One that holds each answer to the closed definitions of
  its version refuses it, a `NotHandedOver` with `requestKey` and an `EngineRecordRefusal` with it.
- A client on these contracts and an earlier engine finds no `requestKey`: it reads that as `kept`.
- An earlier engine on the same library reads a key let go as one whose work had not begun, and
  starts nothing with it. A key freed before this change left no trace, and is new.
- `freed` rests on the route: a `4xx` or a `503` after a route said what it is about to start lets the key
  go, unless it said that some of the work is done (`workStarted`) or can be before it refuses
  (`workBegins`, a stage's run). A route that is added says so.
- A failure between the note and the work, as a `500` that comes at once, says `kept`: the engine does
  not know more, and errs on the side of the warning.
- Past thirty days a request under a key let go is a new one.
