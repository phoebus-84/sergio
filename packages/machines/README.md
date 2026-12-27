# machines

The operator's machines, declared once (ADR-0056), rented ones included
(ADR-0060). The package says which machines exist, how SSH reaches each, what
each is for, and in which order to use them. It answers two questions:

- **Where do I run role X?** `place(machines, role, probe)` gives the first
  place in the preference order that answers, `"local"` included, and the
  reasons it passed over the others.
- **How do I reach service Y?** `reachService(machines, "comfyui", { healthy })`
  gives a base URL. That is the role's `url`, or a tunnel to a server that
  listens only on the machine's loopback.

- **Where is a batch cheapest, and where fastest?** `planBatch(job, units, profiles)`
  gives every executor's time and cost for it (see [Planning a batch](#planning-a-batch)).

It also starts and deletes rented machines, with a lease for each while it
lives. It knows nothing about episodes, pipelines or the studio. The caller names the
file and reads no environment for it.

## The file

```json
{
  "machines": {
    "gpu-box": {
      "ssh": "gpu-box",
      "note": "32 cores, a GPU",
      "roles": {
        "remotion":  { "repo": "~/sergio", "cache": "~/.cache/sergio/render" },
        "blender":   { "bin": "~/opt/blender-5.2.1-linux-x64/blender", "gpuLock": "~/ai/generation.lock" },
        "comfyui":   { "port": 8188, "gpuLock": "~/ai/generation.lock" },
        "heavy-cpu": {},
        "heavy-gpu": { "gpuLock": "~/ai/generation.lock" }
      }
    }
  },
  "prefer": { "blender": ["gpu-box", "local"], "comfyui": ["gpu-box"] }
}
```

| Field | Meaning |
|---|---|
| `ssh` | What `ssh` connects to: an alias of `~/.ssh/config`, or `[user@]host`. No options: they go in the SSH config. |
| `note` | Free text, shown in reports. |
| `roles.remotion` | `repo`, `cache`, `speed`: render-worker's settings for this engine. On a rented machine also `concurrency` and `browsers` (its engine's Chrome tabs and browsers, written when it starts; absent, half its real CPUs each) and `episodesAtOnce` (episodes of a batch rendered at once, default 1). |
| `roles.blender` | `bin` (required on a fixed workstation; on a rented machine, absent means the Blender its engine installs at start), `repo`, `cache`, `gpuLock`, and `eeveeProcesses`/`cyclesProcesses`: Blender processes at once on its GPU for a batch's Eevee or Cycles jobs (the tool's default when absent). |
| `roles.comfyui` | `port` (default 8188) and `host` (default `127.0.0.1`) on the machine, reached by a tunnel. Or `url`, reached directly. Also `gpuLock`. A rented machine (no `url`) may give `comfyRef` (the ComfyUI tag or commit it installs, default `master`) and `launchArgs` (the server's start arguments, default `--fast`). |
| `roles.heavy-cpu`, `roles.heavy-gpu` | Declared for reports; `gpuLock` on `heavy-gpu`. |
| `provision` | The machine is rented: see [Rented machines](#rented-machines). It then has no `ssh`. |
| `prefer.<role>` | Machine names and `"local"`, tried in order; never a rented machine. Without it, a process role (`remotion`, `blender`, `heavy-*`) runs here. A service role (`comfyui`) is looked for on its machines, in the file's order. |

`readMachines(file)` returns no machines when the file is missing. With
`{ required: true }`, for a file the operator named explicitly, a missing file
is an error; so, always, is one that is there and cannot be read. `parseMachines` reports every problem at once, each with its path
(`machines.gpu-box.roles.blender.bin: required`). It refuses any field it does
not know, so a secret pasted in by mistake is not kept. Keys starting with `$`
are comments.

## Rented machines

A machine with a `provision` block is rented (ADR-0060): a RunPod pod or an
AWS instance that exists only while a tool that names it runs, and costs money
every second it lives. It has no `ssh`: its provider gives an address when it
starts. **Routing never picks it**: a `prefer` list that names it is refused,
`machinesWith`, `candidates` and `place` skip it, and the probe reports it
without connecting. Only a tool call that names it starts it, for any role it
declares (a `comfyui` on a rented GPU serves speech or images exactly as one on
a fixed workstation).

```json
{
  "machines": {
    "cloud-gpu": {
      "note": "a GPU by the hour",
      "provision": {
        "provider": "runpod",
        "gpuTypes": ["<catalog id, first choice>", "<second choice>"],
        "minVcpu": 12,
        "image": "runpod/pytorch:<tag>",
        "diskGb": 40,
        "env": { "HF_HUB_ENABLE_HF_TRANSFER": "1" },
        "excludeRegions": ["<data centre>"],
        "maxPerHour": 1.2
      },
      "roles": { "comfyui": { "port": 8188 }, "heavy-gpu": {} }
    },
    "cloud-cpu": {
      "provision": {
        "provider": "aws",
        "types": ["c8a.24xlarge", "c7a.24xlarge"],
        "market": "spot",
        "zones": "auto",
        "image": "auto",
        "diskGb": 40,
        "region": "<region>",
        "user": "ubuntu",
        "keyName": "<EC2 key pair>",
        "securityGroups": ["sg-<id>"],
        "maxPerHour": 2
      },
      "roles": { "remotion": { "repo": "~/sergio" }, "heavy-cpu": {} }
    }
  }
}
```

Every provider takes `maxPerHour` (required): a machine that would cost more is
never kept.

| Provider | Field | Meaning |
|---|---|---|
| `runpod` | `gpuTypes` | Catalog ids, tried in order until one has stock (required). |
| | `gpuCount`, `minVcpu` | GPUs per pod (default 1); fewest vCPUs per GPU. |
| | `image`, `baseImage` | A public container image; or `"auto"`/absent: this installation's prepared image (see [Images](#images)), else `baseImage` (then required). |
| | `diskGb` | The container disk, deleted with the pod (required). |
| | `env` | Variables for the pod. A name that looks like a secret (`*KEY*`, `*TOKEN*`, …) is refused. |
| | `regions`, `excludeRegions` | Data centres it may land in, and never in. A pod that lands outside is deleted at once. |
| | `cloud`, `minCudaVersion`, `graphics`, `user`, `api` | `SECURE` (default) or `COMMUNITY`; a CUDA floor; OpenGL/EGL in the container; the SSH user (`root`); the API's base URL, at `api.runpod.io` or at the host `RUNPOD_API_BASE_URL` names in the environment (see [where the credentials go](#where-the-credentials-go)). The lease records the API a pod was created at, and the pod is stopped through it; a 404 counts as gone only when that API's list of pods agrees. |
| | `start` | The image's own start command, which the pod's time limit wraps (default `/start.sh`, RunPod's images'). |
| `aws` | `type` or `types` | Instance types, in order. |
| | `market` | `spot` or `on-demand` (default). On-demand needs `pricePerHour`, the price as the operator read it: one number for one type, else one per type (`{ "c8a.12xlarge": 0.9, "c8a.24xlarge": 1.8 }`), each held to `maxPerHour` and recorded in the lease. A spot price is read from AWS. |
| | `zones` | `"auto"`: every zone of the region, cheapest spot price first; or zones in order; absent: AWS picks. A zone over `maxPerHour` is not tried; one without capacity passes to the next. A spot request carries `maxPerHour` as its `MaxPrice`. |
| | `image`, `baseImage` | An AMI id, or one per region; or `"auto"`/absent: this installation's prepared image for the region, else `baseImage`, else the latest Ubuntu 24.04 LTS for the type's architecture (`AWS_BASE_IMAGE`). |
| | `diskGb` | The root disk, deleted with the instance; absent: the image's size. |
| | `region` or `regions` | Tried in order. |
| | `user`, `keyName`, `securityGroups`, `profile` | The SSH user the image lets in; the EC2 key pair (absent: the caller's public key is let in through cloud-init); security groups (required: one must let tcp 22 in, checked before anything is launched); the aws CLI profile. |

Every rented machine has a time limit (`maxSeconds`, default 6 hours, at most
a day) and a backstop of its own, 15 minutes past it, so a machine whose
controller died still ends: an AWS instance launches with
`instance-initiated-shutdown-behavior=terminate` and a cloud-init
`shutdown -h`; a RunPod pod runs its image's `start` under a command that
exits at the limit (RunPod v2 has no time to live, and no key goes into the
pod). A RunPod type whose catalog price (`GET /v2/catalog/gpus`) is over
`maxPerHour` is skipped before any pod is created. A create request
(RunPod's POST, `run-instances`) is never aborted: its answer holds the id, so
an abort is honoured once the instance is recorded, by deleting it. It has a
timeout of its own; a lost answer is looked for by the create's mark (RunPod)
or retried with the same client token (AWS), never sent again blind. EC2 may
answer `InvalidInstanceID.NotFound` for an instance it just launched: a stop
believes it only for an instance older than two minutes, or after asking for
two minutes.

A lease records the account its machine was made in (RunPod: a fingerprint of
the key and the name of its variable; AWS: the account and the profile, never
a secret), and a stop goes through that account: under another one, a machine
the provider does not show is refused (`wrong-account`), not taken as gone. A
lease that names no account (AWS's could not be read at its start, which the
start then logs, or an older version wrote it), or on AWS no region, has its machine believed gone only when the account asked
took its delete: otherwise that account not having it is `stop-unverified`,
and the lease is closed by the person who saw the machine gone (`closeIt`).

Credentials never go in the file. RunPod's key is read from `Runpod_Api_Key`,
else `RUNPOD_API_KEY`, and sent only in the `Authorization` header. AWS uses the
aws CLI and whatever credentials it finds (its profile, its environment).
Neither is written to a log, a lease or an error.

#### Where the credentials go

RunPod's key is sent to `https://api.runpod.io/v2`, or to the address a person
names in the environment, and to no other:

| Variable | Meaning |
|---|---|
| `RUNPOD_API_BASE_URL` | Another base URL for RunPod's API (`https`, with its `/v2`). It is also the one asked when the machines file names none. Read from the environment the process is started with, and from no file: a `.env` of the start folder that names anything but keys and a few settings stops every request (`@av/start-environment`). |

The `api` of a machine and the `endpoint` of a lease may name either of the two,
whole. Any other host, port or path is `host-refused`, with the file that names
it, before the key is read and with nothing asked: a start makes nothing, a list
is a line in `leftovers`' `problems`, and a stop leaves the lease. That machine
may still be running: look for it in RunPod's console, delete it there, then
close its lease (`closeIt` says how the caller does it; by default its file is
deleted); or, if the API is your own, set the variable and stop it again. No
redirect is followed. No sentence says a user or a password an address carries.

AWS's credentials are the CLI's, which sends them where its own configuration
says. What a file gives the CLI (an id, a key pair, a profile, a region) is a
value, held to its own shape (an instance's id, an image's, a snapshot's, a
security group's, a region, a name), whatever it spells. One that has not that
shape is `refused-argument`, and the CLI is not run; so is a call the CLI itself
did not take, which asked AWS nothing. It is run in the person's own
environment alone, held as above.

A provider registered by name says the same of its own in `credentialGoesTo`:
`{ hosts, environment? }`, or `{ program }` when a program of the provider's
sends them. One that does not say is not registered.

### Starting, stopping, leases

```ts
const machines = readMachines(file);
const done = await withRentedMachine(machines, "cloud-gpu", async ({ exec, destination, signal }) => {
  // the batch, over exec(destination, command)
}, { stateDir: "<library>/.render/leases", owner: "<run id>" });
// done.result, done.seconds, done.cost
```

- `startRented` asks the provider, writes the lease
  (`<stateDir>/<machine>-<id>.json`: provider, id, type, region, price,
  started, owner, the caller's `meta`, then the address) the moment the
  machine exists, and deletes the machine if it never becomes reachable.
  `meta` is kept as given, for whoever finds the lease later (the studio
  keeps there the budget reservation that pays for the machine).
- `stopRented` deletes it, waits until the provider says it is gone
  (`stop-unverified` otherwise, and the lease stays), removes the lease and
  returns `{ seconds, cost }`, cost = seconds × price.
- `withRentedMachine` starts, waits for SSH (`true`, over an `Exec` with the
  machine's port and a known-hosts file of its own; `sshTries`,
  `sshIntervalMs`, and no longer than `sshWaitSeconds`, default 600), runs the
  work, and always deletes: on success, on a throw, on SIGINT/SIGTERM/SIGHUP,
  and past `maxSeconds`. On a signal the work's `signal` is aborted and the
  machine deleted at once; then, if nothing else listens to that signal, the
  process exits as it would have, after telling `report` (default stderr) of
  any failure but the interruption itself. A second signal leaves at once,
  saying which lease may still run and how to stop it. Past `maxSeconds`
  (counted from the call) the work's `signal` is aborted with `time-limit`,
  the machine deleted at once, and the call rejects with `time-limit`, without
  waiting for work that ignores its signal. A step the work wraps in
  `session.hold(step)` (a create whose answer holds an id to record) is waited
  for, `holdWaitSeconds` at most (default 120), before a signal or the time
  limit deletes the machine.
- `stopOpenLeases(reason)` stops every machine this process rented with
  `withRentedMachine` and has not deleted yet: aborts each one's work, waits
  for a create in flight, deletes the machine, and resolves with what it did
  (`{ machine, provider?, id?, file?, stopped, problem? }` each). It never
  exits the process; each `withRentedMachine` it stops rejects with
  `interrupted`. For a process about to end without a signal (an MCP server
  whose input closed): await it before exiting.
- `leftovers(machines, { stateDir })` lists the leases still on disk and every
  instance a provider lists as ours (named `av-<machine>`, tagged
  `av-machine=<machine>` on AWS), each marked `leased` or not. A provider that
  cannot be asked, or that does not answer with a whole list, is a line in
  `problems`, not an exception, and its machines are in `unasked`: what runs
  there is not known. Each lease says so too (`seen`), looked for by its id,
  whatever its machine is named or tagged now: `listed`; `absent`, from a whole
  list of the very account, address and region its lease names, once it is two
  minutes old (a provider may not list yet what it just made); or `not-known`,
  with why (`unseen`).

An answer says that a machine is gone only when it is the answer the provider
documents, whole. RunPod's list must have its `pods`, each with an id, and its
`pagination`, and is read to its last page; a pod is gone when it is
`TERMINATED`, or when it answers 404 and that list does not have it. An API
that answers without `pagination` (RunPod's first one) makes every list not
known. AWS is
asked for the instance by its id: it is gone when it is `terminated`, or when
`describe-instances` itself answers `InvalidInstanceID.NotFound` (one to a
terminate is not enough, as EC2 documents). Anything else (an error body, an
error or a message beside a list or a state, a
proxy's page, an empty or cut answer, a rate limit, no answer in time) is
`stop-unverified` or `provider-failed`: the lease stays.

### Images

A prepared image (the role's engine already installed) belongs to the
installation, never to the repository, a channel or a series: an AMI exists in
one AWS account and one region, a registry image in one account. With `image`
absent or `"auto"`, a start looks in the installation's record (the caller
names the file, e.g. `<library>/.render/images.json`) for the provider, the
place (an AWS region; `runpod` for a registry image) and the recipe (a role,
default the machine's name):

```json
{ "version": 1, "images": [
  { "provider": "aws", "place": "<region>", "recipe": "remotion", "image": "ami-<id>",
    "fingerprint": "sha256:<of what it installed>", "built": "<ISO time>", "cost": 0.4 }
] }
```

`startRented(..., { images: { file, recipe, fingerprint } })` uses the record
when there is one (the lease says `source: "recorded"`, and `stale: true` when
its fingerprint is not the one asked for: rebuilding or updating it is the
caller's call), else the base image (`source: "base"`: the role installs at
start, a few minutes slower, never blocked). `fingerprint(parts)` hashes an
install recipe's files; `recordImage(file, record)` replaces the record of the
same provider, place and recipe and hands back the old one, to delete. In the
same write the old image moves to the file's `retired` list, where it stays
until its deletion is confirmed (`forgetRetiredImage`): an image that may
still exist, and bill its snapshots, is never out of the record. Its
snapshots are written into its entry before it is deregistered, so one whose
delete fails is still known and deleted on a later pass. Every change to the
file is made under a lock (`<file>.lock`, see `withFileLock`), and written
whole, so two processes never lose each other's entries.
`leftovers(machines, { ..., images: file })` and `ensureImage` report the
retired images; `deleteRetiredImages({ machines, machine, record })` deletes
them, each only when the provider shows it ours. It leaves alone an image a
build was told to keep (`kept`, unless `includeKept`) and an unfinished image
whose builder's lease still exists (`building`: that build may still run).

### Building an image

A recipe says what a role installs, how to check it, and what its image reads
first after a boot. This package knows no engine: the role's package supplies
its recipe (the Remotion engine's is @av/render-worker's, which depends on
this package, never the other way round).

```ts
const remotion: ImageRecipe = {
  name: "remotion",
  // a changed setup.sh or engine.env makes the recorded image stale
  fingerprint: { files: ["packages/render-worker/setup.sh", "packages/render-worker/engine.env"] },
  install: async ({ run }) => { await run("git clone … ~/sergio && bash ~/sergio/packages/render-worker/setup.sh"); },
  verify: async ({ run }) => { await run("bash ~/sergio/packages/render-worker/engine.sh version"); },
  warmUp: ["~/sergio/node_modules", "~/sergio/.engine"],
  estimate: { buildSeconds: 900, installSeconds: 240, imageGb: 30 },
};
```

`ensureImage({ machines, machine, recipe, record, estimate })` builds nothing.
It answers `use` (the record of the machine's first place matches the
recipe's fingerprint, or the block declares its image), or `build` /
`install-at-start` with `reason` (`missing`, `stale`) and an estimate the tool
shows the operator before asking: `seconds`, and `cost.build` (seconds × the
builder's $/h, default `maxPerHour`) plus `cost.monthly` (size × the
GB-month price the caller passes: a snapshot bills every month it exists).
A provider that cannot build (RunPod today) is `install-at-start`, with
`unsupported` saying why.

`buildImage({ machines, machine, recipe, record, stateDir, commit })`, only on
an explicit call:

1. starts a clean builder with `withRentedMachine` from the **base** image
   (never the image it replaces), so it is always deleted, also on a failure
   or Ctrl-C;
2. runs the recipe's `install`, then `verify`;
3. takes the image: on AWS `create-image --reboot` (an image of a running disk
   had half-written files in our test), tagged `av-recipe`, `av-fingerprint`,
   `av-commit`, `av-built-on`, `av-installation` (image and snapshot).
   `create-image` is never aborted, and runs under the session's `hold`: the
   id AWS gives is logged and recorded at once (retired, `unfinished`), and
   only then is a Ctrl-C or a time limit honoured (a lost answer is looked up
   by the image's name); it waits until the image is `available`; an image
   that fails, is aborted or cannot be recorded is deleted with its snapshots
   (when it cannot be, it stays retired and the error is `image-left`);
4. records it (provider, region, account, recipe, fingerprint, commit, size,
   built, and the builder's cost) before deleting the builder, the image it
   replaces moving to `retired` in the same write;
5. deletes the image it replaced, and that image's snapshots only, once the
   new one is available (`deleteReplaced: false` keeps it, retired and marked
   `kept`), and takes it off the record only then. It deletes only when both
   records name the same account (an account that could not be read is not
   the same), and the provider's `remove` refuses (`image-not-ours`) an image
   that is not of this account, lacks the builder's
   `av-recipe`/`av-fingerprint` tags matching the record, or carries another
   computer's `av-installation`. A replaced image not deleted stays retired,
   and the result says why.

The installation id (`installationId()`) is this computer's: made once in
`$XDG_STATE_HOME/sergio/installation` (else `~/.local/state/sergio/`), outside
any library, since a library may be synced between computers that share a
cloud account; `buildImage` and `deleteRetiredImages` take `installation` to
use another.

On RunPod it returns `{ status: "unsupported" }` and starts nothing: pods
start from public Docker images; an own registry image is a later option.
Another provider adds an `ImageMaker` (create, wait, remove) in `imageMakers`.

After a boot from the image, `warmUp(session, recipe)` reads the recipe's
directories once, in parallel (a disk born from a snapshot fetches each block
on its first read, so the first job is slower without it). It is never fatal;
start it without awaiting to overlap it with sending the batch's files.

### Adding a provider

A provider is one module that exports a `ProviderDefinition`:

```ts
export const other: ProviderDefinition = {
  name: "other-cloud",
  fields: { flavour: fields.text, regions: fields.texts },  // besides provider and maxPerHour
  required: ["flavour"],
  check: (block) => [],                                      // rules across fields
  create: (deps) => ({ provider: "other-cloud", start, stop, list }),
};
```

`start` tries what the block lists in order within `maxPerHour`, calls
`onCreated` as soon as the instance exists, resolves with the SSH address, and
deletes what it created before throwing. `stop` resolves only once the
instance is gone. `list` returns the instances it named or tagged as ours,
every one, or throws: an answer that is not the provider's whole list is never
an empty one.
Take the HTTP client or command runner from `deps`, so tests run a fake. Add it
to `BUILT_IN_PROVIDERS` in `src/providers.ts`, or call `registerProvider(other)`
before the machines file is read: the file is checked against whatever is
registered, and no tool changes.

## Planning a batch

An executor is anywhere a job can run (ADR-0060): this machine (`here`), one
of the operator's fixed workstations (`fixed`), a rented machine (`rented`) or
a paid service that is not a machine (`service`: fal, ElevenLabs). A profile
says, for one executor and one job type, how fast and how dear it is:

| Field | Meaning |
|---|---|
| `executor`, `job` | The executor's name (a machine of machines.json, `"local"`, a service's name) and the job type (`ace-song`, `blender-eevee-frame`, …). |
| `kind` | `here`, `fixed`, `rented` or `service`. |
| `unitSeconds` | Seconds of work per unit with the executor full (all its lanes, processes or requests busy). |
| `startSeconds` | Seconds before the first unit: start, install, models, inputs. |
| `pricePerHour` | While it lives (a rented machine: required, above 0). |
| `pricePerUnit` | Per unit (a service: required, above 0). |
| `maxMachines` | Rented: how many may run together. Service: requests at once. Default 1. |
| `available` | Whether it can take the job now; the caller decides (it answers, the provider is configured, the operator allowed it). |

```ts
const plan = planBatch("ace-song", 13, profiles);
// plan.options: [{ executor, kind, machines, shares, seconds, cost, source }], cheapest first
// plan.cheapest, plan.fastest, plan.skipped: [{ executor, reason }]
```

- One option per executor; a rented one has one per number of machines started
  together, 1 to `maxMachines`, never more than the units. The units are
  shared as evenly as whole units allow (a fractional count, like seconds of
  audio, splits evenly).
- `seconds` = start + the biggest share × `unitSeconds`.
- `cost` = each machine's lifetime (start + its share) × `pricePerHour` + units
  × `pricePerUnit`. Splitting is faster but pays the start once per machine.
- A fixed workstation or a service runs all it can at once (nothing is paid
  for starting it): one option.
- An unavailable executor, a second profile for the same executor, or a profile
  with a bad field is left out and listed in `skipped`.

### Measurements and estimates

Every finished run records, per executor that took part, what it did:

```ts
recordMeasurement("<library>/.render/executor-measurements.json", {
  executor: "rented-runpod-pro-4000", job: "ace-song", kind: "rented",
  units: 4, workSeconds: 60, startSeconds: 150, pricePerHour: 0.57,
});
const profiles = profilesFor("ace-song", readMeasurements(file), {
  estimates: readEstimates().profiles,              // until an executor is measured
  set: { "rented-runpod-pro-4000": { pricePerHour: 0.61 }, local: { available: false } },
});
```

A measured executor takes its kind and its availability from its estimate;
one that no estimate names any more (a machine taken out of the file, a
service whose key is gone) is listed but not available until the caller's
`set` says it is.

- The file belongs to the installation, the caller names it. It keeps the last
  `KEPT_RUNS` (7) runs per executor and job type, and is written whole (a
  temporary file renamed over it).
- `profilesFor` gives, for each executor with runs, the median time per unit
  and the median start (one odd run moves nothing) and the latest price
  recorded; for one without, its estimate (`source: "estimate"`). A later
  estimate for the same executor and job replaces an earlier one, so an
  installation's own estimates file goes after the shipped one. `set` applies
  last: today's price from a scan, whether the executor answers, how many may
  run.
- `readEstimates(file?)` reads starting profiles (`{ measuredOn, jobs: { <job>:
  { unit } }, profiles: [...] }`; `available` defaults to true, unknown fields
  are refused). Without a file it reads the package's
  [`data/executor-estimates.json`](data/executor-estimates.json): estimates from
  the runs of 2026-11-29 in
  [docs/notes/cloud-machines.md](../../docs/notes/cloud-machines.md), with
  generic names (`rented-runpod-pro-4000`, `rented-aws-c8a`, `service-fal`,
  `service-elevenlabs`, …). Fixed workstations and this machine are not in it:
  they differ on every installation and start measured, or from an estimate the
  installation writes.

## Tunnels

`openTunnel(spec, { healthy })` runs this command on a free port:

```
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:<host>:<port> <ssh>
```

It then calls `healthy(baseUrl)` until the service answers, for 20 s by
default. If ssh exits first, it fails with `tunnel-failed` and the reason ssh
gave. For a rented machine the spec also takes the lease's ssh `port` (`-p`)
and its `knownHostsFile` (`StrictHostKeyChecking=accept-new` into the lease's
own file, never the user's). A `TunnelPool` keeps one tunnel per service, reuses it while its ssh
lives and the service answers, and reopens it otherwise. A tunnel is killed
when the process exits. `tunnels` is the pool a process shares.

## GPU lock

`withLock(exec, ssh, path, work)` holds `flock -x -w <seconds> <path>` on the
machine, in an SSH session that lasts as long as `work`. Closing the session
releases it, so a crash cannot leave it held. It waits 15 minutes by default,
then fails with `lock-failed`. It protects anything only if the machine's other
GPU jobs take the same lock with `flock`.

## Probe

`probeMachine(exec, machine)` runs one SSH command and reports:

- whether the machine answers;
- `uname -sm`;
- its cores;
- the first line of `<bin> --version` for a `blender` role.

An unreachable machine is a result, not an exception.

## SSH

`sshExec()` runs one command on a machine: stdin streamed, stdout collected or
streamed to a file, stderr handed over line by line. The ssh program is
`AVG_RENDER_SSH`, else `ssh` on `PATH`. Everything else takes an `Exec`, so tests
run the other machine in-process (`test/helpers.ts` runs it in a local `sh`, so
`flock` is real). render-worker re-exports this transport.

A test that hangs ends after 60 s (`--test-timeout`). When it hangs without failing first, the
output may name only its file: run that file alone to see the last test that ended.

## Errors

`MachineError` with a `code`:

| Code | Meaning |
|---|---|
| `ssh-unavailable` | The ssh program could not run. |
| `bad-machines-file` | The file is missing (when required), not JSON, or invalid. |
| `no-machine` | No place for the role answered. |
| `tunnel-failed` | The tunnel could not be opened, or the service did not answer through it. |
| `lock-failed` | The GPU lock could not be taken; or a record file (images, measurements) stayed locked by another process. |
| `wrong-account` | A stop under another account than the lease's: the machine is not shown, so it is not taken as gone; the lease stays. |
| `not-rented` | The machine named has no `provision` block. |
| `unknown-provider` | No provider is registered by that name. |
| `no-credentials` | The provider's key is missing or refused (RunPod), or the aws CLI has none. |
| `no-capacity` | No type, zone or region of the block had room now. |
| `over-price` | Everything that had room costs more than `maxPerHour`. |
| `provider-failed` | The provider refused or failed otherwise; the reason is in the message. |
| `stop-unverified` | The machine was deleted but the provider still lists it, or does not say whether it is there; its lease stays. |
| `lease-left` | A start or a run failed and the machine could not be shown deleted; the message names its lease. |
| `interrupted` | A signal stopped the run (the work's abort reason). |
| `time-limit` | The run went past `maxSeconds` (the work's abort reason, and the error); or `maxSeconds` is not a number of seconds above 0 and at most a day. |
| `bad-measurements-file` | The measurements file is not JSON or a run in it is invalid. |
| `bad-measurement` | A run given to `recordMeasurement` is invalid; the file is not touched. |
| `bad-estimates-file` | An estimates file cannot be read or is invalid; every problem is listed. |
