---
name: rented-machines
version: "0.1.0"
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
([ADR-0057](../../docs/adr/0057-disposable-machines-run-batches-on-request.md)).
They cost money every second they live.

## When

- **Only when the operator asks** (names a rented machine or the cloud for this work), or
  when a standing rule of the series or library allows it. Never on your own initiative:
  the default is this machine and the operator's fixed workstations.
- Say the estimate before starting: start-up + work, from the table below, and the
  machine's price per hour. Check `pva_budget_status` first.
- **Always say what is cheapest for this job right now**, and how long each option takes:
  this machine and the fixed workstations (free when they answer, see `pva_capability_status`),
  the rented machine the table gives (with today's price and stock from the scan below
  when the operator wants it current), and fal or another paid service. One short table:
  option, time, cost. Then recommend one, and let the operator choose if cheapest and
  fastest differ.

## Which machine for which job

The measured table — job, machine, time with the machine up, cost, the fixed workstation's
time, fal's price — is [docs/notes/cloud-machines.md](../../docs/notes/cloud-machines.md)
(Italian copy with the commands: `library/.cloud/README.md`). Read it before choosing. In
short: GPU models (ACE music, LivePortrait, Wan, Animate, Qwen3-TTS, Blender Cycles) go to
a RunPod pod, the cheapest GPU that holds the model; Remotion and long CPU renders go to
an AWS c8a spot instance (fast cores, not a GPU); MiniMax H3 only through fal.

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

Independent jobs on different machines run **at the same time**: a Blender scene on one
GPU, Wan clips on another, a Remotion render on a fixed workstation. Start each in the background, carry
on with other work, collect results as they come.

- Wait only when a job needs another's output (a render that uses a Wan clip).
- Before each new run, the sum of the running estimates must fit the budget.

## How, today

Until the tools gain the batch form of ADR-0057, the studio's commands for rented
machines are the scripts in `library/.cloud/` (one per job type, all built on
`cloud_gpu.sh`). They start a **new** machine, send the inputs, run the batch, bring back
only the results without overwriting, and **delete the machine and its disk**, also on
errors or interruption. Run them in the background; follow their progress; never leave a
machine running. Remotion on AWS uses the studio's own engine through
`pva_compose_video` with `hosts`/`assembleOn` naming the started machine.

- Keys stay in the environment (`Runpod_Api_Key`, the AWS profile); never print them.
- Each run uses its own state folder (`CLOUD_GPU_STATE`), so parallel runs do not touch
  each other.
- At the end, check nothing of yours is left running and say what it cost.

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
