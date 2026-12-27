# ADR-0080: The review thread as it is stored is the contract

## Status

Proposed; accepted when the change that implements it (#187) is merged.
Builds on [ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)
(an answer a client reads is a schema). Amends
[ADR-0028](0028-contracts-scope-six-schema-families-with-typescript-bindings.md)
for the review thread's shape, and says how
[ADR-0012](0012-feedback-is-anchored-and-revisions-propagate-staleness.md)'s
anchor to an exact revision is to be added. Whose a message is, and whose a
thread's file, points 4 and 5, are proposed after it, and accepted when the change
that implements them is merged; the last extends to a thread what
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
says of the files that are a person's.

## Context

The contracts had a `ReviewThread` (`review-thread.schema.json`, from
ADR-0028): `apiVersion`, `kind`, an `rth_` id, a status of the thread, an
anchor as an object (`targetType`, `targetPath`, `revision`, `location`) and
`comments` by `human`, `pi` or `system`. The gateway's review routes
(`studio/gateway/src/routes/reviews.ts`) write and serve another thread, one
file per thread in the unit's `reviews/`: an `id` it makes
(`review-<ms>-<random>`), an `anchor` string (`render/<file>`,
`script/scene-3`), the unit as `episodeSlug`, `messages` by `operator` or
`pi` each with its own `status` and `agentStatus`, `createdAt`,
`updatedAt`. Every thread served failed the schema (#187), and a client that
validates answers at its edge, as the desktop application does, could read
none.

What reads which, at #187:

- The contracts' thread: nothing outside the contracts. Its fixtures, a
  bindings test and identity's `rth_` prefix name it; no package, route,
  tool or skill reads or writes it.
- The served thread: the web studio's review inbox (the anchor split at its
  first `/`, each message's `status`, `body`, `timestamp`, `agentStatus`),
  the agent's production context (a thread is open while one of its
  messages is), the event stream (`review.thread-created` with the anchor),
  and the threads in alpha users' libraries, written in this one shape since
  the routes were written (and before layout 2, at a path the routes still
  read).

## Decision

1. **The stored thread is the contract.** `review-thread.schema.json`
   describes the thread as the gateway stores and serves it, and the
   answers of its routes (`ReviewThreadList`, `ReviewThread`,
   `ReviewMessageAdded`). Kept from the old contract: the closed shape, the
   `createdAt`, the date-time formats, the thread's id and anchor as
   required. Dropped: `apiVersion` and `kind` (no gateway answer carries
   them; a stored thread never had them), the thread's own `status` (a
   thread's state is its messages'; resolving marks them all, and a second
   status could disagree with them), the anchor as an object and the `rth_`
   and `cmt_` ids (no thread has them), `sentToPi` and the `system` author
   (nothing writes them).

2. **Served as stored, at the edge.** The routes answer the fields the
   schema names, read from the file, and no other a file may hold beside
   them; a file that is not a thread is not listed, and one asked by its id
   is answered as unreadable. The file itself is written whole, so what a
   hand put in it stays. `studio/gateway/test/review-thread-answers.test.ts`
   holds every route's answer to the schema, a thread stored before
   included.

3. **It changes by adding.** A thread stored before is a thread: a field
   added is optional, and a reader of a thread without it reads it as
   before. ADR-0012's anchor to an exact revision, range or timecode is to
   come that way, beside the `anchor` string, not in its place.

4. **A message is of whoever's credential sent it.** `author` is `operator`
   with the operator's key and `pi` with the gateway's token, on a thread
   opened as on an answer. An `author` in the body is taken, since clients
   send one, and ignored. The words of a message are changed with its
   author's credential alone, a person's and the agent's alike: any other is
   refused whole, `403 NOT_THE_AUTHOR`. Where a message stands (`status`,
   `agentStatus`, resolving a thread) is no one's words, and either
   credential says it. No tool of Sergio's writes to a thread: it hears of one
   and reads how many are open. It is called to answer a person, never by a
   message or a thread of its own.

5. **A thread's file is a person's.** `reviews/<id>.json` of a unit, and where
   an episode's threads used to be, is a person's file as a cut's record and a
   reference picture's are (ADR-0073, ADR-0095), by the same doors: every
   route of files and every tool refuses the agent a change of it, `403
   operator`, by any name or link that leads to it. A person edits, moves and
   deletes it as any file. A unit renamed or deleted whole takes its threads
   with it; one set aside with threads in it, or brought from there, is a
   person's to move. The review routes write a thread for either credential.
   What else is in `reviews/`, in folders of its own, stays the tools'.

## Consequences

- A client reads every thread with `validateReviewThread` from
  `@studio/contracts/src/review-thread.mjs`; the gateway's types are the
  bindings generated from the schema.
- A client written against the old contract changes: `messages` for
  `comments`, the anchor as a string, a status per message, no
  `apiVersion`, `kind` or thread `status`.
- **Who loses something by point 4.** A client that holds only the gateway's
  token, the web studio before a person signs in with the operator's key,
  writes as the agent: its messages are shown as the agent's, and neither a
  thread nor an answer of its calls the agent. A person signs in once with the key. A
  client that changed the words of a message of the agent's answers it instead.
- **What the agent asks a person for by point 5.** To set aside, or bring back,
  a unit that has threads; to move, rename or delete a thread's file, or the
  `reviews` folder with one in it.
- **What points 4 and 5 do not hold.** A message stored before keeps the author it
  was stored with, and nothing tells it from one written since. `operator` is
  a credential, not one person of several (ADR-0070). This is held by the
  engine's routes and tools: a shell, and an agent's own editor, are not held
  by them (ADR-0073). Under Pi the agent hears of a thread it opened itself,
  in words that say there is then nothing to answer: the event does not say
  who opened it.
- Not done: identity's `rth_` prefix (`identity.schema.json`) and the
  capability binding's `approvalRef` that uses it still name review threads
  by ids no thread has; the bodies of the review routes are held by the
  routes' own schemas, not by contracts.
