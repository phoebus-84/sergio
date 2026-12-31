# ADR-0135: What an earlier review holds, where nobody is asked now

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0006](0006-autopilot-is-bounded-not-unattended.md) (autopilot is bounded),
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) (each level of a film runs a pipeline that
says how much a person is asked) and
[ADR-0126](0126-a-stages-status-says-who-accepts-it.md) (a stage's status says who accepts it).
[ADR-0107](0107-a-spec-sent-back-holds-the-building-of-its-episode.md) is not changed.

## Context

Who decides in a film, a scene or a shot is the pipeline it runs, and a person can change it while the
unit is under way. The unit's journal keeps what the pipeline before asked, and how it was answered.

An approval is bound to the stage's definition, gates included, so the change invalidated it. A request
stayed open, for a review that nobody was asked for any more and that no decision could close. A
rejection stayed too, and running the stage again wrote nothing that ended it. In each case the stage
read `completed`, the next one was `blocked`, and only going back to the pipeline before freed it.

## Decision

**Where the pipeline a unit runs now declares no review of a stage, an approval given earlier and a
request nobody answered hold nothing. A rejection holds until the stage stands on work completed after it
that gives something else in place of what was rejected.**

- **The stage is `completed`, and what needs it goes on.** The status does not say it waits for a
  review. A decision on it is refused as before: it declares no review.
- **Why a rejection holds.** Somebody looked at that work and said no. Changing who is asked from now on
  says nothing of that work, and must not turn a no into a yes. What answers it is other work: the stage
  is run again, gives something else, and then nobody is asked.
- **A no is to the files it was made on, and is answered by something else in their place.** A rejection
  records each file by its hash. It is answered when the bytes of at least one rejected file are gone from
  the take, and the take holds bytes that were not rejected. Told by the bytes, whatever the files are
  called: the same files, one of them renamed, one left out with nothing new, or a new one put beside them
  all, are not an answer; one of them changed is. A later take that comes back to the rejected bytes is held
  again. Where a rejection names no files, or the take kept none to compare, run again and completed after
  it is enough.
- **What does not end a rejection**: a request for a review; a claim taken and given back, or that failed;
  an approval that is not proven to be a person's of this unit, where the rejection was a person's; an
  earlier approval written again. A person's approval signed after the rejection ends it, as it did.
- **It is told by the take the stage stands on.** A new attempt kept beside a take that a person holds
  does not end it until the new one is chosen, by a person, and choosing the rejected take again puts it
  back.
- **The status says it.** The stage is `completed`, with `stateReasonCode: review` and a sentence that
  gives the note and what frees it; the stages after it are `blocked` with the same. It points at a take to
  choose only where there is one that no rejection holds.
- **Going back to a pipeline that asks is as it was.** An approval of the same output, under the same
  definition, counts again. What was done without asking waits for a yes.
- **A stage that declares a review is judged as before**: a change of its definition, its gates
  included, still invalidates an approval.
- **Only the unit's own pipeline has this reading**: the one the library declares for the unit, or its
  level's default. A stage judged by any other pipeline a caller names is held by every review on record,
  as before.
- **And only when it was read.** That nothing is declared is known from there being no file, or from one
  that is read and is empty, or has no such key: the level above is then asked, and last the default. A
  `pipeline.yaml` on the unit's path that is there and cannot be read, or says what is no pipeline, and a
  manifest in the unit's `pipelines/` folders that cannot be read or does not hold to the schema, leave it
  unknown what the library asks: every review on record then holds, as before, and the status names the
  file, by its place in the library, and says that it is to be mended or taken away.
- **A file whose name begins with a dot is no pipeline**, valid or not, as a folder so called holds none: a
  system or an editor leaves such files beside what a person wrote. It is neither read nor counted.
- **Nothing is written.** No receipt, journal line or request is changed, added or removed: the rule is
  in how they are read.
- **One function**, `standingRejection` (`studio/runtime/src/execution/unasked-review.ts`), asked by the
  review gate for a film, a scene, a shot, an episode and a library's own pipelines alike. It goes by what
  the pipeline declares, never by its name.

## Limits

- Leaving a bad file out is not an answer by itself: with nothing made in its place, the rejection holds.
- A rejection is compared with the take as the journal records it. Files changed on the disk with no
  completion are drift, which the status shows, and which stops no stage after it, as before.
- A stage that always gives the same files stays held until what it is made from changes, or a person
  decides on it under a pipeline that asks.
- Going back to a pipeline that asks, an approval is of the files it names, and says nothing of any other,
  as it always was.
- A person's own choice of an earlier take does not end the rejection of a later one, also when they had
  approved the earlier one: the stage does not stand on work completed after the no.
- One manifest that cannot be read, in a `pipelines/` folder that a unit reads, keeps this reading from the
  unit whichever pipeline it runs, until the manifest is mended or taken away.
- A person who rejected a stage and changes their mind after the switch cannot approve it: it declares no
  review. They have it done again, or go back to the pipeline that asks, approve, and switch again.
- Where a person rejected a stage whose review the agent may give too, and the agent approved it after,
  the change makes the rejection hold again until the stage gives something else: only a person's approval
  answers a person's rejection here.
- A spec a person sent back is held by ADR-0107 whatever the pipeline asks, and running it again does not
  free it. Stages that follow an episode's files are completed by the files, and nothing here changes them.
- This says how records are read, and not who may change a unit's pipeline.

## Consequences

- Who loses something: a manifest whose name begins with a dot is no longer read. Rename it.
- A unit stopped by such a change before this record goes on by itself: nothing has to be repaired.
- A client that shows `stateReason` on a `completed` stage shows why the film stands still. The contracts
  are not changed.
