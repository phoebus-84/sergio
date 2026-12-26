# ADR-0115: What a person pays is set by nothing the agent can write

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0060](0060-disposable-machines-run-batches-on-request.md) (rented
machines), [ADR-0103](0103-a-request-that-starts-paid-work-is-made-once.md) (a
paid request starts once) and
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(whose a file is), and adds to the last which files are a person's and which the
engine's. Amends [ADR-0057](0057-atlas-builds-location-sets-behind-world-capabilities.md):
an operator's price raises a published one and does not replace it.

## Context

A paid call reserves what it is expected to cost and settles what it did, in the
unit's journal, which only the engine writes. The numbers it does that with come
from elsewhere: a budget in a `settings.yaml`, a price in a file of the
library's `.render`, the length of a recording, the lease of a rented machine.
Some of those files were the agent's to write like any other of its work.

## Decision

**A number that decides what is reserved, what is settled, what a budget has
left, or what a person is asked to approve never comes from a file the agent may
write.** The file is a person's or the engine's; or the number is checked
against something the agent cannot write; or the engine measures it itself.

**A file that is there and cannot be read is not a file that is not there.** It
is said, by its name, and nothing paid starts on it.

| File | Whose | What decides |
|---|---|---|
| a `settings.yaml`'s `budget`, of any level | a person's | as before: the nearest that declares one |
| `.render/settings.yaml` | a person's | the library's own budget |
| `.render/machines.json` | a person's | the most an hour of a machine may cost, and AWS's declared prices |
| `.render/worldlabs-atlas.json` | a person's | a price it gives, where it is above the published one |
| `.render/leases/`, `.render/unsettled/` | the engine's record | what a stopped machine cost, within what its reservation allows |
| `.render/approvals/` | the engine's record | the price a person was last asked about |
| `.render/rented-speeds.json`, `executor-measurements.json`, `images.json` | the engine's record | the estimate, and the cap a person is told |
| `assets/manifest.json` of a unit | the agent's | nothing, once the journal has what it says |
| `artifacts/narration/takes.json`, and the sound itself | the agent's | nothing: the engine prices the copy it sends |

- **A budget.** The agent's credential may change a `settings.yaml` as before, but
  for what sets `agent.mode` and, at every level, `budget`: neither made, changed,
  removed nor left unreadable. That is so of every file of the name in a channel or
  a film, also in a folder that is no level: one set aside is a level again when a
  person renames it, and is then held to no budget the agent wrote. One rule says it
  (`budgetChange`) to the routes and to every tool, a job's results among them. It
  asks a reader of YAML, which each process that writes for the agent says as it
  loads: the tools where each is registered (`run-context.ts`), whichever of Pi, the
  MCP server or the gateway hosts them, and the gateway's routes with the runtime.
  What cannot be read is refused, also in the place of what could not be read, and
  with no reader said, all that says anything is.
  A settings file that a program would write itself is refused before it runs, as
  what it would say cannot be told. By the tools' own writers a unit's settings are a
  person's, as a series' and a channel's are. Settings that cannot be read, or
  whose budget has no limit that is a whole number, stop a paid call, and not a
  call that costs nothing.
- **What a unit may be called is said once** (`isLevelName`, `layout.mjs`), and what
  guards a level's settings, its moves and its older spend, what reads its budget,
  what makes its path and the tools' check of a slug ask it. A name that begins
  with `.` or `_` is no unit's to any of them; nor is `_` itself but in a film,
  where it is the film's or the scene's own level (ADR-0050). It is refused where a
  unit is resolved (`400`, by a route), whatever is on the disk under it. A library
  that already holds such a folder keeps it as it is: it is no unit, so nothing is
  paid under it, nothing shows it that did not, and nothing deletes it. A person
  who wants it for one gives it another name.
- **Where a unit is, is what holds it to a budget**, so a move, a rename and a
  delete are changes of one. The agent's is refused, whole, where a level whose
  own settings set a budget would go, or a folder that holds one; where a unit
  would be held to another budget than it is, another level's or none, inherited
  ones as much as its own; and where a unit that spent under one would be deleted,
  its ledger with it. It is told by the library as it would be after, at every
  level: film, scene, shot, series, episode. A person's same act passes. The agent
  still moves and renames what stays under the same budget, or has none. By the
  routes of a level's files alone can a folder of a unit's be moved or deleted; no
  tool does it, and the writers they share refuse it.
- **What was spent before the ledger.** An older production's costs are taken
  into the journal once: a `spend-carried` line, or `older: "none"` on a
  reservation when there were none. After that the file is not read. It is done
  before the agent's first change of the file or of the folder it is in, by a
  route or a tool, before a move of its unit, at the first look at the budget by
  anyone, or at the first reservation, whichever comes first. So what counts is
  what was there, and never what the agent's change brings. A cost that is not a
  whole number of micros from 0 up is an attempt whose cost is not known. A figure
  so taken in stays: where it is wrong, a person sets the unit's limit higher, or
  lower, by the difference. It is written without the ledger's lock, before a
  change that cannot wait, so two processes at once may each write the line. That
  is harmless: the first in the journal counts, and no other is added to it. That
  there was nothing is noted only before a change that may bring a cost, so what
  makes a unit, which a look may see half made, writes no journal by it.
- **Sound paid by its length** (an alignment by ElevenLabs, a speaking picture).
  What a file says of its length and what is in it can differ, and two programs
  may read it differently, so measuring it is not enough. The engine decodes the
  sound into a copy of its own, and that copy is what is measured, priced and
  sent, as PCM in a WAV. A WAV of 16 or 24 bits in one or two channels keeps every
  sample; an MP3 or an M4A is decoded at its own rate and channels to 16 bits, some
  ten times larger. The rest is converted, and the tool's answer says so: more than
  two channels are mixed into two, floating point and more than 24 bits become 24,
  and a rate outside 8 to 192 kHz the nearer of them. The file is opened once, only
  if it is a regular one, and what is read of it is kept in a temporary folder
  until it is decoded. A take to be aligned is an hour at most, and a sound is
  256 MB at most, as a file and decoded: that is the largest take that is read, and
  it is held in memory; it is 93 minutes of a voice at 24 kHz, 46 at 48, and 23 in
  stereo. A longer or larger one is refused before anything is reserved. A request is still known by the file, so the same take asked
  again is the same request (ADR-0103).
- **Atlas.** A price in the file raises a published one and never lowers it; 0 is a
  price not known. With the file unreadable, or a price in it that is none, no paid
  step begins; a job already sent is still collected.
- **An approval is of a price.** What a person is asked names the machine's cap per
  hour, and the machine's block of the file as it was then is kept
  (`.render/approvals/<machine>.json`). A run of that machine is held to it: with
  the block changed since, nothing starts and it is asked again
  (`price-changed`). So is a run whose file changed between its estimate and its
  start. Another machine's change is no change of it. The engine cannot know what a
  person was told, nor what they answered: `approvedUsd` is the agent's word. It is
  checked against the terms that were asked where there are any, and a machine
  nobody was asked about is not refused for it. What holds is that the file is a
  person's, and that the reservation is within the budget.
- **A machine stopped after its run** is settled against its reservation. It must
  be a reservation made for that machine of that provider; the share is the
  reservation's; a price that is not above 0 and within the cap the reservation
  was made at is replaced by that cap; a time longer than since the reservation is
  cut to it, and one that cannot be told is taken as it. The cost is worked out
  from the two. What was replaced is said, and the line is then an `estimate`.
- **A start that made nothing** is released and not settled: one refused before a
  machine was asked for, or by the provider's own answer. One whose answer was
  lost, or cannot be read, may have made a machine, and is settled at what was
  reserved, whatever a later try of it was answered, and also where the run's time
  limit passes meanwhile. After it nothing else is tried, no other type or zone:
  there could be two machines, and one of them on no record.
  - **AWS**: an answer is lost where the launch timed out in any of its tries, where
    the command's end is not one of its refusals, or where what it says names no
    machine.
  - **RunPod**: where the connection was cut or timed out, and where its answer is
    neither a pod nor one of the refusals known: a 400, a 429, a refused key, or
    its own sentence that there are no instances available. The pod is looked for in RunPod's list by the mark it
    carries, and where it is there the run goes on with it.

What a call itself asks for (a clip's seconds, its resolution, the characters of
a line) decides its price as before: that is the request, not a record of it.

## Consequences

- A library made by 0.10.0 goes on as it is, and nothing has to be moved. Its
  leases and unsettled stops name reservations that say all that is checked.
- What a person may have to do: mend a `settings.yaml` that does not parse, or whose
  budget has no whole `limitMicros`, which was read as no budget; write the
  rate card's price where `worldlabs-atlas.json` had a 0; mend or take away a lease
  or an unsettled stop that cannot be read, once its machine is looked for in the
  provider's console.
- **For a client.** Sergio can no longer set, raise or remove a budget: a person does,
  by hand or in the application, where a write of theirs is as before. The agent's
  credential is answered `403 operator` for it, and nothing of that write is made.
  No tool of the engine wrote one (`studio/agent/tests/settings-writers.test.ts`).
- **What Sergio asks a person to move, rename or delete.** An episode, a series, a
  shot or a scene that has a budget of its own, or that holds one that has. An
  episode going to a series with another budget, or with none; a shot going to such
  a scene. Any of them being set aside from under a budget. An episode that has
  spent under a budget, being deleted.
- **A sound whose header says less than it holds** is sent, and priced, at the
  length the header says, which is what FFmpeg plays of it. The tool's answer says
  that it was cut to what it declares.
- A sound in stereo longer than 23 minutes at 48 kHz, or in mono than 46, is no longer
  sent to be aligned from an MP3 or an M4A: made mono, or cut at a pause, it is.
- An account that pays less than a published price has the published one set aside,
  and settled, as Atlas does not say what it charged.
- The first approval of a machine after it is asked about holds for its later runs
  too, while the machine is as it was.
- **What a budget does not hold.** A budget holds what is under it. A channel or a
  film that Sergio makes has none until a person sets one, so what is spent there
  is held to none. And this is held by the engine's tools and routes, not by a
  shell: ADR-0073 says what that means. The checks against the reservation hold
  whoever wrote the file, within the reservation's cap and time.
- **What is left on disk.** While a sound is decoded, its copy is in a folder
  `pva-sound-` and six letters or digits, in the system's temporary folder, of
  512 MB at most. It is removed when that is done, or fails. An engine that is
  killed meanwhile leaves it there: a person can remove it, and nothing reads it
  again.
- **Names that worked and are refused now**, to a person and to Sergio alike. In a
  channel, a series or an episode called just `_`: every page, route and tool that
  names it says it is no name of a unit. From the command line alone, which asked
  less than the application, also a name that begins with `_` or `.`, or has a
  backslash in it: `vpr` used to work on a folder set aside (`vpr budget
  harbour/_draft/e`), and no longer does. Give it another name first: the refusal
  says so. The application and the tools refused those before. No other
  name changes: `Vol. 2`, capitals, `a--b`, accents, a name that ends in a dot or a
  space are units as they were.
- **A library that holds such a folder** loses nothing. Its files are still read,
  changed, moved and renamed by the channel's own files
  (`/api/channels/<channel>/files`, `…/move`), and by hand. What is refused is to
  work on it as an episode: its pages, its stages, its budget, its renders. A person
  gives it another name, and it is an episode again, with its journal, its budget
  and what was spent. Sergio is refused that rename where a budget or a journal is
  in it, and asks for it.
- **Left.** What RunPod says where it has none to give is known from our fake and
  from what its users quote, not from a call of ours: one real call before a
  release tells. Said otherwise, a
  type out of stock is settled as if it may have made a pod, and nothing else is
  tried.
- **Left.** Some readers pass over a name that begins with `.` and not one that
  begins with `_`: the runtime's discovery of workspaces, the gateway's watcher and
  its small copies of media, the run records of jobs, the pairings of models and the
  pointers to kept versions. None was found to spend by one. The slugs a unit may be
  made with are narrower than the names one may have, and are not the same
  everywhere (`a--b`, capitals, `Vol. 2`).
- The note of a paid job (a location's) still names the reservation it closes and its
  price: that is a step of its own.
- A start on RunPod that fails before anything is asked, for want of an SSH key, is
  still settled at what was reserved.
