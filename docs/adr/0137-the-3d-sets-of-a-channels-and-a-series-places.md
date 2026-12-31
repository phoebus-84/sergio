# ADR-0137: The 3D sets of a channel's and a series' places

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0057](0057-atlas-builds-location-sets-behind-world-capabilities.md) (a film's sets, and the tools that make them) and
[ADR-0133](0133-a-channel-and-a-series-have-places-of-their-own.md) (the places of a channel and of a series), whose point 9
said where these sets would live. Amended by
[ADR-0138](0138-a-sets-record-is-the-engines.md): `set.json` is the engine's own record, a film's sets go by the same road, and a job that was never sent waits for nobody. Points 4, 7 and 8 say what holds now.

## Context

A film is one work with one purse: its sets, its ledger and the calls that make them are all its own. A place of a channel or of a
series is gone back to by many episodes, and each has a ledger of its own. A set of such a place is made once for all of
them, and somebody pays. Two may ask for it at once, from two processes. And a call may end, with its process, between the
request and the answer.

## Decision

1. **A set of a place is in the place's folder**: `locations/<id>/sets/<set>/` of the channel, or of the series, laid out as a
   film's. The path is made by `placeSetPath` of `layout.mjs`, from `placePath`, and by no tool. Nothing of it is copied into an episode.
2. **An episode asks, and pays.** The four tools that make a step take `channel`, `series` and `episode` in place of `film`, all
   three or none, and refuse without them. The price is known before, and set aside on the ledger of that episode, under its budget: by the same
   functions as a film's (`paidCall`, `resolveBudgetEnvelope`). No price known is refused under a budget; settings that cannot be read start nothing.
   Nothing is set aside on another episode's ledger, nor on one of the channel's or the series'; what a job set aside on its own
   episode's is closed there by whoever asks next, when its call could not.
3. **The place is the one the episode's series sees by that id**, its own before its channel's. No call names an owner, so no
   call reaches another channel's place, nor a series' that is not the episode's. A series' own place that is `broken` stops a step, where a reading
   passes over it: what is paid for would go in the channel's while somebody is about to mend the nearer one. Its pictures are
   named by their path in the place's folder, as its record names them.
4. **A set says who asked.** Its `set.json` has `of`, the channel or the series, and `askedBy`, the episode that began it, in place of `film`; so
   has the provenance of each step, and each step in `set.json` its own `askedBy`. A film's records keep their shape, and nothing is migrated.
   `set.json` is the engine's record (`place-set`, ADR-0138). Who pays and what is under way are not in it: they are the ledger's and the note's to say.
5. **A set has one job at a time**, whatever its step and whoever asks. While one call is at it, another is refused at once and told. A job
   that outlasts its call is noted, with the episode that began it. Another episode is told whose it is and starts nothing; what the job makes is there for it once it
   is collected. A film's set may have a job for each step, as before.
6. **The note is written before the request leaves**, with the request, the name it is sent under (`Idempotency-Key`) and the reservation. So whatever stops a
   call after, the same episode asks again and the same request goes again under the same name, on the same reservation. No second one is prepared or reserved.
   A request that was never answered is sent again for 24 hours. That is a choice made here, and no fact of the provider's: how long it remembers a name is not in its documentation.
   Just before the note is written, after what may take long, the call looks again whether the set is still its to work on, whether another job was noted and whether the step was made
   meanwhile. While the settings or the prices cannot be read nothing is sent, a noted request that was never answered among it.
7. **The note is the engine's own record**: `.place-jobs/<place>/<set>.json` in the folder of the level (`place-jobs`), written by no route of files
   and no other tool. It is beside the places and not in the set, whose other files are anyone's. It does not travel (ADR-0130): it is collected on the
   machine whose ledger has its reservation. Whose a job is is read from the ledgers, not from the note's word: the episode that has the reservation goes on with
   it. When none has it, the episode was deleted, or its folder is elsewhere, and any may: a job the provider has is collected for nothing, and one that was never answered is
   set aside for again by who goes on, under the same name.
   **It goes by its own mark alone**: written once the files are kept or the job has ended, and after its reservation is closed. Nothing the set's files say ends it.
   One that could not be closed is said, and closed by the next asking of anyone.
   **Beside it is what this machine knows of the set's jobs** (`<set>.record.json`, and a file in `<set>.sent/` for each reservation a request may have left on), which outlives each: which names the provider
   answered with a job, how many jobs of a step ended with nothing made, and how many times it was made. **Money is given back by what is known, and never by what is missing**: a reservation is given back, by the next
   asking of its episode, when it was made on this machine (a mark made up here is in it) and no request can have left on it, which is written down just before one does (ADR-0138). Any other that is open for the set stays open, counts, and is said:
   the ledger may have come from another machine, or a note may have been taken away by hand, and whether a job runs for it is then not known.
   **A call that finds it has lost the set once its job is noted is as one that ended there**: it sends nothing and leaves the note and the money, which another call of that episode may have taken up. The next
   asking of that episode goes on with that job, and of any other lets it go, when its request never left, and gives the money back; or, if the step was made meanwhile without it, lets the note go, and gives its money back unless the provider ever answered that name with a job.
8. **The episode that began a job stops it.** The note goes when the job has ended, and not when stopping was asked for; one that had finished stays to be
   collected. `giveUp` forgets one that can be neither collected nor stopped: its price stays on the ledger, and the step asked for again is a new payment.
   A job that ended with nothing made, stopped, failed or given up, is counted by the engine beside the note, and the count is in the name of the next: asked for again, the step is a new
   job. Should the provider answer a new request with a job that had ended before, nothing is paid for it: the reservation is given back, and what that job made, if anything, is collected.
   It is taken for an earlier one only when this machine knows that the provider had a job by that name, and it was asked for once now. The provider's clock says nothing here: what is not known to be
   earlier is this asking's own, and is paid.
9. **No link is followed below the level's folder**, to read a picture or a set, to write one or to note its job.
10. **`pva_stage_shot` takes such a set by its place** (`locationSet`), as an episode sees it; there the rule of the places holds as it is, and a broken nearer one is passed over.
11. **`GET {level}/places` says each place's sets**, as a film's answer does, with who began each and the job it has. The schema is closed: a
    client of an earlier contract refuses the answer.
12. **A person runs the four tools at an episode** by `POST {unit}/tool-runs`, as at a film: the address names the episode, and so who pays.

## Consequences

- A set is paid once for every episode that uses it, by the episode that asked first for each step. Nothing shares the cost out.
- An episode does not say which sets it was staged in but in the provenance of each shot. A set is never written over, so one that was used stays as it was.
- The set goes with its place: a series renamed takes its places, their sets and their jobs. A place deleted whole takes its sets, and no folder is kept.
- A series that makes a place of its own of an id its channel has begins with no set. If an episode of it has a job under way for the channel's, that one is collected first.
- **An episode that was deleted takes its ledger with it.** What it set aside or paid for a set is then on no ledger, and counts against no budget: the set and
  its provenance say what each step was taken to cost, and who asked. A job of its that another episode collects for nothing is so too; that episode's ledger has no
  line of it. Only what is asked again, for a request that was never answered, is on the ledger of who goes on.
- One job for a set, whatever its step, means that views and a mesh of the same set are not made at once, as a film's may be.
- **An episode renamed while its job runs** goes on with it by its new name, as its ledger went with it. Should another episode ask first, that one collects the job for nothing, the
  reservation of the first stays open, and the set names the one that collected as who paid.
- The name of a set's folder is a person's to change, but not while a job is noted for it, which the engine refuses (ADR-0138); and so are the files beside its record. Renamed or deleted on the disk while a job runs, a set may cost
  its next step a second time, on the ledger of who asks then.
- A place that is deleted and made again under the same id has the job that was noted for the first: it refuses other steps until that one is collected or given up.
- What stays open on a ledger because no job is known for it here is closed by no tool: it counts against that episode's budget for good.
- A series' own place and its channel's of the same id share one hold: while a call is at a set of the one, a call at the set of that name of the other is refused, and may ask again.
- A process stopped after its last look at the set, in the moment before its request leaves, sends it when it wakes. Its job is noted by then, with its money: another episode is refused
  meanwhile, and the same request gets the same job by its name. Only when that job was given up while it slept does it begin one that nobody collects.
- **Two machines that share a channel do not see each other's jobs.** Asked on both, a step is two jobs, and two episodes pay.
- A name that the provider forgets within the 24 hours is a new job there, and the ledger has one.
- A call held up for minutes holds the set for as long. Another set of the place is free meanwhile.
- A channel shared before this has a `.gitignore` without `.place-jobs/`; its sets travel as the rest of the place does, and may be large.
- Left open: the agent's tools take the episode that a call names, as every tool of theirs does, and are not held to one; what a step costs is still not told by
  `pva_estimate_cost`, for a film or an episode; a set is not deleted by any tool; money that stays open for a job that is not known here has no way out yet, which is a person's to be given; and no view of the application shows one yet.
