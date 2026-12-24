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

**A rejection of the spec signed by a person holds the building of its episode until an approval
signed by a person, later than it. Nothing else ends it.** That a spec sent back holds is the
decision of the library's owner.

- **What does not end it**: an edit of the spec, a request for its review, a new attempt of the
  stage, the agent's approval, what the unit's pipeline asks of a spec today, another name for the
  episode's folder, and a line of the journal moved or put again. The status shows the edit and the
  request beside the hold, as ADR-0099 has them. Sent back twice, the newest note is the one said.
- **A person can always end it.** The approve and reject routes, and `vpr`, take a person's decision
  on a spec sent back whatever the pipeline has become: one that asks no review of it, that has no
  such stage, or that cannot be read. The decision is then on the files the rejection was made on, as
  they are now. While the hold stands the review is a person's: the agent's approval is recorded as a
  request, as on a human gate.
- **It is a person's rejection.** The agent's own, on a stage whose review it may give, holds nothing
  by this: the gate makes of it what it did.
- **Told by when each was signed.** `at` is among what is signed, so the place of a line says
  nothing. Every decision of a person on the spec, a rejection or an approval, is dated after all
  those before it (`decisionTime`): now, or, on a clock put back since, a millisecond after the latest.
  The last one made is the one that stands. A date from the year 9000 on, or that cannot be read, is no
  clock's: such a decision is after every dated one, and those are told among themselves by their
  lines. One so dated holds, and a person's next approval ends it. Nothing is compared with the time of
  reading, so that what is held does not change by itself as days pass. An
  approval is of the attempt that stands when it is given: the route refuses one that names another
  (`409`, ADR-0069).
- **An approval is for the episode it names, a rejection for the journal it is in.** An episode
  renamed is the one that was sent back. One that was sent back, approved and then renamed is held
  under its new name too, until a person approves it there: its approval is of another name, as
  every gate reads it.
- **One rule**, `personsRejection` (`studio/contracts/src/spec-hold.mjs`). The functions that build
  ask it before they write (`writeEditTimeline`, `currentEditTimeline`, `makeLayoutSheet` and
  `renderEpisode` of `@studio/episode`), so every tool, stage and adapter that builds goes through
  it, whatever its name. `specHold` (`studio/runtime/src/execution/spec-hold.ts`) says what it holds,
  for the status, the claims and the tools' answers. The gateway hosts the agent's tools unchanged: a
  person's run and the agent's call are one path.
- **Where the operator's key is held, an approval that does not verify frees nothing**: the status
  and the claims, in the gateway and in `vpr`. The tools hold no key, in the agent's process or in the
  gateway's, and ask that a signature is there.
- **The refusal has a code of its own, `spec-sent-back`**, and says what is held, why, since when and
  how a person frees it: `SpecHold` in `production-answers.schema.json`, with the `reviewOf` that an
  approval sends. It is the `details` of a tool's refusal, the `hold` of the status and of its `spec`
  stage, and, by its code, a stage outcome's `reasonCode`.
- **A run under way ends.** It is asked when the work starts and never after. A call that waits its
  turn behind another has not started: it is asked when its turn comes. Of a render on a rented
  machine it is asked before a machine starts, and not again on it; a batch of which one is sent back
  while it waits its turn is refused whole, since nothing has started, and is asked again without it.
  A stage claimed before is completed as it would have been. The next one is refused.
- **What was built stays.** Nothing is deleted, and nothing is marked stale.

### What builds from the spec

Held, by the functions every build goes through, and so by the tools that call them:

| Tool | Where it is refused |
|---|---|
| `pva_build_timeline` | `studio/episode/src/episode-render.ts:210` |
| `pva_layout_sheet` | `studio/episode/src/layout-sheet.ts:105` |
| `pva_compose_video`, here, on another machine or on a rented one, its estimate too | before a machine is asked, `studio/agent/src/capability-tools.ts:2049`; as the render starts, `studio/episode/src/episode-render.ts:452`; before a rented machine starts, `capability-tools.ts:2130` |
| `pva_compose_videos`, each episode by itself: the others render | `studio/agent/src/rented-render.ts:516`, and in its turn `studio/agent/src/rented-render-tools.ts:103` |

Held, by the stage: `timeline` and every stage that depends on it, directly or not (`check`, `sheet`
and `render` of `series-production`, and what a series adds after them), at
`studio/runtime/src/execution/service.ts:960`. Every way to start one goes through there:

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
| Pictures, takes and their timing, pins, footage; the `pictures` and `takes` stages keep the refusal they had (`review`) | `capability-tools.ts:1083`, `:2394`, `:2512`; `studio/gateway/src/routes/sources.ts` | what a person mends with, and none is made of the spec's text by itself |
| `pva_check_episode` | `capability-tools.ts:2220` | reads, and writes nothing. It is how a spec is mended: it says whether the rewritten text loads, compiles and keeps the series' rules, before a person is asked to read it. The stage `check` does the same reading and is held, because it does more: it writes `series-check.json`, which a person reviews and which the sheet and the render stages go by, so it would put the refused text one step on |
| `pva_record_sheet_reading`, and the sheet's review by a person | `capability-tools.ts:2310`; `studio/gateway/src/routes/series-episode.ts:217` | a decision on a sheet that is there; the render is held whatever it says |
| `pva_propose_reference` | `capability-tools.ts:1948` | copies what was rendered for a person to sign, and makes nothing of the episode |
| `pva_compare_versions`, `pva_extend_episode`, `pva_compose_multitrack_video` | `capability-tools.ts:2341`, `:1829`; `studio/agent/src/long-extend-tools.ts:205` | work on videos and sounds that are there, and read no spec |
| Completing a stage claimed before; choosing among takes kept | `studio/gateway/src/routes/production.ts:399`, `:861` | a run under way ends; nothing is built |

A test holds that nothing in `studio/` or `integrations/` calls the renderer of a timeline or of its
sheet but those functions, and another that each of them refuses.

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
- A status may have `hold`, and its `spec` stage the same. While it does, a client offers no build
  and shows `hold.message`; `hold.stages` and `hold.tools` say what is held.
- A tool run a person starts ends `failed`, with `result.details.code` `spec-sent-back` and the whole
  `SpecHold` there, its `reviewOf` included, for the approval to send. The request that starts it is taken (`202`) as before: the refusal is the tool's.
- Contracts 0.33.0. The schemas are closed: a validator of an earlier version refuses a status with
  a `hold` and an outcome with the new code.

## Consequences

- An episode whose spec was sent back before this change, and never approved since, is held from the
  update on. Approving its spec frees it.
- The agent cannot free itself through the studio. It mends the spec, asks for the review and waits.
- A series that replaces the `timeline` stage by one of another id has no stage refused at its claim
  by this rule. One that builds is refused as it starts: its outcome is `failed` with the same `reasonCode`, and it
  costs the stage an attempt.
- After the operator's key is replaced, an episode approved with the old one after it was sent back
  reads as held in the status and the claims, as its approval reads as invalid: a person approves it
  again. The hold's sentence says so, as it says of an episode renamed that its approval was given
  under another name.

## Left open

- **A line written by hand.** A program with the user's own rights, the agent's shell among them, can
  write in the journal or take it away. Where no key is held, in the tools, an approval invented there
  is not told from a real one; the status and the claims tell it. That is the isolation of avg-qr4.8,
  as for every receipt.
- **A copy is another episode.** One made anew with the text of a spec sent back has a journal of its
  own, where nobody sent anything back.
