# ADR-0068: The operator takes an attended stage for the agent, and only they close it

## Status

Proposed; accepted when the change that implements it (#216) is merged. Decides no
more than what the code now does. Builds on
[ADR-0067](0067-a-claim-given-back-is-recorded-as-released.md), whose open question
(that a claim's lease id is no secret) it answers for attended stages. Adds one
optional field to a journal event, which
[ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md) versions with the
contracts.

## Context

A stage that declares `autopilot: false` (most of a film: `development`,
`screenplay`, the cut…) is refused to the agent: only the operator, who holds the
signing key, may take it. The work in it is still the agent's, done in conversation
with the person. So the person took the stage and the lease id was copied by hand
to the agent, which the agent's skills never mentioned (#216). The claim lasted the
gateway's fifteen minutes, shorter than a treatment worked out in conversation, and
when it lapsed the stage had to be taken and the id handed over again.

And the id was all that guarded the claim: `complete` checked no principal, so any
holder of the gateway's token could complete or give back the operator's claim of an
attended stage, and the refusal of a wrong id named the open one (ADR-0067).

## Decision

**The operator's claim of an attended stage may be made for the agent. The agent
then finds it by claiming the stage, and completes it as any claim. A claim of an
attended stage is closed by the operator, or by the agent only when it was made for
the agent.**

- **The claim.** `POST …/stages/:stage/claim` takes `forAgent: true` and, with it,
  `ttlMs`. It is the operator's: the agent's credential is refused (`blocked`,
  `reasonCode: "operator"`), and so is a stage that does not declare
  `autopilot: false` (the agent takes that one itself). The journal's
  `stage-leased` carries `forAgent: true` beside `attended: true`; `status` says
  `lease.forAgent: true` while it is open.
- **The agent finds it.** The agent's claim of a stage held for it is answered
  with that lease (`claimed`, `forAgent: true`, its `leaseId` and `expiresAt`),
  not with the attendance refusal, and writes nothing. So `pva_claim_stage` then
  `pva_complete_stage` work as they do for any stage, and the agent is handed
  nothing by any other way. A run (`…/execute`) is not answered so: it would
  dispatch the stage here, beside the agent performing it. `vpr run --for-agent`
  (with `--ttl <ms>` for its life) is the same claim from the terminal.
- **Who closes it.** A claim of a stage that declares `autopilot: false` is
  completed, reported failed or given back by the operator, or by the agent only
  when it is held for the agent; otherwise it is `blocked`, `reasonCode: "holder"`,
  and nothing is written. Whatever the stage, the refusal of a wrong lease id names
  the open claim's id to the operator only. On a stage the agent may take itself,
  the lease id still decides, as before.
- **Its life.** A claim for the agent lasts what the operator asks (`ttlMs`, at
  least a minute) or two hours, never more than `AVG_AGENT_CLAIM_MAX_TTL_MS`
  (eight hours when unset); a longer one is refused. The default is cut to the
  maximum when the maximum is shorter. An ordinary claim keeps `AVG_CLAIM_TTL_MS`.

## Consequences

- **The agent's credential is "the agent".** A claim held for the agent may be
  closed by any holder of the gateway's token, for this unit's stage only (the
  lease is the unit's). The gateway does not tell one of its agent sessions from
  another; it never did.
- **What a client sees differently.** The agent's `complete` of the operator's own
  claim of an attended stage, which succeeded before, is refused: such a claim is
  taken for the agent, or the operator completes it. `vpr complete` run as the
  agent (`AVG_HEADLESS=1`, or no key to read) is held to the same rule.
- **An older reader** of a journal with a `forAgent` lease: its replay reads the
  presence of the required fields only (`journal.mjs`) and ignores the field, so the
  stage replays to the same state, and that engine lets the agent close the claim
  by its id and refuses the agent's claim by attendance, as it always did. A
  journal held to the older `execution-event.schema.json` fails on the line
  (`StageLeased` is closed), which the contracts' compatibility policy calls a
  closed record's field addition. Journals written before hold no `forAgent` and
  replay as they did (`fixtures/journal/before-stage-released.jsonl`).
- **The lease id is still readable** by any holder of the token (the journal route
  lists the `stage-leased` events). On an attended stage it no longer decides
  anything; on the others it guards against a mistake, as ADR-0067 says.

**Left open.**

- **Renewal.** A claim for the agent does not grow while the agent works; a long
  piece of work is taken with a longer `ttlMs`. A renewal recorded by a new journal
  event, made by the agent's calls or by the session's activity, is not decided
  here.
- **The session's record.** The unit's session with the agent does not say the
  hand-over: none of the entry kinds of `agent-session.schema.json` (a person's
  message, a turn's start and end, the agent's text, a tool call) says it without
  misnaming who said what, and a new kind is a change to that closed set. A client
  reads it from `status` (`lease.forAgent`, `lease.expiresAt`).
- **A claim held by someone else.** A second claim while one is live is still
  refused as "cannot start from its current state", to the operator too, without
  saying who holds it until when (`status` says it, in `lease`).
