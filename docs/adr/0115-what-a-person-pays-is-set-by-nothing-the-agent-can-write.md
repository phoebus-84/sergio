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
  removed nor left unreadable. By the tools' own writers a unit's settings are a
  person's, as a series' and a channel's are. A level that is renamed, moved to a
  place of its kind or deleted whole takes its budget with it, as it takes its
  ledger. Settings that cannot be read, or whose budget has no limit that is a
  whole number, stop a paid call, and not a call that costs nothing.
- **What was spent before the ledger.** An older production's costs are taken
  into the journal once, by the first reservation asked for, whether it is then
  made or refused: a `spend-carried` line, or `older: "none"` on the reservation
  when there were none. After that the file is not read. A cost that is not a
  whole number of micros from 0 up is an attempt whose cost is not known.
- **Sound paid by its length** (an alignment by ElevenLabs, a speaking picture).
  What a file says of its length and what is in it can differ, and two programs
  may read it differently, so measuring it is not enough. The engine decodes the
  sound into a copy of its own, and that copy is what is measured, priced and
  sent. It loses nothing: PCM in a WAV, at the file's own rate and channels (two at
  most), 16 bits, or 24 where the file has more. A WAV is as large as it was; an
  MP3 or an M4A some ten times larger. It is held in memory, and no file is made of
  it. A take to be aligned is an hour at most: a longer one is refused before
  anything is reserved. A request is still known by the file, so the same take asked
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
  lost may have made a machine, and is settled at what was reserved.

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
- An account that pays less than a published price has the published one set aside,
  and settled, as Atlas does not say what it charged.
- The first approval of a machine after it is asked about holds for its later runs
  too, while the machine is as it was.
- This is held by the engine's tools and routes. A shell is not: ADR-0073 says what
  that means. The checks against the reservation hold whoever wrote the file, within
  the reservation's cap and time.
- The note of a paid job (a location's) still names the reservation it closes and its
  price: that is a step of its own.
- A start on RunPod that fails before anything is asked, for want of an SSH key, is
  still settled at what was reserved.
