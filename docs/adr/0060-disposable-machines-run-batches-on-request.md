# ADR-0060: Rented machines are declared like the others, started only on request, and fed whole batches

## Status

Proposed (2026-11-29). Builds on [ADR-0056](./0056-machines-are-declared-once.md) (machines declared once,
tools route by them) and [ADR-0055](./0055-comfyui-is-a-generic-local-generation-backend.md) (ComfyUI as a
generic generation backend). Measurements behind it: [docs/notes/cloud-machines.md](../notes/cloud-machines.md).

Phase 1 implemented, in `@av/machines` only (no tool uses it yet):
- the `provision` block of `machines.json`, checked against the fields its provider declares; a rented machine
  has no `ssh` and is never picked by `prefer`, a service search or `auto`;
- the `Provisioner` interface and an open table of providers (`registerProvider`), with `runpod` and `aws`
  ported from the prototype in `library/.cloud/` (types, zones and regions in order or cheapest first, within
  `maxPerHour`, tagged, deleted and checked gone);
- leases under the library's `.render/leases`, `leftovers()`, and `withRentedMachine()`, which always deletes
  the machine (also on an error or a signal) and reports its cost;
- `image` absent or `"auto"`: the installation's image record (`.render/images.json`: provider, place, recipe,
  image, fingerprint), else the provider's base image; a recorded image whose fingerprint differs is reported
  stale. Building an image is phase 2.

Phase 2a implemented, in the tools:
- every run on a rented machine goes through one door (`runRented`, studio/agent/src/rented.ts): the estimate
  (start + units, from the installation's measured runs in `.render/rented-speeds.json`, else the tool's first
  guess) at the machine's cap is reserved in the unit's spend ledger and refused when it does not fit; the run's
  real cost (seconds × the provider's price) is settled with its detail (capability `machine.rent`: provider,
  machine, type, region, seconds, price per hour, job, units), listed by `pva_budget_status` as
  `rentedMachines`; a run tied to no unit goes to the library's ledger (`.render/spend`);
- default executors per job type: `executors:` in the series' or channel's `settings.yaml`, then the library's
  `.render/executors.json`; the call's own parameter wins; nothing in code;
- Blender on a rented machine: the Blender tools' `machine` (or the default) may name one; one machine per call,
  `pva_blender_render`'s `batch` for several scenes, the engine bootstrapped from nothing (`bootstrapEngine`,
  `SETUP_ROLE=blender`: Blender pinned with its sha256, NVIDIA's shader cache sized for Eevee), Eevee jobs side by
  side (the role's `eeveeProcesses`, default 3; Cycles 1), always deleted;
- rented machines reported as started on request, leftovers (leases, tagged instances, age, cost so far) in
  `pva_capability_status`, and `pva_rented_machines` (list, stop a lease the studio started);
- the budget bounds the run: the reservation at the machine's cap, plus a tenth, is the run's `maxSeconds`; a
  machine not shown deleted keeps its reservation open, named in its lease (`meta.spend`: ledger, unit,
  reservation id), and stopping it later settles its real cost there.

Phase 2b-3 implemented, declared jobs on any executor:
- a job is declared once by a channel kit or the studio (`<name>.job.yaml`, checked by `parseJob` in
  `@av/machines`): role, install recipe (system packages only on a rented machine, venv, downloads, clones,
  kit files, env, threads per process, services), inputs, command per unit, outputs (streamed back at the
  unit's end, once settled, or as the tool lists them done), lanes from real cores and GPU memory, planner
  unit, final step here; nothing machine-specific in it;
- `runJobOn` runs a batch through any `Exec`: probe, install beside the input tar streams, units in
  parallel lanes, results pulled back as they are ready without overwriting, the run's folder removed;
- `pva_run_job`: a job and a batch of units on `local`, a fixed workstation (its GPU lock held) or a rented
  machine (through `runRented`, in the background with a run id); with no executor and no setting it shows
  the planner's options; every run is measured for the next plan. References: LivePortrait driven by a
  video (studio), ACE songs and the vapor-skeleton long (kit files; copies in `studio/agent/jobs/examples`).

Phase 2b is the rest of the tools: the other jobs on a rented machine through the same door (speech and ComfyUI
workflows on a rented GPU with the models their workflows declare in `requires.models`, Remotion batches on AWS
from a prepared image, LivePortrait and ACE as job types), building images, runs in the background with a job id,
and the planner.
Phase 2b-1 implemented: ComfyUI workflows and Qwen3-TTS speech on a rented GPU, through the same door:
- a workflow declares what a machine installed from nothing needs: each model's `url` (and `sha256`), its packs
  with their `repo` and `ref`, its `pip` packages, and `rented` hints (job type, seconds a run, notes such as
  torchscript DWPose for Animate); `@av/comfyui`'s `installPlan` gathers a batch's needs (each model once, a
  model without a url refuses the batch) and `installScript` writes the idempotent install (ComfyUI at the role's
  `comfyRef`, models downloaded in parallel and checked, `--fast`, SageAttention only when it imports);
- `pva_comfyui_run` takes `batch` and `machine` (a fixed workstation or a rented machine with the `comfyui` role,
  else `executors.comfyui`): on a rented machine ONE machine per batch, every run checked first, the estimate
  reserved, the server reached by the same ssh tunnel code through the lease's address and known-hosts file, two
  prompts on the server at a time, each result written with its receipt (naming the lease) as it comes back;
- `pva_synthesize_speech` provider `qwen` with a rented machine (or `executors.speech`) speaks `lines` in one
  machine run: qwen-tts at packages/voice's pin, checkpoints at torch-catalog.json's revisions,
  `packages/voice/rented/qwen_tts_batch.py` batching each mode and seed; takes and receipts as the local worker's.
  `comfyui-qwen` takes `machine` for a fixed workstation's ComfyUI. ElevenLabs and qwen-local are unchanged.

The rest of phase 2b: Remotion batches on AWS from a prepared image, LivePortrait and ACE as job types, building
images, runs in the background with a job id, and the planner.
Phase 2b, Remotion implemented (not yet run live):
- the Remotion engine's image recipe in render-worker (`remotionRecipe`: fingerprint `setup.sh` + `engine.env`,
  install, verify against the pins, warm-up of `node_modules` and `.engine`), built only on the operator's word
  (`pva_rented_machines` `image` states the cost, `build-image` needs `confirm: true`; the builder's cost in the
  library's ledger);
- a machine just started readied by `prepareRentedEngine`: from a matching image only the tuning while the disk
  warms; from the base image or a stale one the engine installs (or updates) at start; tabs and browsers sized on
  real CPUs (half each), temporary files in `/dev/shm`;
- `pva_compose_video` with a rented machine in `host`/`hosts`/`assembleOn` or from `executors.render`, and
  `pva_compose_videos` for a series' episodes or a list: every episode checked before anything starts, one machine
  start for the batch or several started together when a machine more cuts the time by a fifth (within the
  operator's `maxMachines`), episodes one after the other or `episodesAtOnce` together, each episode its own
  render and its share of its machine's real cost by seconds of video (`runRented`'s `split`), `estimateOnly`.

The rest of phase 2b: the other jobs on a rented machine through the same door (speech and ComfyUI workflows on a
rented GPU with the models their workflows declare in `requires.models`, LivePortrait and ACE as job types), runs in
the background with a job id.

## Context

The operator's fixed workstations (ADR-0056) are always there. Rented machines are not: a RunPod GPU pod or an AWS
spot instance exists only while it works and costs money every second it lives. Measured on 2026-11-29:

- GPU models (ACE-Step music, LivePortrait, Wan 2.2 and Animate, Qwen3-TTS) run well on a RunPod pod of
  0,57–1,09 $/h; each run pays a fixed start (pod, install, model download: 1–5 min) and then little per item
  (ACE: 15 s per 3-minute track; LivePortrait: 20–30 s per close-up).
- Remotion wants fast CPU cores, not a GPU. One render on an AWS c8a.24xlarge spot (96 cores) draws a short in
  29 s plus a start of minutes, against 14 s on the fixed workstation: for a single render the rented machine
  loses. It pays only for a batch, when many renders share one start and the fixed workstation would be busy
  for hours.
- Long CPU renders (vapor-skeleton) go to the same AWS family: a 90-minute long took ~24 min for ~0,60 $ on
  one c8a spot instance, against ~56 min on the fixed workstation.

Until now this lived in prototype scripts under `library/.cloud/`, outside the tools: machine types, images,
GPU lists and prices written into shell scripts, one script per job, one job per machine, no budget, no
provenance. The operator also needs to send **many jobs at once**: all the episodes of a series to render,
dozens of close-ups for LivePortrait, 80–100 songs for ACE. One machine per job would pay the fixed start
every time and leave most of the machine idle.

## Decision

**A rented machine is a machine of `machines.json` with a `provision` block. The tools start it only when the
operator names it, give it a whole batch, keep it full, and delete it when the batch is done. Nothing about
providers, types, images or prices is written in code.**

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
  environment (`Runpod_Api_Key`, the AWS profile); the loader refuses fields it does not know, as today.
- A machine with `provision` is **never** picked by `auto` or by `prefer`. It is used only when a tool call
  names it (`host`, `machine`).

### One lifecycle, owned by the code

start (try the types/zones in order, within `maxPerHour`) → wait for SSH → prepare the role (an image that has
it, or the role's install) → **run the batch** → bring back the results (never overwriting) → **delete**, also
on error or interruption → check it is gone. The SSH transport, tunnels and GPU locks are `@av/machines`'s
own. A machine left running is a bug: a start writes a lease file, and `pva_capability_status` lists and can
delete leftovers.

### Prepared images belong to the installation

A prepared machine image is the installation's, not the repository's, a channel's or a series': an AWS AMI
exists in one account and one region only, so another person running the studio cannot use ours.

1. The image a rented machine starts from is recorded per installation: `provision.image` in `machines.json`,
   or, with `image` absent or `"auto"`, a record in the library's dot folder (`.render/images.json`) keyed by
   provider, place (account/region) and recipe (the role).
2. The studio can build it itself, on a command or on first use after asking: start a clean machine, install
   the role's engine (render-worker's `setup.sh`), take a consistent snapshot (AWS `create-image` **with**
   reboot: a no-reboot image was corrupt in our test), delete the builder. It states the cost first (about
   0,3–0,5 $ once, plus 0,3–0,5 $ a month for the snapshot).
3. The image carries the fingerprint of what it installed (a hash of `setup.sh` and `engine.env`, or the role's
   install recipe). When it no longer matches, the studio rebuilds it, or updates in place at start.
4. With no image the machine installs at start (3–4 minutes more), so nobody is blocked.
5. Channels and series pick only which executor is the default, never the image.
6. RunPod starts from public Docker images today; an own image in a registry is an optional speed-up, under
   the same per-installation rule.

### Batches, and the machine kept full

- Every tool that can run on a rented machine takes **a list of jobs** (episodes to render, close-ups to
  animate, songs to make, clips to generate), not one.
- The batch is planned before anything starts: work units, the machine's capacity (cores, GPU memory, tabs,
  models that fit together), and how many machines to use. One machine pays the start once for the whole
  batch; a batch too big for one machine in the asked time is split over several, started in parallel.
- Inputs travel once, in one stream, while the machine installs; models are downloaded once per machine;
  results come back as they finish, not at the end.
- Inside the machine the work runs in parallel up to what it can hold: Remotion lanes sized on real cores (the
  container's `nproc` may lie), several ComfyUI prompts or GPU processes when memory allows, CPU work beside
  GPU work. The scheduler is the render-worker queue already used for shared renders, generalised to jobs.
- Models are not hard-coded either: a ComfyUI workflow already declares the models it needs
  (`requires.models`); the machine downloads those of the workflows in the batch.

### Any job on any executor, or several at once

The same routing covers every place a job can run: this machine (`local`), the operator's fixed workstations
(ADR-0056), rented machines (this ADR) and paid services that are not machines (fal for MiniMax H3, Wan turbo
until it is retired). A job (a model run, a render) names where it goes, or a list of places to share it among,
as `pva_compose_video`'s `hosts` already does for Remotion: the batch's units are queued and each executor
takes them at its measured speed. So one batch can render on a fixed workstation and a rented one together, a
model can run on a fixed workstation's GPU while another runs on a rented one, and the operator picks per job.

#### Where a job runs is chosen per call

Every tool that can run in more than one place takes **one executor parameter**, the same under Claude Code
and under Pi: a machine of `machines.json` (home or rented), `"local"`, or a service's name. Speech can go to
ElevenLabs, to Qwen3-TTS here, to Qwen3-TTS on a fixed workstation's ComfyUI or on a rented pod; a render here, on a
fixed workstation or on AWS; a video model to fal or to RunPod. A rented machine serves whatever roles its entry
declares (a `comfyui` on a rented GPU is reached as one at home), so the parameter needs nothing new in the
file. Its default comes from the series' or the library's settings, never from code; when the call gives none
and no setting does, the agent shows the executors that can run the job, with estimated time and cost, and
recommends one.

The studio runs on several PCs (a laptop, a desktop, a home server), each with its own hardware, machines
file and keys. Nothing about "this PC" is assumed in code: `local` is whatever machine the studio runs on,
probed at run time (cores, GPU, what is installed). `machines.json`, provider credentials, default executors
and measurements belong to the installation (the library's dot folder, the environment) and are never
committed, so the same commit works on every PC. Adding a provider, a model or a service never touches the
tools: a provisioner or service module registered by name, plus data (`machines.json` entries, workflow and
job-type declarations). The file's `provider` is checked against the registered provisioners, not a fixed
list.

### Several batches at the same time

The agent can have many runs going at once, on different executors: a Blender scene on one rented GPU, Wan
clips on another, a Remotion render on the fixed workstation, songs on a third. So:

- A run on a rented machine is a **background job**: the tool starts it, returns a job id at once, and reports
  progress and the result when it finishes (the way long renders already report). The agent does other work
  meanwhile and never waits in the foreground.
- Runs are independent: each has its own machine, lease, inputs and results; one failing or being stopped does
  not touch the others. Two runs never share a machine unless the batch planner put them there on purpose
  (same role, room left).
- **When the agent may do it:** it starts parallel runs on its own when the jobs do not depend on each other
  and the operator has approved them: parallel runs are an option the operator accepts together with the summed
  estimate and caps, not a duty. Every rented run, alone or in parallel, is approved with its estimate and cap
  (`pva_request_approval`), and there is no standing rule for now. **When it must not:** a job that needs another's output (a render
  that uses a Wan clip) waits for it; and the sum of the running estimates must fit the budget before a new run
  starts.
- `pva_capability_status` (or a dedicated status tool) lists every run in flight: executor, job, progress,
  time and cost so far.

### Open to new machines, models and providers

The operator will add machines, models and services all the time; none of them may need a code change in the
tools that use them:

- **A new machine** (a fixed workstation or a rented one, another type, another zone) is an entry in `machines.json`.
- **A new provider** (another cloud, another GPU marketplace) is one provisioner module in `@av/machines`
  behind one small interface (start, address, price, stop, list leftovers), registered by name; tools see only
  the interface.
- **A new region or country** is data too: each provider entry lists the regions/zones it may use, in order,
  with optional exclusions (licences that exclude a country, data that must stay in the EU, latency to the
  operator); the scan reads prices and stock in every allowed region, and a run never lands outside them.
- **A new model** is a workflow or a job type that declares what it needs (GPU memory, models to download,
  role) and how it is measured; the planner then finds the executors that can run it.
- **Speeds and prices are measured, not guessed**: every run records time per unit, start-up time and cost per
  executor and job type (as `speeds.json` already does for Remotion); the planner chooses and splits from those
  records, and a new machine or model starts from a conservative estimate until its first runs.
- **Optimisations are settings or plug-ins, not forks**: lanes per machine, batch size, image to start from,
  parallel processes per GPU live in the machine's or the job type's entry, so a better setting found in a test
  becomes the default by editing data, and is kept in the measurements table
  ([docs/notes/cloud-machines.md](../notes/cloud-machines.md)).

### Scanning for better machines, on request

Prices, stock and machine types change every week. On the operator's request the studio can:

1. **Scan**: read each provider's catalog (RunPod GPU types with price and stock, AWS spot prices per type
   and zone, other providers as they are added) and compare it with the machines in use, ranking candidates
   by measured or estimated cost per unit of work (a song, a second of video, a frame), not by price per hour.
2. **Test**: run each job type's **reference benchmark** (a fixed small input per job type, kept in the
   repository's production tests: the short for Remotion, one song for ACE, one close-up for LivePortrait, one
   clip for Wan, one scene for Blender, a few sentences for TTS) on the candidates, within a cap the operator
   approves.
3. **Adopt**: when a candidate wins, propose the change to the machine's entry in `machines.json` and add the
   row to the measurements table; from then on that job type goes there.

Nothing is switched without the test, and nothing is tested without the operator's go. The scan itself is
free (catalog reads).

### Money

For any job the agent can say, at that moment, which executor is cheapest and which is fastest: free fixed workstations
that answer, rented machines at today's price and stock, paid services, each with its estimated time
and cost from the measurements. The planner exposes that comparison; the agent shows it before spending.

Before starting, the tool states the estimate (start + work, from measured speeds) and the cap; the run's real
cost (time × the price the provider charged) goes to the episode's budget record, as a paid generation does.

## Consequences

- The scripts in `library/.cloud/` stay as measurements and prototypes; their logic moves into `@av/machines`
  (provisioners), render-worker (Remotion batches), `@av/comfyui` (workflows on a rented GPU) and the tools.
- A tool gains a batch form before it gains a rented machine: rendering a series' episodes, animating a list of
  close-ups, generating a list of songs.
- Remotion on a rented machine needs a prepared image (the engine installed); building it is a documented
  command, and the image id is data in `machines.json`.
- Nothing changes for an operator who declares no rented machine.
