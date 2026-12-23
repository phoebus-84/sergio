---
name: rented-machines
version: "0.4.0"
description: Run heavy work on rented, disposable machines (RunPod GPU pods, AWS spot CPU instances) when the operator asks — which machine for which job with measured times and prices, sending whole batches to one machine, several runs at once on different machines, the budget, and always deleting the machine afterwards
inputs:
  - name: need
    type: string
    description: The work (renders, LivePortrait close-ups, songs, Wan clips, Blender shots, voices), how much of it, and whether the operator asked for a rented machine
outputs:
  - results:
      kind: directory
      description: What the run made, brought back into the unit's assets or output, never overwriting a file
capabilities:
  - llm
---

# Rented machines

The operator's own machines (ADR-0056, `library/.render/machines.json`) are always
there. Rented machines are started for one batch and deleted after it
([ADR-0060](../../docs/adr/0060-disposable-machines-run-batches-on-request.md)).
They cost money every second they live.

## When

- **Only when the operator asks** (names a rented machine or the cloud for this work).
  Never on your own initiative: the default is this machine and the operator's fixed
  workstations.
- Every run is approved by the operator with its estimate and cap: start-up + work, from
  the table below, and the machine's price per hour. The tools enforce it: called with a
  rented `machine` (or one a setting chooses) and no `approvedUsd`, they start nothing and
  answer with the machine, its price, the estimate and the cap. Check `pva_budget_status`,
  tell the operator the estimate and the cap and ask them to approve it, then call again
  with the same arguments and `approvedUsd` set to the cap the operator approved. The approved cap is the run's ceiling: reserved,
  and the machine is stopped and deleted when it has lived what the cap buys, less the
  three minutes its stop is billed. The least cap a tool accepts is the estimate and that stop. No standing
  rule replaces this; never set `approvedUsd` the operator did not approve.
- **Always say what is cheapest for this job right now**, and how long each option takes:
  this machine and the fixed workstations (free when they answer, see `pva_capability_status`),
  the rented machine the table gives (with today's price and stock from the scan below
  when the operator wants it current), and fal or another paid service. One short table:
  option, time, cost. Then recommend one, and let the operator choose if cheapest and
  fastest differ.

## Which machine for which job

The measured table — job, machine, time with the machine up, cost, the fixed workstation's
time, fal's price — is [docs/notes/cloud-machines.md](../../docs/notes/cloud-machines.md).
Read it before choosing. In short: GPU models (ACE music, LivePortrait, Wan, Animate, Qwen3-TTS, Blender Cycles) go to
a RunPod pod, the cheapest GPU that holds the model; long CPU renders go to an AWS c8a spot instance (fast cores,
not a GPU); a single Remotion render stays on a fixed workstation, and a batch of them too big for it goes to a
rented CPU machine (the table's Remotion section); MiniMax H3 only through fal.

## Batches, never one item per machine

Every start pays 1–5 minutes before any work. So:

- **Gather the whole batch first** — all the episodes to render, all the close-ups, all
  the songs (80–100 at once is normal), all the shots — and send it to **one** machine
  run. Split over several machines only when one would take too long; start them in
  parallel.
- Keep the machine full: the tools run items in parallel up to what it holds (GPU
  memory, real cores). Qwen3-TTS must run batched: one sentence at a time is slower than
  real time; `pva_synthesize_speech` provider `qwen` with `lines` batches them.

## Several runs at once

Independent jobs on different machines can run **at the same time**: a Blender scene on one
GPU, Wan clips on another, a Remotion render on a fixed workstation. Offer it to the
operator with the summed estimate and caps; if approved, start each in the background,
carry on with other work, collect results as they come.

- Wait only when a job needs another's output (a render that uses a Wan clip).
- The sum of the running estimates must fit the budget.

## How

Use the studio's tools, never ad-hoc scripts. They start a **new** machine, send the
inputs, run the batch, bring back only the results without overwriting, and **delete the
machine and its disk**, also on errors or interruption. Run in the background; follow the
progress; never leave a machine running. Remotion on AWS uses the studio's own engine
through `pva_compose_video` with `hosts`/`assembleOn` naming the started machine.

- Keys stay in the environment (`Runpod_Api_Key`, the AWS profile); never print them.

### Blender

The Blender tools (`pva_blender_render`, `pva_stage_shot`, `pva_rig_shot`, `pva_rig_sheet`)
run on a rented machine of `library/.render/machines.json` (one with a `provision` block
and the `blender` role) when you pass its name as `machine`:

- `pva_blender_render` with `batch: [{ sceneId, blendPath, mode?, settings? }, …]` renders
  every scene of the episode on **one** machine: gather them first.
- The tool works out the estimate (start + 30 s per round of jobs + frames, from this
  library's measured runs, else a slow first guess) at the machine's `maxPerHour`; without
  `approvedUsd` it stops there and answers with it. With it, it reserves the approved cap
  in the unit's budget (refused when even the estimate does not fit), which is also the
  run's time limit: the machine is stopped and deleted when the cap runs out. Then it starts the
  machine, installs the engine and the pinned Blender (sha256 checked), renders the Eevee
  scenes side by side (3 per GPU unless the machine's `eeveeProcesses` says otherwise;
  Cycles one at a time), brings each result back checked, and **deletes the machine**,
  also on an error or Ctrl-C.
- Its answer has `rented`: machine, type, region, seconds, price per hour, cost, and the
  ledger it was recorded in. Every rented run is in `pva_budget_status` under
  `rentedMachines`; a run tied to no unit is in the library's ledger (`pva_budget_status`
  without channel, series and episode).
- If the machine could not be shown deleted, the reservation stays open ("machine may be
  running") and the lease is kept. `pva_capability_status` lists rented machines as
  "started on request" and any leftovers (leases, instances the providers list as ours)
  with age and cost so far, and the `machines` field of `pva_budget_status` (library or
  episode) warns about them, naming the command. Stopping one is the operator's: tell them,
  with the lease's id, to run `sergio machines stop <lease>`, which deletes the machine and
  settles its real cost against the open reservation (`sergio machines` alone lists
  everything left, and says which leases a live run still holds).

### ComfyUI workflows: through `pva_comfyui_run`

A rented machine with a `provision` block and the `comfyui` role (optionally `comfyRef`,
`launchArgs`, `port`; never `url`) runs workflows when you pass its name as `machine`:

- Put every run in `batch: [{ name, inputs, workflow?, folder? }, …]`: ONE machine is
  started for the whole batch. Every run is checked before anything is rented (inputs,
  names, the outputs' places).
- Only the models the batch's workflows declare are downloaded, each once, from the `url`
  each declares (checked against its `sha256`); a model without a url refuses the batch,
  nothing is guessed. Packs come from their declared `repo` at their `ref`.
  `pva_comfyui_workflows` with a workflow name says whether it is ready for a rented
  machine.
- The estimate comes first (start ~5 min + runs, from measured runs, else the workflow's
  `rented.secondsPerRun`, else its job type's estimate): the operator approves a cap, the
  call carries it as `approvedUsd`, then it is reserved in the unit's budget. Two prompts are on the server at a time, so the GPU never waits; each result is
  written with its receipt (naming the machine and lease) as it comes back; a run that
  fails does not stop the others. The machine is deleted after, its cost in the ledger.

### Speech: `pva_synthesize_speech` provider `qwen`

With a rented machine (`machine`: a GPU machine with the `heavy-gpu` or `comfyui` role) and
`lines: [{ sceneId, text, voice | referenceAudioPath + referenceText + voiceConsentPath,
language?, instruct?, seed? }, …]`, Qwen3-TTS speaks every line in one machine run:
qwen-tts and the checkpoints at the revisions packages/voice pins, the lines of a mode and
seed in one batched call (RTF ~0.7 on an RTX 2000 Ada, ~3 min start). Each take is written
as `artifacts/narration/<sceneId>.wav` + `.synthesis.json`, as the local worker's are;
register and align them as usual. Gather the whole narration first.

The operator chooses per call: `qwen-local` (this machine's worker), `comfyui-qwen` with
`machine` naming a fixed workstation (its ComfyUI), `qwen` with a rented machine, or
`elevenlabs` (paid). Never switch provider on your own.
### Remotion: through the tools

A rented machine of the machines file with a `provision` block (an AWS CPU instance, e.g.
`c8a.24xlarge` spot) and the `remotion` role renders episodes:

- **One episode**: `pva_compose_video` with `host: "<machine>"` (drawn and assembled on
  it), or `hosts: [...]` with it among fixed workstations (assembled here unless
  `assembleOn` names it), or no machine at all when `executors.render` names it. One rented
  machine per render.
- **A batch**: `pva_compose_videos` with `channel` + `series` (every episode) or
  `episodes: [...]` (slugs, or `channel/series/episode`), on **one** machine start.
  `maxMachines` (default 1) lets the planner start several together when a machine more
  cuts the time by a fifth; `episodesAtOnce` (default the role's `episodesAtOnce`, else 1)
  renders episodes side by side on one machine instead of one after the other.
- **Estimate first**: call with `estimateOnly: true`, say the plan (machines, episodes on
  each, time, cost at the cap) and whether the machine starts from this installation's
  prepared image (about a minute) or installs the engine at start (3–4 minutes more), ask
  the operator to approve it, then run with `approvedUsd` (the batch's cap, shared between
  its machines). Every episode is checked before anything starts (series rules, layout sheet): one
  that would be refused never pays.
- Each episode renders exactly as here (its own `output/`, audit, `current.json`) and pays
  its share of its machine's real cost by its seconds of video, in its own ledger. The
  machine is **always deleted**; a machine that fails fails only its own episodes.
- **The prepared image** belongs to the installation, and it is the operator's to build:
  `sergio machines image <machine>` says whether it still matches render-worker's
  `setup.sh` and `engine.env`, what building it takes and costs (about 15 min and $0.50
  once, plus ~$0.40 a month) and the cap to give; `sergio machines build-image <machine>
  --approved-usd=<cap>` builds it (a clean machine, the engine installed and checked, the
  image taken with a reboot, the builder deleted, its cost in the library's ledger). When a
  batch would start from no image or a stale one, say so with the estimate's two numbers
  (with and without the image) and name the command; never build it yourself. Without an
  image every start installs the engine, which works, only slower.
- The engine's tabs are sized on the machine's real CPUs (48 tabs, 48 browsers on 96
  vCPU, measured best); the role's `concurrency`/`browsers` override it.

### Default executors

Where a job runs when the call does not say comes from settings, never from code:
`executors:` in the series' `settings.yaml` (a film's scene), then the channel's, then
`library/.render/executors.json` (`{ "executors": { "blender": "cloud-gpu" } }`). The job
types the tools read: `blender`, `comfyui`, `speech` (provider `qwen` only), `render`
(Remotion: `{ "executors": { "render": "cloud-render" } }`). The call's `machine` (or
`host`/`hosts`) wins. A default that names a rented machine only chooses the machine: each
run still needs the operator's approval with its estimate and cap, and the tool starts
nothing until the call carries `approvedUsd`, as above.

### Declared jobs: `pva_run_job`

A job a channel kit (or the studio) declares in a `<name>.job.yaml` runs anywhere with
`pva_run_job`: a kit's `jobs/` folder next to its tools (`<channel>/kits/<kit>/jobs/`),
a channel's `jobs/`, or the studio's (`liveportrait-video`). The declaration says what
to install, which files of a unit to send, the command per unit, the results to bring
back (and when: at the unit's end, once settled, or as the tool lists them done), how many
processes a machine holds (from its real cores and GPU memory) and an optional last step
here (a join). References: `studio/agent/jobs/examples/` (a CPU-only long, a kit's
stills tool). Declared jobs are for tools that have no tool of their own: a kit's tools, and
the studio's LivePortrait. A studio engine (Blender, ComfyUI, speech, Remotion) runs through
its own tool with `machine`, never through a job.

- **Gather the batch**: `units: [{ id, dir?, outputDir?, params }]`, all of them in one
  call (80–100 songs, every close-up, every long to draw). `dir` defaults to the episode's
  folder; results land in `outputDir` (default `<dir>/output`), never overwriting.
- **Where**: `executor` = `"local"`, a fixed workstation (ssh; its `heavy-gpu` GPU lock is
  held for a GPU job; system packages are only checked there, never installed), or a
  rented machine with the job's role (`heavy-cpu`/`heavy-gpu`). Without it, the series',
  channel's or library's `executors` setting for the job's name, then its role.
- **A job's name** runs the studio's job when the studio has one: a library job of the
  same name is listed as `shadowed` and runs only by its path. A library job's shell that
  would run on this machine (all of it with `local`, its final step with any executor)
  runs only when the call carries `approvedLocalShell: true`: without it the answer says
  what would run here; show it to the operator and ask. Nothing checks that you did: never send
  it without their yes. A setting may choose `local`,
  never approve it.
- **What it reads is declared**: while the channel or film keeps a picture as a reference
  only, no job that would read it starts, and one that runs on this machine is refused when a
  text it takes is none of its `inputs`, or it has none: name what it reads there, and put a
  free text (a title) in a file of the unit that `inputs` names.
- **No executor and no setting**: nothing runs; the answer is `plan` — every executor with
  time and cost (this installation's measured runs, else the shipped estimates, a rented
  machine at its cap), cheapest and fastest, plus fixed workstations not measured yet.
  Say it to the operator as the short table, recommend one, call again with `executor`.
  `action: "plan"` asks for it on purpose.
- **Rented**: called without `approvedUsd`, it starts nothing and answers with the
  estimate and the cap; tell the operator, and call again with `approvedUsd` once they
  approve. The estimate is checked against the budget first (refused, nothing started),
  then the same door as Blender (`runRented`): reserved, started, installed while the
  inputs stream, units side by side, results streamed back, always deleted, real cost
  settled. It runs **in the background**: the call returns a `runId`; ask
  `action: "status"` with it. `wait: true` holds the call until it is done.
  `action: "cancel"` with the `runId` stops it: the machine is deleted and what it lived is
  settled (a machine that cannot be shown deleted keeps its reservation open, as above). A
  status of `unknown` means the studio process running it stopped (a restart): its machine
  **may still be running** — the status names its lease; tell the operator to run
  `sergio machines` (whether it runs) and `sergio machines stop <lease>` (deletes it and
  settles its real cost against the reservation the lease names, open until then). A status still `running` with a note about another process is Pi's or the MCP
  server's run: cancel it there.
- **Pinned bytes on a rented machine**: a declaration runs there only when every download
  has its `sha256` and every `git` clone a full commit as `ref`; otherwise it is refused
  before anything starts. Pin model weights to a revision too (Hugging Face: the repo's
  `sha`; a file's sha256 is its LFS oid). A param placeholder goes outside quotes
  (`--title {{title}}`, never `"{{title}}"`); `kitRoot` stays inside the kit.
- **Typed params**: every param is `string` (the default), `integer`, `number` or `enum`,
  and every unit's values are checked before anything starts. A param used in arithmetic
  (or as the planner's `amount`) must be `integer` or `number`; a string never holds
  `name[`. A declaration that breaks this is refused with the reason.
- Every run is measured (`.render/executor-measurements.json`), so the next plan is from
  this installation's numbers.

### What has no tool yet

Wan turbo and Wan Animate (outside the `wan22-ti2v-5b` workflow) and a kit's tool nobody
has declared as a job do not run on a rented machine through the tools. Tell the operator,
and run them where the tools can (this machine, a fixed workstation, fal), or declare the
kit's tool as a job.

At the end, check nothing of yours is left running and say what it cost.

## Looking for better machines

When the operator asks to check for better or cheaper machines:

1. **Scan** (free): read the providers' catalogs — RunPod GPU types with price and stock,
   AWS spot prices per type and zone — and compare them with the table. Rank by cost per
   unit of work (a song, a second of video, a frame), not price per hour; say which
   candidates could beat the current choice for which job, and why.
2. **Test** (paid, after the operator's go and a stated cap): run that job type's
   reference benchmark — the same small input every time, kept with the operator's
   measurements — on each candidate.
   New providers, new models, new regions or countries are candidates like any other:
   include them in the scan when the operator names them, and respect the regions a
   machine entry allows (a model's licence or the operator's data may exclude some).
3. **Adopt**: if a candidate wins, update the table and propose the change of machine for
   that job. Never switch without a test.

## Afterwards

Add what you measured — new machine, new model, a better setting — to the table, so the
next agent starts from it.
