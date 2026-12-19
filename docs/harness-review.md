# Harness review: multiple workflows and meaningful human direction

## Verdict

Keep the reusable-package / studio boundary, filesystem artifacts, provider-neutral
capabilities, pipeline manifests, and Pi as creative director. **Do not rewrite
these foundations.** The highest return is making the actual execution paths obey
the contracts already described in the architecture, then making shots and human
handoffs first-class. Adding more prompts or providers alone will not do that.

This is a source-level review, not an assertion that every browser journey was
exercised. Findings below distinguish working primitives from integration gaps.
The current system should **not be advertised as policy-enforced unattended
production**. Pi-directed automation and human-guided production are useful today,
but the end-to-end enforcement story is incomplete.

## Since this review

Faults found after it and closed in the release being prepared (0.2.0; the
[changelog](https://github.com/phoebus-84/sergio/blob/main/CHANGELOG.md)
has each in a line). They bear on the findings below without closing them:

- **Two writers of one cut.** The gateway and the agent could both read a
  revision, both pass the check and both write the next; the read, the check
  and the write are now held by a lock, and `pva_edit_cut` must name the
  revision it read.
- **Events from files.** An edit by the agent now shows in an open editor and
  a stage that moved reaches the event stream: the gateway reads both from
  the files that changed, whoever wrote them.
- **Source identity.** A file replaced by other bytes of the same length,
  with its date put back, no longer counts as unchanged.
- **Renders.** One render of a film at a time, refused rather than queued; a
  render that finishes late no longer takes a newer one's place; a render's
  journal line that cannot be written is kept and written at the next one.

None of this changes the verdict, or the items the findings below name as
not addressed.

## Changes delivered with Blender

- `@av/blender`: editable scene building; Eevee/Cycles still/animation rendering;
  explicit GPU selection; immutable attempt directories; provenance; cancellable
  subprocesses; image-sequence-first MP4 encoding; Poly Haven acquisition.
- Dedicated studio tool module rather than expanding the 1,279-line
  `studio/agent/src/capability-tools.ts` monolith.
- `scene.create` / `scene.render` vocabulary + generated binding; component and
  optional local-3D profile; `blender-animation` Pi-directed shot workflow.
- A technique skill covering bpy, CLI, keyframes, Geometry Nodes, Asset Browser,
  Poly Haven, renderer choice, preview review and native-file handoff.
- Skill discovery now reads the composed `.pi/skills` location, accepts flat
  Markdown, reads frontmatter, uses layout-2 series paths, and scopes overrides
  explicitly. Catalog lookup refreshes after human edits instead of caching forever.
- `doctor` now rechecks requirements instead of reporting stale `composed.json`
  readiness. Composition and diagnostics share probes, including `BLENDER_BIN`.
- Quiet composition no longer hides configuration problems with a success exit.
- Root `check` now includes full contract schema/vocabulary/binding checks and
  built-in pipeline linting. Previously a missing capability fixture could pass
  the ordinary root tests. Readiness probes also have their own regression tests.

The new tools create **candidates**, not approved stage completions. No claim is
made that the legacy gateway executor now runs arbitrary workflows, that Python
is sandboxed, or that a render survives an agent-process crash.

## Highest-impact findings

### P0 — Reviews can be fabricated by the implementation

**Evidence (the handlers were deleted by avg-qr4.1, and the file that held them
by avg-qr4.4):** `studio/gateway/src/runtime/executor.ts`, `handleSafetyReview` and
`handleContinuityCheck`, *used to* construct literal findings about a wolf, eight scenes,
and passing character/color/lighting checks. They do not inspect the episode.
The dispatcher labels successful handler returns `completed`, even when a handler
returns an empty output list. A report file is not proof a review happened.

**Change:** remove these handlers from production execution or fail explicitly
with `review_required`. Real review results must name the exact artifact hashes,
checks performed, evidence, reviewer and decision. An unavailable reviewer means
blocked/not-reviewed, never an invented pass. Keep sample reports only in fixtures.

**Acceptance:** an unrelated episode cannot receive the wolf report; missing
media/checker cannot pass QA; changing a reviewed artifact invalidates the review.

### P0 — Runtime invariants exist in modules but are bypassed by active paths

**Evidence (fixed, avg-qr4 "CLI and agent on the execution service"):**
`studio/runtime/src/cli.ts`, `cmdStatus`, *used to* infer completion from
output-file existence and emit a zero-consumption budget; it now replays the
episode journal through `ExecutionService.status`, and reports the journal's
spend ledger as its budget (avg-91o, below). `cmdRun` *used to* select the first
stage missing outputs without driving the lease/state-machine/policy engine; it
now claims a stage through the service, takes a real lease, and prints the
`vpr complete` line that closes it. `cmdRerun` *used to* return an empty plan;
it now plans through the same service, and refuses `rerun-affected-downstream`
by name rather than planning nothing (avg-33r).

`studio/gateway/src/runtime/executor.ts` *used to* produce artifacts directly
using a hard-coded stage-name registry, contrary to ADR-0027. Since avg-qr4.4 it
is gone: the four stages it performed are `@studio/adapters` descriptors,
matched to stages by capability and output contract rather than by stage id,
and the gateway composes the execution service with that dispatcher and writes
no artifact itself. `studio/agent/src/pipeline-tools.ts` *used to*
describe tools as executing/waiting while the runtime run command chiefly
returned stage instructions; its `pva_run_stage`, `pva_claim_stage` and
`pva_complete_stage` now go to the gateway's claim/complete routes, which are
the same execution service the CLI uses. There is one reading of “run” on
those paths. The CLI still claims rather than performs, because the adapters
depend on the runtime and not the reverse.

**Change:** one execution service shared by agent and browser:

```text
resolve immutable plan → validate inputs + authorization + budget
→ lease attempt → dispatch editorial work to Pi / capability work to adapter
→ validate outputs → record candidate → satisfy review gate
→ atomically select accepted output → invalidate dependent selections
```

Keep the gateway a transport. Use the existing engine primitives, not a third
state machine. File existence is discovery, not completion. Unknown executors,
empty required outputs, expired leases and missing budget reservations fail closed.

**Acceptance:** CLI and browser produce the same events/state; dependency failure
blocks downstream work; two sessions cannot select conflicting outputs; restart
recovers the same attempt; dry-run performs no production writes or paid calls.

**Candidates and selection (avg-qr4.6):**
the "record candidate" and "atomically select" steps now exist at stage
granularity.
- `complete()` keeps a read-only copy of every accepted attempt under
  `attempts/<stage>/<attempt>/` and records its hashes.
- The selected take is a journal record. `select()` writes it under the stage
  lock, with a compare-and-swap on the take the caller saw, so a second session
  is refused rather than silently winning.
- Selecting a different take marks the stages that depend on it stale.

**Budget reservations (avg-91o):** the CLI
and the gateway each used to configure a budget guard that said yes to
everything, and the in-memory `BudgetLedger` had no callers. The money was
spent inside Pi's tools, where no stage-level guard could see it.
- A paid call now reserves its estimate in the journal before reaching the
  provider, and settles or releases it afterwards. The check and the append
  happen under the episode's budget lock, so two sessions cannot both spend the
  last of the budget.
- `JournalBudgetGuard` refuses a stage that declares a paid capability once
  committed spend reaches the limit. `/budget`, `vpr budget` and `vpr status`
  report the same ledger.
- Releasing an open reservation is the operator's alone.
- Not addressed: Pi still holds `FAL_KEY`, and spend lines are unsigned, so a
  deliberate same-user bypass remains with avg-qr4.8.

### P0 — “Human approval” needs an authenticated, revision-bound origin (addressed for the API and Pi's shell by accident; deliberate same-user access remains with avg-qr4.8)

**Evidence (fixed, avg-qr4.3 "authenticated, revision-bound approval"):**
Pi *used to* have `pva_approve`; runtime `cmdApprove` wrote `actor: "human"`
regardless of who invoked the command, and the decision was not bound to an
output hash. Pi now has `pva_request_approval` instead: the gateway resolves
Pi's token to the `agent` principal, and `ExecutionService.review` downgrades
an agent's decision on a `review: human` stage to a request rather than a
grant. A receipt is signed only when the caller holds the operator key, and it
binds the stage's plan hash, output hashes, episode and note — a changed
source, camera, timing or render setting invalidates it, and so does copying
it into another episode.

**What is addressed, and what is not.** Addressed: the API path (Pi's token
can only request, on every review level), journal tampering (an unsigned or
altered human line does not verify), and Pi's shell resolving as the operator
*by accident* (the gateway spawns Pi with `AVG_HEADLESS=1`, and `vpr` then
never reads the key). Not addressed: a same-user process that deliberately
reads the operator key file, or unsets `AVG_HEADLESS` first, can still sign
as the operator. The key file is the boundary, and isolating Pi from it is
avg-qr4.8's OS-isolation work.

**Change (done):** distinguish agent assessment, policy auto-acceptance and
actual human approval. The browser/TUI/CLI supply authenticated approval
receipts bound to plan/attempt/artifact revisions. Pi may request an approval,
not mint a human one. Authorization is enforced at `ExecutionService.review`,
the one place that writes a review event, not solely in a skill prompt.

**Acceptance:** an agent-only call cannot satisfy a human gate; a stale receipt
cannot authorize a new expensive render; print/headless mode stops with an explicit
approval request rather than assuming yes.

### P1 — Capability addition is a distributed manual process

**Evidence:** vocabulary schema + mirror + generated TypeScript; composition
manifest + profiles; package exports/dependencies; agent registration; skills;
pipeline declarations; diagnostics and tests. `studio/agent/src/agent.ts` also
contains a static `CAPABILITIES` list. (Partly addressed, avg-qr4.4:
`studio/adapters` holds declarative descriptors for the stages the execution
service performs itself, and a conformance test cross-checks them against the
vocabulary and the built-in pipelines. Readiness, estimates, jobs, tools,
skills and bindings are not in the descriptor yet, and Pi's capability tools
are not adapters.) Before the Blender change, the agent/gateway
TypeScript paths did not consume `composed.json`, despite documentation saying
they did. Tool availability and installed capability readiness could disagree.
The old contributing guide also prohibited multiple providers, while compose
already supported explicit `defaultProviders`.

**Change:** a declarative **studio adapter descriptor**, leaving packages reusable:

```ts
// Proposed, not an API implemented by this change.
{
  capability: 'scene.render', version: '1.0.0', provider: 'blender',
  inputSchema, outputSchema, validateOutput, probe, estimate,
  submit, poll, cancel, recover,
  tools: ['pva_blender_render'], skills: ['blender-scene'],
  resources: { gpuSlots: 1 }, effects: ['local-process', 'filesystem']
}
```

Generate discovery/health/tool metadata from these descriptors, cross-check them
against contracts in CI, and lazy-load tools by the selected workflow. Separate
**known**, **installed**, **ready**, **selected** and **authorized**; never silently
replace an unavailable provider. Permit multiple providers and choose bindings
explicitly per shot/run. See the corrected [contributing checklist](contributing.md).

**Acceptance:** adding a provider needs a package and one studio descriptor;
unbound/unknown capabilities and missing skill resources fail CI; an unselected
provider is not accidentally called or billed.

### P1 — Make workflows compose at the shot level

**Evidence:** the built-in narrated pipeline requires `terminal.record` and a
terminal stage even when no terminal scene exists. Several inherited pipelines
still converge on the illustrated/narrated path. The typed video composer supports
more than the legacy agent composition helper, which follows an image-concat path.
Blender animation is not an image, and optional input files do not make a required
stage/capability optional.

**Change:** a shared shot/sequence plan with explicit visual-source choices:
`still`, `generated-video`, `blender-scene`, `motion-graphic`, `terminal`, or
`imported-media`. Expand each choice into a small versioned subgraph. Freeze that
expanded DAG for a run; support conditionals/foreach at planning time rather than
letting an LLM silently mutate a running graph. Normalize results to a media-clip
contract; route all editing through the typed timeline/compiler.

Suggested workflow families:

| Workflow | Production route | Useful intervention points |
|---|---|---|
| Narrated explainer | brief → script → selected visuals + voice → edit | script, voice audition, cut |
| 3D product/educational animation | shot plan → scene → playblast → final → edit | camera, materials, motion |
| Mixed documentary | research → shot plan → imported/generated/3D clips → edit | sources, shot selection, cut |
| Code tutorial | repository analysis → selected terminal/code/diagram shots → edit | commands, technical accuracy |
| Artist-led production | supplied source → preview → feedback revisions → final | native editing at every phase |

**Acceptance:** a Blender-only shot does not require fal/MLX/VHS; a mixed sequence
accepts native videos without flattening them to stills; changing one camera
rerenders that shot and its downstream edit, not all narration.

### P1 — Human direction must be durable production data, not just chat

The gateway already has steering/follow-up and review-thread primitives. Preserve
those, but distinguish “send the agent a message” from “lock this approved shot.”

**Change:** per-stage/per-shot execution policy and selection records. Human work
uses the same artifact contracts as automation: imports, native `.blend`/timeline
sources, immutable revisions, preview comparisons, explicit selected take, edit
locks, handoff/resume, and reasons for rejection. Feedback should anchor to a frame,
shot, object/camera/material or timing beat where possible. Do not silently
recreate an artist's edited scene from an old script.

| Mode | Intended behavior after enforcement work |
|---|---|
| Autopilot | Execute an approved plan within resource/license limits; evaluate automatic gates; stop on hard blockers |
| Guided | Generate alternatives and previews; wait at chosen decision points; continue from the selected revision |
| Manual | Execute only the requested stage/shot operation; native-app editing and approval drive continuation |

These are policies over the **same graph**, not three divergent implementations.
Allow a mostly automatic production with one heavily art-directed sequence.

**Acceptance:** a person can change the camera in Blender and resume without the
agent overwriting it; controls show which take/settings are approved; changed
upstream inputs invalidate only affected decisions; switching modes preserves work.

**Partly addressed (avg-qr4.6):**
- **Done.** The selected take is durable data. An operator's selection is
  signed and locks it: a later attempt is kept as a candidate, and the
  operator's take is put back rather than overwritten. `status` names the take
  each stage stands on.
- **Not done.** Per-shot takes, previews and comparison, and a selection UI
  remain step 4.

### P1 — Long jobs need workers, not blocking tool calls

**Evidence:** many existing capability tools use `spawnSync`/`execSync` and ignore
AbortSignal. That blocks feedback while rendering. Blender's new adapter uses
async subprocesses and retains frames, but still runs inside the agent lifetime.

**Change:** persist job IDs before execution; isolate local workers; bounded GPU
slots, CPU/memory/time/disk budgets, cancellation, heartbeats, incremental frame
progress, resume/reconcile after restart. Keep provider job state separate from
stage selection. First implement local workers; use the same job contract for a
render farm later. Queue independent shots, not simultaneous GPU-overcommitting
renders. Do not immediately add a large distributed scheduler.

**Acceptance:** browser disconnect does not kill/repeat a paid render; stopping a
job stops its process tree; partial frames are reusable only when source/settings
hashes match; stale worker results cannot replace newer selected takes.

### P2 — Validation, trust and QA need to scale with media types

- New shot pointer JSON artifacts are documented conventions, not yet dedicated
  canonical schemas. Formalize source/dependency manifests before generic worker
  recovery and fine-grained staleness depend on them.
- The agent's path guards (`studio/agent/src/trust-guards.ts`) decide on a
  path's real place since #280: a symbolic link that leads out of the unit is
  refused, and so is one that leads to another unit; a unit's own folder that
  is a link to another unit inside the library stays allowed, and the guard
  then holds paths to that unit. A file a tool writes is guarded as a file
  path right before the write (`writePlace`, or `writePlaceSync` in code
  that cannot wait), and a paid tool places what it will write before it
  spends. A file sent to a provider is read with `readCheckedFile`: on Linux
  the open file's place is asked of the kernel (`/proc/self/fd`), so a link
  swapped in and back during the read cannot get an outside file through.
  What is left open:
  - On macOS and Windows the check is by path and inode, and the race is
    open there: a swap loop got 65 outside reads through it in review.
  - A hard link inside a unit to a file outside is a file of the unit,
    everywhere.
  - Library records written by names built from the library root, not
    guarded: a job run's record (`studio/agent/src/job-tools.ts:569`), a
    rented machine's unsettled stop (`studio/agent/src/rented.ts:617`), an
    issue report (`studio/agent/src/issue-report.ts:268`).
  - A batch result's own subfolders under its guarded output folder
    (`packages/jobs/src/job-run.ts:471`).

  Blender's adapter adds its own realpath checks, but explicit Python still needs OS
  isolation for untrusted execution. Do not claim that `--disable-autoexec` is a
  sandbox. Control network access and add-on allowlists in the worker boundary.
- Record complete dependencies (textures, linked libraries, fonts, audio, caches,
  version, engine/device, color management, seeds, rights). Packing images alone
  does not make every `.blend` portable.
- QA profiles must distinguish silent 3D shots from narrated explainers and
  social output. Technical decoding, visual review and narrative/safety review
  are separate evidence types. Golden frame tests need tolerance across GPUs.
- Test the actual shipped extension and browser/CLI flow against fake providers,
  then opt-in real smoke tests. Do not let “tests of a helper pass” stand in for
  “a user can finish this workflow.”

## Recommended sequence

1. **Trustworthy execution:** remove fabricated reviews; enforce authenticated
   revision-bound approval; connect run/status/rerun to one engine.
2. **A thin adapter registry:** generate discovery and readiness, add conformance
   tests, migrate one existing provider and Blender before generalizing further.
3. **Shot contract and typed editing:** prove Blender + still + terminal + sound
   in one short sequence; exclude irrelevant capability requirements.
4. **Artist handoff/selection UI:** compare previews, lock takes, import edited
   native sources, targeted reruns. Build on the existing review/steer mechanisms.
5. **Durable workers and budgets:** cancellation/recovery/local GPU scheduling,
   then remote rendering only when local production proves the abstraction.

The `bd` CLI was unavailable during this review, so these are prioritized findings
and acceptance criteria, not claimed Beads tasks. Create durable issues for each
workstream when project task tracking is available.
