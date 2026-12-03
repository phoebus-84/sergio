---
name: rented-machines
version: "0.3.0"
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
  the table below, and the machine's price per hour. Check `pva_budget_status`, then ask
  with `pva_request_approval`. No standing rule replaces this.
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
a RunPod pod, the cheapest GPU that holds the model; long CPU renders, and Remotion batches too big for the fixed
workstation, go to an AWS c8a spot instance (fast cores, not a GPU); MiniMax H3 only through fal.

## Batches, never one item per machine

Every start pays 1–5 minutes before any work. So:

- **Gather the whole batch first** — all the episodes to render, all the close-ups, all
  the songs (80–100 at once is normal), all the shots — and send it to **one** machine
  run. Split over several machines only when one would take too long; start them in
  parallel.
- Keep the machine full: the scripts run items in parallel up to what it holds (GPU
  memory, real cores). Qwen3-TTS must run batched (`QWENTTS_BATCH=1`): one sentence at a
  time is slower than real time.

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
- The tool works out the estimate (start + frames, from this library's measured runs,
  else a slow first guess) at the machine's `maxPerHour`, reserves it in the unit's budget
  and refuses when it does not fit. The reservation is also the run's time limit: the
  machine is stopped and deleted when the reserved money runs out. Then it starts the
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
  with age and cost so far; `pva_rented_machines` lists them and stops a lease the studio
  started, settling its real cost against the open reservation.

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
  the operator to approve it, then run. Every episode is checked before anything starts (series rules, layout sheet): one
  that would be refused never pays.
- Each episode renders exactly as here (its own `output/`, audit, `current.json`) and pays
  its share of its machine's real cost by its seconds of video, in its own ledger. The
  machine is **always deleted**; a machine that fails fails only its own episodes.
- **The prepared image** belongs to the installation. `pva_rented_machines` action
  `image` with `machine` says whether it still matches render-worker's `setup.sh` and
  `engine.env` and what building it takes and costs (about 15 min and $0.50 once, plus
  ~$0.40 a month); `build-image` with `confirm: true` builds it, **only after the operator
  agreed** to that cost (a clean machine, the engine installed and checked, the image taken
  with a reboot, the builder deleted, its cost in the library's ledger). Never build on your
  own; without an image every start installs the engine, which works, only slower.
- The engine's tabs are sized on the machine's real CPUs (48 tabs, 48 browsers on 96
  vCPU, measured best); the role's `concurrency`/`browsers` override it.

### Default executors

Where a job runs when the call does not say comes from settings, never from code:
`executors:` in the series' `settings.yaml` (a film's scene), then the channel's, then
`library/.render/executors.json` (`{ "executors": { "blender": "cloud-gpu", "render": "cloud-render" } }`).
The keys are job types: `blender`, `render` (Remotion), … The call's `machine` (or
`host`/`hosts`) wins. A default that names a rented machine only chooses the machine: each
run still needs the operator's approval with its estimate and cap, as above.

### Other jobs

Speech, ComfyUI workflows, Wan/Animate, LivePortrait and ACE do not run on a rented machine
through the tools yet. Tell the operator, and run them where the tools can (this machine,
a fixed workstation, fal).

At the end, check nothing of yours is left running and say what it cost.

## Looking for better machines

When the operator asks to check for better or cheaper machines:

1. **Scan** (free): read the providers' catalogs — RunPod GPU types with price and stock,
   AWS spot prices per type and zone — and compare them with the table. Rank by cost per
   unit of work (a song, a second of video, a frame), not price per hour; say which
   candidates could beat the current choice for which job, and why.
2. **Test** (paid, after the operator's go and a stated cap): run that job type's
   reference benchmark — the same small input every time, from the production tests the
   table cites — on each candidate.
   New providers, new models, new regions or countries are candidates like any other:
   include them in the scan when the operator names them, and respect the regions a
   machine entry allows (a model's licence or the operator's data may exclude some).
3. **Adopt**: if a candidate wins, update the table and propose the change of machine for
   that job. Never switch without a test.

## Afterwards

Add what you measured — new machine, new model, a better setting — to the table, so the
next agent starts from it.
