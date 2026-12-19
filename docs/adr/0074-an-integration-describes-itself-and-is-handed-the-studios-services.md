# ADR-0074: An integration describes itself, and the studio hands it its services

## Status

Accepted; step 1 begun. It keeps the rule of ADR-0032 (`packages/*` never
import `studio/*`) and restates its reason. It adds to ADR-0015 (capabilities
are provider-neutral) and ADR-0048 (a tool is written once and served to any
harness); it leaves both as they are. Of step 1, this exists:
- `@av/integration` (`packages/integration/`): the description (id, version,
  the keys it reads by name, tools, each with a name, its own schema and an
  `execute`), what a call receives, `checkIntegration` and
  `defineIntegration`; and `@av/integration/testing`, fake services that
  keep the same contract in memory, for an integration's tests. It imports nothing of
  the studio or of Pi, and names none of the studio's things: ADR-0032 holds
  for it as for any package.
- The unit is opaque. A tool says `unit: true` (any unit, a source among
  them) or `unit: "budgeted"` (only a unit with a budget); the studio
  (`studio/agent/src/integration-host.ts`) adds the unit's parameters
  (`WORKSPACE_PARAMS`, or `EPISODE_PARAMS`: channel, series and episode, all
  required, as the paid tools have always been named) before the tool's own
  in the schema it publishes, resolves them with `workspaceOf` when the tool
  first reads `call.unit` or a service of the unit, and hands the tool its
  own parameters and `{ dir, label }`.
- `execute(params, call)`: `call` is made for each call and holds the unit
  (when declared), the services, `signal`, `onUpdate` and `toolCallId`. A
  result is the work, or an answer that is neither the work nor a failure;
  a failure is thrown.
- The services, each over the module that already kept the promise, none
  reimplemented: `money.paid(request, perform)` is `spend.ts`'s `paidCall`
  on the ledger of the call's unit, which the integration cannot name; it
  speaks in an amount and a currency, and the host converts the estimate
  and the cost the provider reports to the ledger's micros. A budget's
  refusal reaches the person in the ledger's words. `paths.inside(relative)`
  is the unit's guard (`guardWorkspacePath`, for an episode the same two
  checks as `guardEpisodePath`), in its own words; it decides on the path's
  real place and gives that place back, and `paths.read(relative)` reads
  the file with `readCheckedFile`, so that what is sent is what was checked
  (#280: on Linux by the kernel's place of the open file; on macOS and
  Windows by path and inode, which leaves the race open: a link swapped in
  and back during the read gets an outside file through). An integration is to guard every file it writes with
  `paths.inside`, right before it writes it. `keys.get(name)` gives
  the value of a key the description declared, from the environment; from
  the studio's `.env` only for the names `config.ts` already reads there
  (the contracts' `ENV_FILE_KEY_NAMES`), because the gateway reads that file
  for the same names to report which keys the engine has, and would say
  nothing of another. A name not declared is refused. The studio's test
  runs them on a scratch library, and checks by type that the contracts'
  `SpendCall` and `Money` still fit them.
- `integrations/<id>/`, npm name `@integration/<id>`, a workspace by the
  pattern `integrations/*`. `check:boundaries` holds an integration to
  nothing of this repository but `@av/*` (third parties are allowed): no
  `@studio/*`, no harness, no other integration, no file outside its folder,
  no dependency value that points into the repository, no `import()` of
  anything but one string literal, in its code and its tests. It is a lint
  against mistakes, not a sandbox.
- Registration is generated: `npm run integrations:generate` writes
  `studio/agent/src/integrations.generated.ts` and the agent's dependencies
  on the integrations, and refuses a description whose id is not its folder's
  name or whose version is not its `package.json`'s; an install does not run
  it, and `check:integrations` (in `check` and in CI) fails when it has not
  been run. `extensions/index.ts` registers the list last, with one call, and
  refuses one that takes the name of a tool written in `studio/agent`. The
  extension's test reads integration tools' names from their descriptions;
  the code map has a section of integrations; CI tests every integration
  with one entry.
- Two integrations moved. `pva_render_graphics` (`integrations/graphics/`)
  needs only its unit; moving it found that it ran its text through a
  shell, and it now runs ffmpeg without one. `pva_generate_wan_video`
  (`integrations/wan/`) is the first that spends: it declares `FAL_KEY`,
  works in a unit with a budget, and imports nothing of the studio. The
  definitions of all 119 tools, as the MCP server lists them, are what they
  were before each move, byte for byte.
- The rented door is a service, with one engine on it. `rented.ts` is split
  by concern (#224: the estimate, the approval and its cap, what a lease owes
  its ledgers, this process's runs and its exit; `runRented` and the types of
  a run stay in `rented.ts`, which re-exports the rest). A unit tool's call
  is handed `services.rented` (`RentedService` in `@av/integration`):
  `machine(name)`, `estimate(work)`, `describe(estimate)` and
  `run(request, work)`, where `work` gets the machine's `exec`, its lease,
  its signal, the ledger's name and `ready()`. The studio's side
  (`studio/agent/src/rented-service.ts`) is `runRented` bound to the call's
  unit and signal. The approved cap is passed by the tool (see below); the
  ceiling reserved within the unit's budget, the time limit, the delete and
  the settlement at the real cost stay in the studio's code whatever the
  caller passes, and the estimate a run is held to is made again from the
  request, never taken from it. A run
  that waits for the operator's approved cap is answered by the host as the
  studio's tools answer it. Qwen3-TTS on a rented GPU (`qwen-rented.ts`, the
  rented path of `pva_synthesize_speech`) runs on that service, built by the
  tool for its unit as the host builds it for an integration. The tool does
  not move: it is the speech tool of four providers, and no engine's tool
  can move whole yet (see below). `@av/integration/testing` has a fake
  rented door. The definitions of the 119 tools are unchanged, byte for
  byte, in the same order.

Not done, and said here so that it is not taken for done:
- **Not all the integrations this record names.** Archive media was not
  moved first: its five `@studio/episode` functions (fetch with a receipt,
  derive, find and reuse in the channel, check provenance) are used by no
  other tool, `mapillary-tools.ts` imports its `archiveSettings`, and
  services made for it alone would not be general. The paid fal model is
  moved (Wan). The rented door is a service, but no engine's tool moved
  onto it: of the five engines, Qwen's is the rented path of a speech tool
  of four providers; ComfyUI's (`comfyui-rented.ts`) is one path of
  `pva_comfyui_run`, which also runs on the operator's server and reads
  workflows from the studio, the library and the unit; Blender's
  (`blender-place.ts`) serves five tools; the Remotion batch
  (`rented-render.ts`) renders episodes with `@studio/episode` and builds
  prepared images; `pva_run_job` (`job-tools.ts`) runs a library's jobs on
  the operator's approval of local shell. Each would move with studio code,
  or as a tool split in two.
- **A key is handed over as its value**, against the table below. In step 1
  an integration runs in the studio's process, which holds the key or can
  read the `.env` it comes from: hiding the value from code that shares the
  process would protect nothing. What the description gives is the name,
  so that a call cannot ask for a key it did not declare. Step 2 must
  decide again before code from outside runs: a transport that adds the
  key to requests for the hosts the integration declares, so that the value
  never reaches it.
- **The approved cap is passed by the tool.** In step 1 an integration's
  tool hands `rented.run` an `approvedUsd`, as the studio's own rented tools
  pass the one their call carried, because an integration is this
  repository's code; the host adds no approval parameter and reads none
  from the call, so an integration that passes a number of its own rents
  without the operator's approval. What the studio holds regardless of the
  caller is the unit's budget (the ceiling never past what it has left),
  the time limit (what that ceiling buys at the machine's price per hour as
  the studio reads it, not an estimate's length), the settlement at the
  real cost and the delete. Step 2 must decide again before code from outside runs: the
  cap has to come from what the operator approved (the call as the studio
  received it, or a signed approval), never from the integration's code.
- **An integration's rented runs share the studio's names.** Its `job`,
  `recipe`, `fingerprint` and `owner` are passed as given
  (`rented-service.ts`): `job` keys the measured speeds
  (`.render/rented-speeds.json`) and `recipe` and `fingerprint` the
  recorded images (`.render/images.json`), and nothing is scoped by the
  integration's id. An integration's runs can so change the estimates of
  the studio's own jobs on the same machine, or the image they start from.
  Step 2's to scope.
- **What the interface cannot hold yet**, found reading the tools that would
  move next; the groups that move money and rented machines answer it:
  - a run over several units (`runRented`'s `split` in `rented.ts`): a call
    has one unit or none, and the rented service pays from that unit. The
    library's ledger is answered for a unit with no budget of its own (a
    source pays its rented runs from it, as the speech tool always did); a
    tool in no unit is not handed the rented service;
  - a reservation settled by a later call or another process
    (`settleLeftOpen` in `spend.ts`): a call's services end with the call.
    For a rented machine it is answered behind the service, because it is
    `runRented`'s: a machine that cannot be shown deleted keeps its
    reservation open, named in its lease, and the operator's
    `sergio machines stop` settles it later. An integration cannot leave
    one open on purpose;
  - a source unit, which has no ledger: `{ dir, label }` does not say which
    kind of unit it is. A tool can now ask for a unit with a budget
    (`unit: "budgeted"`); one that takes any unit and pays is refused on a
    source by `money.paid`, in `episodeOf`'s words;
  - a call the operator's subscription covers (`includedCall`) and a
    receipt beside a result: no tool moved uses them. A rented machine is
    answered for one run in one unit; what the service does not hold yet is
    what no engine on it needed: choosing the machine from a unit's
    `executors` defaults (the tool still names it), an image built and kept
    for later runs (`rented-render.ts`'s `inFlight` and prepared images),
    a tunnel to a port on the machine (ComfyUI), and an approval checked
    before the work is prepared (the tools' own early `requireApproval`);
  - the harness's model registry (`ctx.modelRegistry`, read by the image
    tool in `capability-tools.ts` for a Codex login): a call does not carry
    it.
- **A description has no capabilities, requirements, readiness, skills, jobs
  or workflows.** `pva_capability_status` still says `graphics-rendering`
  from `capability-tools.ts`; the component in `compose.config.json`, the
  reference page and the tools named in the executive producer's skill are
  not made from descriptions. A new tool's line in `docs/running.md` and in
  `READ_ONLY_TOOLS` is still written by hand.
- **A failure may still be returned.** The moved tool returns `isError` as it
  did, so the result keeps `isError` for tools moved unchanged.
- The order of the tools as the MCP server lists them changed: integrations
  come after every tool of `studio/agent`.

## Context

ADR-0032 drew one line: a package knows nothing of the studio, so that it can
be used without it. Two things are true today.

**The reason given has not happened.** All twenty `@av/*` packages are
`"private": true`, none is published, and nothing outside this repository
uses one.

**Adding anything still means changing the studio.** Measured on `main` at
v0.6.0, over the 180 changes since June:

- 66 changes touch `packages/`; 37 of them (56%) also touch `studio/`.
- `studio/agent/extensions/index.ts` changed in 27 of them,
  `compose.config.json` in 22, the vocabulary in 13.
- 14 changes added a `*-tools.ts` file to `studio/agent/src/`. Every one of
  them also edited `extensions/index.ts`; 7 edited the executive producer's
  `SKILL.md`; 7 edited `studio/agent/package.json`; the smallest of them
  (one tool, no new package) is four files: the tool, its test,
  `extensions/index.ts` and `tests/extension.test.ts`, which keeps the list
  of tool names by hand.
- `studio/agent/src/` is 23,898 lines in 69 files against about 40,000 in all
  the packages together. 43 of those files (18,370 lines) register a tool or
  import an `@av/*` package: they are integrations. The other 26 (5,528
  lines) are what the integrations lean on. `capability-tools.ts` alone is
  2,476 lines and registers 27 tools of a dozen providers.

`docs/contributing.md` already says it of its own eight-step checklist: "This
is still too many manual integration points."

### Why the line turns into "everything is written in the studio"

The rule forbids a package to import the studio. That alone costs little. What
costs is that **the studio's services can be reached only by importing them
from inside `studio/agent/src/`**. Counted over the tool files:

| What an integration imports | Files that import it |
|---|---|
| `./rented.js` (the one budgeted door to a rented machine) | 15 |
| `./config.js` (settings, keys by reference) | 14 |
| `./trust-guards.js` (a path stays inside its unit) | 12 |
| `./machines.js` | 10 |
| `./workspace-target.js` (episode, channel source or film unit) | 9 |
| `./spend.js` (reserve, call, settle on the unit's ledger) | 8 |
| `@studio/contracts/src/layout.mjs` | 27 |
| `@studio/contracts/src/budget.mjs` | 13 |

An integration needs these to keep the studio's promises: nothing is written
outside the unit, nothing is spent that was not reserved, every result has its
receipt and its line in the journal. A package may not import them, and there
is no other way to be given them. So the only place an integration can be
written is the studio itself. The line is sound; what is missing is the other
half, a way for the studio to **hand** its services to code that does not
import it.

### Where "declared, not coded" already works

Much of the studio is already open in exactly this way, and none of it needed
the application to know what it loads:

- ComfyUI workflows are declarations (`@av/comfyui`): a graph with
  placeholders, its inputs and outputs, the packs and models it requires with
  the url of each, and first guesses for a rented GPU. They are read from the
  package, from the library and from a channel or a film
  (`studio/agent/src/comfyui-workflows.ts`).
- A job is a `<name>.job.yaml` (`@av/jobs`) found in the studio, in a channel
  or in a kit, and run by one tool, `pva_run_job`, on this machine, a fixed
  workstation or a rented one. A library's job runs on this machine only when
  the operator approved it (`approvedLocalShell`).
- `studio/agent/src/executors.ts` chooses where a job runs from settings and
  says of its keys: "this module does not list them, so a new job type needs
  no change here."
- `@av/machines` has a provider interface (`ProviderDefinition`,
  `registerProvider`). Only the two built-in providers call it, because
  nothing loads code from outside.
- A series release carries its compiler and validator as sealed code, checked
  by hash before it runs (ADR-0041). Kits, pipelines and skills live in the
  library (ADR-0042, ADR-0044, ADR-0066).

What is closed is the other side: tools, capabilities and whatever spends
money or writes into a unit.

### The case that raised the question: rented machines

Issue #248 asks to move RunPod rentals out of this repository, because a new
model on a rented GPU means work in the studio's code. Read against `main`:

- **A ComfyUI model needs no studio code**, if its workflow is declared with
  the url of every model: `comfyui-rented.ts` installs from the declarations
  (`installPlan`) and refuses a model with no url. That is what the code
  says; it was not tried for this record, and #226 says every engine's first
  estimate on a rented machine is still assumed.
- **Anything that is not ComfyUI does.** Five files in `studio/agent/src/`
  each bind one engine to the rented door: `comfyui-rented.ts`,
  `qwen-rented.ts`, `rented-render.ts`, `blender-place.ts` and `job-tools.ts`.
  A sixth engine is a sixth file there, unless it fits a `job.yaml`.
- **The door itself is in the agent.** `rented.ts` (1,037 lines) holds the
  approval, the estimate, the reservation, the lease and the settlement
  (#224). It cannot move to a package, because it reads the unit's budget.
- **The roles are a closed list.** `ROLES` in `packages/machines/src/file.ts`
  is five names; a role's fields are checked one by one.
- **The machine is declared before the run.** A rented machine is a
  `provision` block in the machines file, with its types in the order to try
  and a price ceiling. The RunPod provider tries those types in that order
  and reads the provider's catalog only to hold a type to the ceiling; the
  planner compares the declared machines, cheapest first. Choosing among
  everything the provider has in stock at the moment of the run, and
  replacing a machine that downloads slowly, are done nowhere. Both would be
  a provider's behaviour behind `Provisioner.start`.

So the complaint is right about the shape, and the code shows where: the door
that keeps the money honest lives where only the studio's own files can reach
it.

## Decision

**1. The line of ADR-0032 stays, for another reason.** A package does not
know the studio because a provider must not know the production: that is what
lets it be tested without a library, keeps the gateway and the runtime free of
every provider, and is the condition for the rest of this record. Being
"reusable outside" is no longer the reason given.

**2. An integration is one module that describes itself.** It lives in one
folder and exports one description:

- its id and version;
- the tools it adds, each with its name, its schema and its `execute`;
- the capabilities it provides and what it requires (binaries, keys by name,
  machine roles);
- how it says whether it is ready;
- the skills, jobs and workflows it brings.

`extensions/index.ts`, the list of tool names in the tests, the tools named in
the executive producer's skill, the component in `compose.config.json` and the
reference pages are **made from the descriptions**. Adding an integration adds
a folder and nothing else.

**3. The studio hands an integration its services; the integration never
imports them.** A tool's `execute` receives them as an argument. The first
version of that argument is exactly what the tool files import today, no more:

| Service | What it is today |
|---|---|
| the unit and its paths | `workspace-target.ts`, `trust-guards.ts`, the contracts' layout |
| money on the unit's ledger | `spend.ts` (`paidCall`), the contracts' budget |
| a rented machine | `rented.ts` (`runRented`), `executors.ts`, `machines.ts` |
| results | a file never overwritten, its receipt beside it, its line in the journal |
| settings and keys | `config.ts`: a key is named by the description; in step 1 its value is handed over (see Status) |

The types of that argument are one small package on the `packages/` side,
with no import of the studio; `studio/agent` implements it. An integration
depends on that package only, so `check:boundaries` keeps passing and gains
one rule: an integration imports neither `@studio/*` nor a file of
`studio/agent/src/`.

**4. What the studio promises is kept by the services, not by each tool.**
A tool that writes into a unit does it through the service that guards the
path and leaves the receipt; one that spends does it through the service that
reserves first. The record of a cut (ADR-0073), a signed decision and the
operator's mode stay the studio's own code and are no integration's business.

**5. It is done in three steps, and each can be the last.**

- **Step 1, inside this repository, with no promise to anyone.** The
  interface is written from three integrations moved onto it, not before:
  one small (archive media), one paid (a fal video model) and the rented door
  with one engine on it. Registration is generated. The interface may change
  freely until the third is done.
- **Step 2, from outside the repository.** An integration is loaded from the
  studio folder or a library, named by the hash of what was loaded and
  approved by the operator before its code runs, as a sealed release and a
  library's job are today. Its version is written in the receipt of what it
  made. A capability it adds has a name in its own namespace; two
  integrations that claim one capability are refused until the operator
  chooses (ADR-0015: no silent choice).
- **Step 3, a published interface with versions.** Only when someone outside
  writes an integration. Until then no change of the interface is a breaking
  change.

**6. The production is not an integration.** The runtime, the contracts, the
gateway, a film and its cut, an episode, the journal and what the studio
guarantees stay the application. Integrations provide capabilities:
generating, synthesising, rendering, measuring, renting.

**7. A tool server beside the studio stays possible, and is not this.** A
harness can already be given another MCP server, and its tools need nothing
from this record. What they make is not reserved on a unit's budget, not
guarded inside a unit and not in its journal, unless a studio tool records it
afterwards. That is right for work that spends nothing of a unit's and writes
nothing into it, and wrong for the rest.

**8. For #248 this means:** renting can leave this repository as soon as the
rented door is a service (step 1) and outside code can be loaded (step 2).
Choosing a GPU at the moment of the run and replacing a slow one belong
behind `Provisioner.start`, in whichever repository the provider lives. A
job's declaration (the memory it needs, its models' urls, its graph, its
first estimates) is what a ComfyUI workflow here already declares; the two
should be one format, not two. Whether rentals move before step 2, as a tool
server whose receipt a studio tool reads, is #248's own decision.

## Alternatives considered

- **Stay as it is.** Costs nothing now and keeps every change free to cross
  the whole tree. Every new capability keeps costing eight steps, and from
  four files to over a hundred, and whoever writes one keeps having to write
  it in the studio.
- **Let packages import the studio.** The glue moves into the packages and
  every provider depends on a version of the contracts. Nothing gets smaller,
  and a provider can no longer be tested alone.
- **A plugin interface for everything, now.** 18,370 lines to move during an
  alpha, with an interface designed before three uses of it exist, and a
  promise of stability to authors who do not exist yet.
- **Every integration its own tool server.** The cheapest to start and truly
  separate, but each one must rebuild the budget, the guard and the receipt,
  and the studio can vouch for none of them (decision 7).

## Consequences

- A new tool is one folder: its description, its code, its test, its skill.
- `capability-tools.ts` is taken apart by provider as integrations move; it
  is not rewritten in one change.
- The 5,528 lines the integrations lean on become a named surface. That is
  work of its own: today they are reached as files, with whatever each
  happens to export.
- The glue does not shrink. The same lines are written; they are written in
  one place per integration and can be written outside this repository.
- From step 2 on, code that the application did not review runs with the
  operator's rights. The operator's approval by hash is the only guard, as it
  is for a library's job; an integration is not sandboxed.
- From step 3 on, the interface cannot change as freely as the gateway's
  answers did in v0.6.0.

Not known, and said here so that it is not taken for known:

- How much of an integration's code is the same in every integration (schema,
  guard, call, receipt) and could be written once. Step 1 measures it.
- Whether the engine as packaged per system (ADR-0062) can load code from the
  studio folder at run time. Step 2 has to show it before it promises it.
- Whether the rented paths work against a real provider through the tools:
  #226 says a Remotion batch has not run live through them.

Rough sizes, in changes of the size the gateway's groups were in December:
step 1 two to three, step 2 three to five more, step 3 unknown until there is
an outside author.
