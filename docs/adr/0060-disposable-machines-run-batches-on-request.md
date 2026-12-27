# ADR-0060: Rented machines are declared like the others, started only on request, and fed whole batches

## Status

Proposed (2026-11-29), revised 2026-12-08. Builds on [ADR-0056](./0056-machines-are-declared-once.md) (machines
declared once, tools route by them) and [ADR-0055](./0055-comfyui-is-a-generic-local-generation-backend.md)
(ComfyUI as a generic generation backend). Measurements behind it:
[docs/notes/cloud-machines.md](../notes/cloud-machines.md).

Implemented:

- `@av/machines`: the `provision` block of `machines.json`; the providers `runpod` and `aws` behind one
  interface, others registered by name; leases, leftovers and `withRentedMachine`, which always deletes the
  machine; every machine's own time limit kept by the provider too; the installation's prepared images
  (record, build, retire, delete); the batch planner and its measurements.
- `@av/jobs`: a tool declared once as a job, checked so that no value runs as code, run unit by unit on any
  executor.
- The studio's tools: one budgeted door (`runRented`, `studio/agent/src/rented.ts`) for Blender
  (`pva_blender_render`, `pva_stage_shot`, `pva_rig_shot`, `pva_rig_sheet`, `pva_make_face`), ComfyUI workflows
  (`pva_comfyui_run`), Qwen3-TTS speech (`pva_synthesize_speech` provider `qwen`), Remotion (`pva_compose_video`,
  `pva_compose_videos`) and declared jobs (`pva_run_job`); default executors in settings; the operator's approval
  checked by every one of them.
- The operator's command, `sergio machines`: what may still run and what it cost, stopping and settling a lease,
  the prepared images (state, build, retired ones deleted).

Not yet: a Remotion batch run live on a rented machine through the tools (tested with fakes; the prototypes ran
it), the Remotion measurements on rented Ryzen machines (see *Remotion* below), and the scan for better machines.

## Context

The operator's fixed workstations (ADR-0056) are always there. Rented machines are not: a RunPod GPU pod or an AWS
spot instance exists only while it works and costs money every second it lives. Measured on 2026-11-29:

- GPU models (ACE-Step music, LivePortrait, Wan 2.2 and Animate, Qwen3-TTS) run well on a RunPod pod of
  0,57–1,09 $/h; each run pays a fixed start (pod, install, model download: 1–5 min) and then little per item
  (ACE: 15 s per 3-minute track; LivePortrait: 20–30 s per close-up).
- Remotion wants fast CPU cores, not a GPU. One render on an AWS c8a.24xlarge spot (96 cores) draws a short in
  29 s plus a start of minutes, against 14 s on the fixed workstation: for a single render the rented machine
  loses. It pays for a batch, when many renders share one start and the fixed workstation would be busy for
  hours.
- Long CPU renders go to the same AWS family: a CPU-only Python long of 90 minutes of video took ~24 min for
  ~0,60 $ on one c8a spot instance, against ~56 min on the fixed workstation.

Until then this lived in prototype scripts in the operator's library, outside the tools: machine types, images,
GPU lists and prices written into shell scripts, one script per job, one job per machine, no budget, no
provenance. The operator also needs to send **many jobs at once**: all the episodes of a series to render,
dozens of close-ups for LivePortrait, 80–100 songs for ACE. One machine per job would pay the fixed start
every time and leave most of the machine idle.

## Decision

**A rented machine is a machine of `machines.json` with a `provision` block. The tools start it only when the
operator names it and approves what it may cost, give it a whole batch, keep it full, and delete it when the
batch is done. Nothing about providers, types, images or prices is written in code.**

### Declared, not coded

```json
{
  "machines": {
    "aws-render": {
      "provision": { "provider": "aws", "type": "c8a.24xlarge", "market": "spot", "zones": "auto",
                     "image": "auto", "maxPerHour": 2 },
      "roles": { "remotion": { "repo": "~/sergio" }, "heavy-cpu": {} }
    },
    "runpod-gpu": {
      "provision": { "provider": "runpod", "gpuTypes": ["…", "…"], "minVcpu": 12, "maxPerHour": 1.2,
                     "image": "runpod/pytorch:…", "graphics": true },
      "roles": { "comfyui": { "port": 8188 }, "heavy-gpu": {} }
    }
  }
}
```

- `provider` names a provisioner in `@av/machines` (`aws`, `runpod`; others can be added). Everything else
  is data: types or GPU lists in order of preference, image, zones, price cap. Credentials stay in the
  environment (`Runpod_Api_Key`, the AWS profile); the loader refuses fields it does not know.
- A machine with `provision` is **never** picked by `auto`, by `prefer` or by a service search. It is used only
  when a tool call names it (`host`, `machine`, `executor`) or a setting chooses it (below).

### The operator approves every run, and the approval is its ceiling

A rented run starts only when the call carries `approvedUsd`: the cap in USD the operator approved for this run,
after the agent told them the estimate and the cap. The tools check it, not only the instructions:

- Without `approvedUsd`, or with less than the estimate and the stop (below), nothing is reserved or started. The
  tool answers (not as an error) with the machine, its price per hour, the estimate and the cap to ask for.
- The estimate is the start and the work, from this installation's last runs (a high percentile of the last 20,
  so one fast start does not shorten the next estimate), else the tool's first guess, at the machine's
  `maxPerHour`. The cap to ask for is the estimate and a quarter, never less than the start, the job's overhead
  and five minutes; and the stop after it (three minutes: a create in flight waited for, the delete confirmed).
- The approved cap is reserved in the unit's budget (lowered to what the budget has left; refused when even the
  estimate does not fit), and the machine's time limit is what it buys at `maxPerHour` less the stop, at most a
  day: a machine is billed until it is shown deleted, not until its limit. Past the limit the work is stopped and
  the machine deleted: at any price up to the cap, a run costs no more than what was approved.
- A default executor in the settings may **choose** a rented machine, never approve it. There is no standing
  approval.
- Fixed workstations and `local` need no approval: they cost nothing per run.

### One lifecycle, owned by the code

start (try the types/zones in order, within `maxPerHour`) → wait for SSH → prepare the role (an image that has it,
or the role's install) → **run the batch** → bring back the results (never overwriting) → **delete**, also on error
or interruption → check it is gone. The SSH transport, tunnels and GPU locks are `@av/machines`'s own.

A machine left running is a bug, and every way it could happen has an answer:

- A start writes a lease, with the account that made the machine (a RunPod key's fingerprint, the AWS account and
  profile; never a secret). A stop under another account is refused.
- Every machine stops itself: its time limit is also kept by the provider (an AWS instance powers off and
  terminates; a RunPod pod runs its image's start command inside one that ends at the limit). A studio process that
  dies does not leave a machine billing for ever. A caller that gives no limit gets six hours.
- When the MCP server closes or Pi quits, the machines that process rented are stopped and settled first. A
  Ctrl-C waits until the run is settled; a second one leaves at once, saying which lease may still run and how
  to stop it. Nothing exits in silence while a machine may run.
- A create call has its own timeout and is never sent twice blind (a lost RunPod create is found by a mark in the
  pod; an AWS create is retried with the same client token).
- A machine a run could not show deleted keeps its reservation open, counted against the budget, named in its
  lease. A stop whose ledger could not be written is kept in `.render/unsettled` until it is settled.

- (2026-12-27) **Only a whole answer of the provider's says that a machine is gone.** An answer that is not what the
  provider documents (no list where one is due, an error body, a page cut short, a proxy's page, nothing, a rate
  limit, no answer in time) is "not known", for every reader of it: the lease stays, nothing is settled, and the
  command says so and exits 1. An absence counts only where the list is known whole (RunPod: read to its last page,
  and asked only after the pod itself answered 404), or where the provider, asked by the machine's id, says it has
  none (AWS). That an account does not have a machine counts only when it is the machine's own: the one its lease
  names, or, where the lease names none, the one that took its delete; so too the region, on AWS. The list of
  machines says one gone only when the whole list it read is of that account, address and region, does not have its
  id, and the machine is over two minutes old. A form of answer the engine does not know so leaves a machine said to
  cost, never one said gone. The way out is a person's: `sergio machines gone` closes the lease on their word, and
  the ledger's line keeps that it was theirs, its cost an estimate. It refuses only where a whole answer of the
  provider's says that the machine is there: it is read, and not ended, or the whole list has its id.

### The operator's maintenance is the operator's command

Listing and stopping leases, settling leftovers and building or deleting prepared images are the installation's
maintenance, not film production, so they are not the agent's tools (every tool's schema is in every session):

```
sergio machines [list]                       leases, instances the providers list as ours, unsettled stops, images
sergio machines stop <lease>                 delete a lease's machine and settle its real cost
sergio machines image <machine>              whether the prepared Remotion image matches; what a build costs
sergio machines build-image <machine> --approved-usd=<cap>
                                             without the cap, or under the estimate and its stop: the cap to ask
                                             for, nothing started
sergio machines delete-retired <machine> [--include-kept]
                                             delete the retired images this computer built that still bill
```

Each takes `--json`. Exit 0 when done, 1 on an error (said on stderr) or a list a provider did not answer whole, 2 for a usage error or a build that waits
for the operator's cap (nothing started). Each lease records the process that rented it, so the list says whether
a lease is held by a live run, left, or may be left. Ctrl-C during `build-image` stops the builder as the tools do
when their process ends; during `stop` the delete under way is waited for, and a second Ctrl-C leaves at once,
naming what may be left.

The agent keeps one line: the `machines` field of `pva_budget_status` (library and episode budgets alike) warns
when a lease is left, a stop is not settled or a retired image still bills, and names the command. It reads the
library's files only, never a provider, and says nothing when there is nothing to say. `pva_capability_status`
lists rented machines as started on request, with any leftovers.

### Prepared images belong to the installation

A prepared machine image is the installation's, not the repository's, a channel's or a series': an AWS AMI
exists in one account and one region only, so another person running the studio cannot use ours.

1. The image a rented machine starts from is recorded per installation: `provision.image` in `machines.json`,
   or, with `image` absent or `"auto"`, a record in the library's dot folder (`.render/images.json`, locked while
   written) keyed by provider, place (account/region) and recipe (the role).
2. The operator builds it with `sergio machines build-image` and an approved cap: start a clean machine, install
   the role's engine (render-worker's `setup.sh`), take a consistent snapshot (AWS `create-image` **with** reboot:
   a no-reboot image was corrupt in our test), delete the builder. The cost is said first (about 0,3–0,5 $ once,
   plus 0,3–0,5 $ a month for the snapshot). The image's id is recorded the moment the provider gives it, so an
   interruption or a failed write never loses it.
3. The image carries the fingerprint of what it installed (a hash of `setup.sh` and `engine.env`, or the role's
   install recipe). When it no longer matches, a start installs or updates in place, and the agent tells the
   operator a rebuild would save that time.
4. Every image is tagged with the computer that built it (an installation id kept outside the library), and only
   that computer deletes it. A replaced image is deleted with its snapshots; one that cannot be (another account,
   a snapshot still in use) is kept as retired, listed, and deleted later by `delete-retired`.
5. With no image the machine installs at start (3–4 minutes more), so nobody is blocked.
6. Channels and series pick only which executor is the default, never the image. RunPod starts from public
   Docker images; an own image in a registry is an optional speed-up, under the same per-installation rule.

### Batches, and the machine kept full

- Every tool that can run on a rented machine takes **a list of jobs** (episodes to render, close-ups to
  animate, songs to make, scenes to draw), not one.
- The batch is planned before anything starts: work units, the machine's capacity (cores, GPU memory, tabs,
  models that fit together), and how many machines to use. One machine pays the start once for the whole
  batch; a batch too big for one machine in the asked time is split over several, started together.
- Inputs travel once, in a few parallel streams, while the machine installs; models are downloaded once per
  machine, from the url their workflow declares, checked against its sha256; results come back as they finish.
- Inside the machine the work runs in parallel up to what it can hold: lanes sized on real cores (a container's
  `nproc` is the host's; its cgroup quota or cpuset is what it has), several ComfyUI prompts or GPU processes when
  memory allows.
- What a rented machine installs is pinned: a download has its sha256, a clone and a ComfyUI pack a full commit.

### One way to run each kind of work

The same routing covers every place a job can run: this machine (`local`), the operator's fixed workstations
(ADR-0056), rented machines and paid services (fal). Every tool that can run in more than one place takes **one
executor parameter**, the same under Claude Code and under Pi. Its default comes from the series', the
channel's or the library's settings (`executors:`), never from code; when the call gives none and no setting
does, the agent shows the executors that can run the job, with estimated time and cost, and recommends one.

There is one path per kind of work:

- **A studio engine runs through its own tool** with `machine`: Blender, ComfyUI workflows (ACE-Step music and
  Wan among them), speech, Remotion.
- **Declared jobs (`@av/jobs`, `pva_run_job`) are for tools that have no tool of their own**: a channel kit's
  tools, and the studio's LivePortrait. A job is a `<name>.job.yaml` beside the tools it runs: install recipe,
  inputs, typed params, command per unit, outputs, lanes, an optional last step here. Never a second way to run
  a studio engine.
- A param's value is never pasted into a command, and every param has a type checked before anything starts,
  because bash still evaluates the text of an array index in arithmetic. A job's name runs the studio's job when
  there is one; a library job of the same name runs only by its path. A library job's shell that would run on
  this machine runs only when the call says the operator approved it (`approvedLocalShell`): the agent's
  word, which nothing checks.

The studio runs on several PCs (a laptop, a desktop, a home server), each with its own hardware, machines
file and keys. Nothing about "this PC" is assumed in code: `local` is whatever machine the studio runs on,
probed at run time. `machines.json`, provider credentials, default executors and measurements belong to the
installation (the library's dot folder, the environment) and are never committed, so the same commit works on
every PC.

### Several batches at the same time

The agent can have several runs going at once, on different executors: a Blender scene on one rented GPU, songs
on another, a Remotion render on the fixed workstation.

- A declared job runs in the background (`pva_run_job` returns a run id at once and reports progress and the
  result); the agent does other work meanwhile. A run whose studio process stopped is reported as unknown, with
  the lease its machine may still hold.
- Runs are independent: each has its own machine, lease, inputs and results; one failing or being stopped does
  not touch the others.
- **When the agent may do it:** it offers parallel runs, with the summed estimate and caps, when the jobs do not
  depend on each other, and starts them once the operator approved each cap. **When it must not:** a job that needs
  another's output (a render that uses a generated clip) waits for it, and the sum of the running estimates must
  fit the budget.

### Open to new machines, models and providers

None of these needs a change in the tools that use them:

- **A new machine** (a fixed workstation or a rented one, another type, another zone) is an entry in
  `machines.json`.
- **A new provider** is one provisioner module in `@av/machines` behind one small interface (start, address,
  price, stop, list leftovers), registered by name.
- **A new region or country** is data: each provider entry lists the regions/zones it may use, in order, and a
  run never lands outside them (a licence or the operator's data may exclude some).
- **A new model** is a workflow or a job that declares what it needs (GPU memory, models to download, role).
- **Speeds and prices are measured, not guessed**: every run records time per unit, start time and cost per
  executor and job type; the planner chooses from those records, and a new machine or model starts from a
  conservative estimate until its first runs. A run cut by its time limit is recorded as a floor.

### Scanning for better machines, on request

Prices, stock and machine types change every week. On the operator's request the studio can scan the providers'
catalogs (free), test candidates with each job type's reference benchmark within a cap the operator approves,
and propose the change to the machine's entry when one wins. Nothing is switched without the test, and nothing
is tested without the operator's go. Not built yet.

### Money

For any job the agent can say which executor is cheapest and which is fastest: free fixed workstations that
answer, rented machines at their cap, paid services, each with its estimated time and cost from the
measurements. Before a rented run it asks the operator to approve the estimate and the cap, and the tool starts
only with that approval in the call. The run's real cost (time × the price the provider charged) goes to the
unit's budget record as a `machine.rent` spend (`pva_budget_status` lists them under `rentedMachines`); a batch
of several episodes pays each its share; a run tied to no unit goes to the library's own ledger.

### Remotion

Remotion on rented machines stays: it pays for batches, and the stack's author measured his best results on
latest-generation Ryzen machines. Those measurements are to be transcribed in
[docs/notes/cloud-machines.md](../notes/cloud-machines.md); until then a rented Remotion batch is estimated from
`ASSUMED_RENTED_RENDER` and this installation's own runs, and a single render stays on a fixed workstation.

## Consequences

- The prototype scripts stay in the operator's library as the prototypes the measurements were taken with; their
  logic is in `@av/machines` (providers, leases, images, planner), `@av/jobs` (declared jobs), render-worker
  (Remotion batches), `@av/comfyui` (workflows on a rented GPU) and the tools.
- A tool gains a batch form before it gains a rented machine.
- Every tool that can start a rented machine takes `approvedUsd`; a call without it answers with the estimate and
  starts nothing, so an agent that never asks never spends.
- A job declaration whose param is used in arithmetic must declare it `integer` or `number`; a library job of a
  studio job's name runs only by its path.
- A ComfyUI workflow whose pack is pinned to a tag, not a commit, is refused on a rented machine.
- Nothing changes for an operator who declares no rented machine.
