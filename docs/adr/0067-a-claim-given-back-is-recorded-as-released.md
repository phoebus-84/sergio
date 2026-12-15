# ADR-0067: A claim given back is recorded as `stage-released`, and is not a try

## Status

Proposed; accepted when the change that implements it (#237) is merged. Decides no
more than what the code now does. Adds a kind of journal event, which
[ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md) versions with the
contracts.

## Context

A performer that took a stage and would not do the work (a person who took it to do
by hand and changed their mind, the agent asked to stop) could only close its claim
as failed, or let it lapse, which replay also closes as a failure. Either counted
toward the stage's retry limit: a stage taken and given back three times could no
longer be started, though no work on it had failed (#237).

## Decision

**A claim is given back with `stage-released` (`stageId`, `leaseId`,
`attemptNumber`, `reason?`, `durationMs?`), naming the claim's lease id, and a
released attempt is not a try.**

- A release names the open claim's lease id; one that names none, or another, is
  refused and frees nothing. The id is no secret: the refusal of a wrong one names
  the open claim's id (a sentence shared with completion and failure), so anyone
  holding the gateway's token can learn it and give the claim back. That the lease
  id should not be told to whoever asks is #216's, not decided here.
- Replay closes the attempt with the outcome `released` and puts the stage back in
  the status the previous attempt left it in (`pending` with none, `completed`,
  `failed`); the transition table is unchanged.
- A released attempt is passed over wherever attempts are counted as tries: the
  retry limit, a retry grant's binding (a claim taken on a grant and given back does
  not use it up), and `claimKind` (a stage whose only claims were given back is
  `first`).
- It is not a failure: `stage-failed` keeps its meaning, and a claim given back
  "as failed" still counts.

## Consequences

- **An older reader** (contracts before this event) does not know the kind. Its
  replay skips the line: the attempt stays open until its lease runs out, then is
  closed as a timeout, which counts toward the retry limit. A journal held to the
  older `journal-event.schema.json` fails on the line (its event types are a closed
  list), and an older writer cannot write one (`Unknown journal event type`). So a library whose journals hold a
  `stage-released` is read rightly only by this version of the contracts and later;
  an older engine reading it sees the given-back claim as a lapsed one.
- Journals written before hold no `stage-released` and replay to the same states
  (`fixtures/journal/before-stage-released.jsonl`).
- A new way to close an attempt without its counting is a new outcome here, not a
  reuse of `released`.
