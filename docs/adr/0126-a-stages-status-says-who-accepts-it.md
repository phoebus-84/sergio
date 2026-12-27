# ADR-0126: A stage's status says who accepts it, before it waits for anyone

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0068](0068-the-operator-takes-an-attended-stage-for-the-agent.md), which says
who may do a stage, and on
[ADR-0099](0099-an-episodes-spec-sources-and-footage-from-the-application.md) and
[ADR-0107](0107-a-spec-sent-back-holds-the-building-of-its-episode.md), which say
when a decision on an episode's spec counts.

## Context

A stage's status said its state and who may do it (`attended`). Whose acceptance
its result needs was said by nothing until the stage waited for it, and then only
as a state. A client that shows who does what, and what will wait for whom, had to
read the pipeline's manifest. For an episode whose stages follow its files that
reading is wrong: the manifest declares a person's review of its pictures and
takes, and those stages are done when the files are there.

## Decision

**Every stage in a status carries `acceptance: { by, rule? }`, the same whatever the
stage's state, read from what the engine ends the stage by.**

| `by` | What it means | What a person can do about it |
| --- | --- | --- |
| `nobody` | It is done when its work is done | Nothing is asked of them; the stage can be run again |
| `person` | Only a decision signed by a person accepts it | Approve it, or send it back |
| `agent` | The agent's own approval is enough | Leave it to the agent, or decide: theirs counts too |
| `rule` | A check the engine runs accepts it; `rule` is its name | Mend what the check refuses: no approval stands for it |
| `files` | The stage follows the unit's files, and no gate is on it | Nobody is asked: the files being there, and matching, complete it |
| `unknown` | The engine cannot say | Mend the pipeline, or the series' template |

- **A stage that follows the journal** (a film, its scenes and shots, an episode
  with no spec): from its manifest's `gates.review`, through the table the review
  gate itself judges an approval by (`REVIEW_SATISFIED_BY`). `none` is `nobody`,
  `human` is `person`, `skill` and `human-or-skill` are `agent`. A review that no
  approval satisfies (`auto`) is `unknown`: naming anyone would be a promise the
  gate does not keep. Such a stage's work is done and the stage never completes,
  whoever approves it, and it holds every stage after it. No shipped pipeline asks
  for `auto`; that the engine takes such a pipeline at all is left to a change of
  its own.
- **A stage that follows an episode's files**: from what reads the files, and not
  from the manifest, whose gates are of claims that nobody makes there. `check` is
  the validator the series' template names (`<id>@<version>`), `files` when it names
  none, and `unknown` when the template cannot be read. `sheet` is a person's, or the
  agent's where the operator's settings say `sheet.approval: auto`. `render` is
  `render-audit`. `pictures`, `takes` and `timeline` are `files`.
- **An episode's spec** is `files` until somebody asks for its review or decides on
  it, and from then on what its manifest asks. This is the one stage whose answer
  changes with what happened, because what accepts it does.
- **A spec a person sent back** is a person's while that stands, whatever the unit's
  pipeline asks.

## Consequences

- The field is required. `StageStatusReport` is a closed record, so a client moves to
  the contracts that have the field together with the engine that sends it. Nothing
  on disk changes: journals and pipelines are read as they were.
- **It says who can accept a stage, not that a person's rejection holds.** Where the
  answer is `agent`, the agent can approve again what a person has just rejected,
  and the stage completes: a stage of `skill` review, or a sheet under
  `sheet.approval: auto`. Only where it is `person` does a rejection stand until a
  person approves.
- It changes nobody's permission, and is no refusal: a claim is still told by
  `state` and `stateReasonCode`.
- Every completion is also held to the outputs its manifest declares. That is
  whether the work is there, not who accepts it, so it is not a `rule`. No shipped
  pipeline ends a stage of the journal by a rule.
- A test performs every shipped pipeline, stage by stage, and holds the field
  against what completing and approving each one came to. A pipeline added later is
  held by the same test.
