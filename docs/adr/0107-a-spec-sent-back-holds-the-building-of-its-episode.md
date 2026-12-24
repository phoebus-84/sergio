# ADR-0107: A spec sent back holds the building of its episode

## Status

Proposed; accepted when the change that implements it is merged.
Decides what [ADR-0099](0099-an-episodes-spec-sources-and-footage-from-the-application.md) left open first, what a decision on a
spec gates (#360, item 1), and amends its sentence that the later stages are not held. Builds on
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (a person runs the agent's own tools).

## Context

A person decides on an episode's spec: approves it, or sends it back with a note. The decision
changed the status and nothing else. With the spec sent back, the tools that build the timeline,
make the layout sheet and render still ran. The render asks for the sheet's approval alone, and with
`sheet.approval: auto` for no person's. Someone rewriting a spec they had refused could find the
episode built and rendered from the text they refused.

The stages' claims did not close it. A claim asks whether the stages it depends on directly are
accepted: `timeline` was refused, and a rerun of `sheet` or `render`, whose own dependencies had
completed, was not.

## Decision

**A spec sent back holds the building of its episode until a person decides on it again.** The
decision is the library's owner's.

- **What holds is the last decision, when it is that the spec goes back.** Two things change where
  the review stands and decide nothing, so neither ends it: an edit of the spec (the status says
  `changed`), and a request for its review (the status says `requested`). Otherwise the agent would
  free the build by asking, and a person by beginning to mend the text. The status shows both beside the
  hold, as ADR-0099 has them. A new attempt of the stage is no decision either, and one on an attempt
  before the one sent back is refused or passed over. Sent back twice, the newest note is the one
  said. An approval frees at once; the hold's `message` says that it alone does.
- **One function says it**, `specHold` (`studio/runtime/src/execution/spec-hold.ts`). The status
  puts its answer on the `spec` stage, the execution service refuses a claim or a run by it, and the
  tools ask it when their work starts. The gateway hosts those tools unchanged, so a person's run and
  the agent's call are one path. Which decision stands is `standingDecision` (contracts), of the
  journal's lines alone.
- **It reads the same with the operator's key and without.** The tools hold no key, wherever they
  run. A signature is asked to be there and is not verified by it, so that the status, which has the
  key, cannot say one thing and a tool do another. An earlier approval put again after the rejection,
  one signed for another episode, an unsigned one and the agent's own are no decision. A line forged
  with an invented signature is not told from a real one here, as it is not by the render's reading of
  the sheet's approval (avg-qr4.8); the claims still verify the direct dependencies' approvals.
- **It follows the unit's pipeline.** Where the pipeline has no `spec` stage, or asks no review of
  it, nothing is held: nobody could decide again. Where the pipeline cannot be read, what was sent
  back stays held. A damaged line of the journal does not free it.
- **The refusal has a code of its own, `spec-sent-back`**, and says what is held, why and what frees
  it: `SpecHold` in `production-answers.schema.json`. It is the `details` of a tool's refusal, the
  `hold` of the status' `spec` stage, and, by its code, a stage outcome's `reasonCode`.
- **A run under way ends.** It is asked when the work starts and never after. A call that waits its
  turn behind another has not started: it is asked when its turn comes. Of a render on a rented
  machine it is asked before a machine starts, and not again on it; a batch of which one is sent back
  while it waits its turn is refused whole, since nothing has started, and is asked again without it. A stage claimed before is
  completed as it would have been. The next one is refused.
- **What was built stays.** Nothing is deleted, and nothing is marked stale.

### What builds from the spec

Held, by the tool that does it:

| Tool | Where it asks |
|---|---|
| `pva_build_timeline` | `studio/agent/src/capability-tools.ts:1997` |
| `pva_layout_sheet` | `studio/agent/src/capability-tools.ts:2284` |
| `pva_compose_video`, here, on another machine or on a rented one, its estimate too | `studio/agent/src/capability-tools.ts:2051`, and in its turn `:2132` and `:2160` |
| `pva_compose_videos`, each episode by itself: the others render | `studio/agent/src/rented-render.ts:516`, and in its turn `studio/agent/src/rented-render-tools.ts:103` |

Held, by the stage: `timeline` and every stage that depends on it, directly or not (`check`, `sheet`
and `render` of `series-production`, and what a series adds after them), at
`studio/runtime/src/execution/service.ts:956`. Every way to start one goes through there:

| Route or command | Where |
|---|---|
| `POST {unit}/tool-runs`: a person's run of the tools above | `studio/gateway/src/routes/tool-runs.ts:90` |
| `POST {unit}/stages/:stage/claim`, `pva_claim_stage` | `studio/gateway/src/routes/production.ts:327` |
| `POST {unit}/stages/:stage/execute`, `pva_run_stage` | `studio/gateway/src/routes/production.ts:275` |
| `POST {unit}/execute`, `pva_run_pipeline` | `studio/gateway/src/routes/production.ts:498` |
| `vpr run` | the same service, `studio/runtime/src/cli.ts` |

Not held:

| What | Where | Why |
|---|---|---|
| `pva_init_spec`, `pva_upgrade_spec`, and a write of the spec by either's hand | `studio/agent/src/capability-tools.ts:1883`, `:1917`; `studio/gateway/src/routes/workspace-files.ts:657` | they mend the spec |
| Pictures, takes and their timing, pins, footage; the `pictures` and `takes` stages keep the refusal they had (`review`) | `capability-tools.ts:1083`, `:2400`, `:2518`; `studio/gateway/src/routes/sources.ts` | what a person mends with, and none is made of the spec's text by itself |
| `pva_check_episode` | `capability-tools.ts:2223` | reads, and writes nothing. It is how a spec is mended: it says whether the rewritten text loads, compiles and keeps the series' rules, before a person is asked to read it. The stage `check` does the same reading and is held, because it does more: it writes `series-check.json`, which a person reviews and which the sheet and the render stages go by, so it would put the refused text one step on |
| `pva_record_sheet_reading`, and the sheet's review by a person | `capability-tools.ts:2316`; `studio/gateway/src/routes/series-episode.ts:217` | a decision on a sheet that is there; the render is held whatever it says |
| `pva_propose_reference` | `capability-tools.ts:1948` | copies what was rendered for a person to sign, and makes nothing of the episode |
| `pva_compare_versions`, `pva_extend_episode`, `pva_compose_multitrack_video` | `capability-tools.ts:2347`, `:1829`; `studio/agent/src/long-extend-tools.ts:205` | work on videos and sounds that are there, and read no spec |
| Completing a stage claimed before; choosing among takes kept | `studio/gateway/src/routes/production.ts:399`, `:861` | a run under way ends; nothing is built |

A test reads the sources of the agent's tools: one that calls what builds a timeline, a sheet or a
render and is not in the list, or does not ask, fails it.

### What does not change

- **A spec approved**, and one changed since it was approved: the status says the latter is to be
  read again, and holds nothing.
- **A spec nobody decided on** builds as before. Whether a person must approve a spec before anything
  is built is a decision of its own: it would stop every episode made until now, and every series
  whose person reads the sheet and not the spec. This record does not take it.
- **`sheet.approval`**, and every gate the render had.
- **A film.** No stage of a film's built-in pipelines is of this kind. A film's `development`, a
  scene's `direction` and a directed shot's `plan` are reviewed, and are prose: no tool makes a cut
  of them, a cut is made of its own document, and the claims of the stages that depend on them are
  refused already while they are not accepted. The rule itself is not an episode's alone: a film's
  shot whose pipeline has a reviewed `spec` and a `timeline` after it is held by the same function,
  and the tests hold both.

## What changes for a client

- `StageReasonCode` has `spec-sent-back`: a claim or a run of a held stage, asked by whoever, is
  `blocked` by it, where `timeline` was by `review` and the later ones were not refused.
- The `spec` stage of a status may have `hold`. While it does, a client offers no build and shows
  `hold.message`; `hold.stages` and `hold.tools` say what is held.
- A tool run a person starts ends `failed`, with `result.details.code` `spec-sent-back` and the whole
  `SpecHold` there. The request that starts it is taken (`202`) as before: the refusal is the tool's.
- Contracts 0.33.0. The schemas are closed: a validator of an earlier version refuses a status with
  a `hold` and an outcome with the new code.

## Consequences

- An episode whose spec was sent back before this change, and was never decided on again, is held
  when the engine is updated. Approving its spec frees it.
- The agent cannot free itself. It mends the spec, asks for the review and waits.
- A series that replaces the `timeline` stage by one of another id has its tools held, and none of
  its stages by this rule.
