# ADR-0142: A unit's full journal is set aside by a person, and work goes on in a new one

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0139](0139-a-file-of-a-level-is-read-by-one-careful-reader.md) (a journal is read up to 64 MiB, and the engine does not write it past that), whose first limit it lifts for a unit's journal,
[ADR-0136](0136-who-may-change-who-decides.md) (work under way) and
[ADR-0103](0103-a-request-that-starts-work-may-carry-a-key.md) (a request sent again).

## Context

A unit's journal is where the state of its stages, its takes, what a person decided and what was spent are read from, whole, each time. It is read up to a length and written no
further, so a unit that reached it took no more work, and nothing but the journal itself could say what its stages were.

## Decision

1. **A person sets a unit's journal aside**, an episode's, a film's, a scene's or a shot's: `POST {unit}/journal/aside`, or `vpr journal <unit> aside`. Never the agent, and never the engine by itself. It is asked once the journal
   is over some 30 MiB, where every line is added with the unit's ledger held. `dryRun` says what would be and changes nothing.
2. **The old journal is kept whole, beside the new one**, as `journal/events-<when>.jsonl`. It is the same file under another name, and a copy where the disk gives no file a second name. The new one is written beside, and takes the journal's place in one step: a process
   ended before that step leaves the journal as it was, and what it left is cleared the next time.
3. **The new one begins with a line of its own, and then with the lines of the old one that are still in force, as they were.** The first line, `journal-set-aside`, names every journal kept with its length, and says of each stage how many attempts and takes
   are in those alone and the highest number any had. An attempt is numbered past the highest there was, by that line and by the lines themselves, and the limit of a stage's tries counts those the line tells of. The lines that are carried:
   - everything spent and put aside, always whole: money is not summed up;
   - of each stage, its last success and all since, the take it stands on, every choice of a take with that take, and the reviews that hold or that wait; and everything a person decided, as they signed it. Another
     reader may tell another thing of a person's line than one's own does: with a key that was replaced, in a channel that several decide in, or of a unit that was renamed;
   - what came over a stage since it was last done and approved, a try more that was granted, the pairings that an approval proves, and what a person had changed of a take's files;
   - each run that has no end yet, each step that a process was stopped in, and each freeing of space not yet known to be said.
   Before anything is changed, what the lines carried say of every stage is held against what the whole journal says, for whoever asks and for a reader who holds no key. Where they differ for a stage, all of its lines go.
   The first line also names the lines of a stage that were left behind, by the end of their ids, up to 5,000.
4. **What a person loses is said before.** An older take, one that no stage stands on, cannot be chosen once its lines are in the kept journal. The dry run and the answer name those takes, stage by stage, and the list of takes says how many after.
5. **Nothing is freer for the agent.** A journal with that first line is of work under way, whatever else it holds. What the agent may claim, decide, change, move or delete is answered as before, by the same rules.
6. **What is older is read where it is.** A unit's history names the journals kept and, asked with `aside`, pages one of them by the same reader. Nothing is put back from there. Files and cuts are put back by their own kept versions, as before, which need no line.
   A page of a film's, a series' or a channel's history names the kept journals of its units and has none of their lines. A file in the folder that no first line names, or one that is named and gone or of another length, is said to be, and what is named by nobody is not read as the unit's.
7. **Who was reading goes on.** The event stream says what was added to the old one and not yet said, then the first line of the new one and what comes after the lines it began with: each once. A reader by an offset finds another file, and begins again. A place in a page named before is refused, with where the older lines are.
8. **A request sent again starts nothing.** With its key it is given its answer, or, where that was never written, told that what became of it is not known: the new journal is not taken as proof that the work never began.
9. **Two copies merged are made one journal by the same act.** Whether a journal is one is told by its own lines alone, and never by a file that a person may delete: the first line is first and alone, what it says was carried follows it, no line is there twice,
   none that was left behind is back, and what it says of each stage can be told. Lines that are only older are in force: a clock that was behind makes them, and a copy that was paid for something meanwhile.
   As git merges a journal, one copy that went on with the old one most often leaves a journal that is one, and nothing is to be done. Otherwise the unit is `blocked` with `JOURNAL_MERGED`, whose sentence names the way on: **a person sets the journal
   aside, whatever its length.** The lines are then taken in the order of their ids, which is when each was written; one that is there twice byte for byte is taken once. What they say of each stage is held against what they say in the order of the merged file,
   and a stage of which the two do not say the same begins again (10). So no stage is freer after it than one journal with every copy's lines would have it, had nobody set one aside: neither in the order they were written, nor merged the same way. The dry run says what will be: each stage's state, its take and its decision, and what was spent, which is the same before and after.
10. **A stage whose lines tell no one story begins again.** Two copies at work at once on one stage may leave lines that cannot be put in one order, or that say one thing in one order and another in the other. So does a stage that the agent
   approved after a person sent the same work back, which it may not have known of in its copy. Nothing of such a stage is accepted, what was sent back stays sent back, its tries since it was last done stay tries,
   and it is numbered past them all. A claim that somebody is at is over, by a line of the engine's, and is one of those tries: it cannot be completed any more. What was done on what it had made is stale from then on, by the unit's pipeline, or everything that was ever done where that cannot be told. The answer says both (`again`, `stale`). The first line
   keeps that it did: when that journal is merged and held another time, the stage begins again once more, since another copy may bring back what it had. Everything it had is in the journal that is kept.
   What is done for copies merged is in a module of its own, which setting a full journal aside asks for in one place and does not need.
11. **A status says that a journal is near its end**, from three quarters of its room, and then that it is full: the unit's own, and in a film that of the level it pays from.

## When it is refused

With nothing changed, and with what a person does next: while the agent is at work on the unit, or in a film on a level above or below it; for a journal with room; for one over 1 GiB; for a link or no file in the journal's place; for a line that is no event, which is named; for a unit deleted meanwhile; and
when more than 32 MiB is still in force, or 60 MiB of copies merged. `JOURNAL_CARRIED_DIFFERS` is there for what should not be: that even all the lines of a stage would say another thing than the journal. `JOURNAL_STAGE_UNTOLD` is of a journal that nobody set aside before and whose lines of a stage tell no one story, which a person mends in the file. A run or a step under way does not stop it: its lines go along and it ends in the new journal.

## A series' episode

Its journal is its own, and is set aside as a shot's is. What is said of a stage, a take, a review, what is spent and what the agent may do is tested for an episode and for a shot alike. Its series' and its channel's own journals are not units', and are left out (below).

## Costs, and limits

- **Money has an end.** What was spent is always carried whole, so a ledger with more than 32 MiB of it, some 40,000 paid steps, cannot be set aside, and the refusal says so.
- **A channel's and a series' own journals, and the library's own ledger, are not set aside yet.** When a channel's or a series' own is full, its files still change and no line says so; when the library's ledger is, nothing more is put aside on it.
- **A channel shared by git.** In a journal that was merged and is one, the order of the file says what is in force, as it always did
  ([ADR-0045](0045-a-channel-is-its-own-repository.md)); in one that a person made one of copies, when each line was written does, by the clocks of the machines that wrote them, and only where the order of the file says the same.
  So a stage that two copies both worked on may begin again though one of them had it done. Where more lines were left behind than the first line names, nothing is guessed of one that is not named, and more stages may.
  The dry run and the answer say when the unit is in a folder of git: take in what the others did before, and send the change at once after, and nothing of this is met.
- **The first line is believed.** A person who edits it by hand, and names a line there as left behind, may have that line told nothing of after. No route writes it, and the agent's credential does not reach it.
- **A note that an attempt has no recorded start** (`gaps`) is not said any more of an attempt left behind.
- The files of takes left behind stay under `attempts/`, and freeing space keeps their earlier copies while the kept journal names them. Nothing deletes a kept journal by itself. A person may, and what it alone said is then lost.
- Lines signed with an operator key that was replaced since are signed again in the journal in use, and not in those kept.
- The generations a unit lists, and the steps that can be undone, are those of the journal in use.
- Setting aside took 0.4 to 0.8 s on journals of 31 to 60 MiB of ordinary lines, some 4.5 s with 30 MiB of money, and 1 to 2 s with 30,000 to 58,000 attempts at eight stages, holding up to 170 MiB. Other writers of that unit's journal wait meanwhile, or are told to ask again.
- **With tens of thousands of attempts in one journal the act, and any status, hold the gateway's one thread for a second or two.** The replay finds an attempt by its claim now, and no longer looks through them all at each line: a status of 50,000 attempts takes 0.6 s where it took 4.
- A status costs a look at the length of each journal it concerns: 0.1 ms a shot, measured on a film of a thousand.
- Tried on Linux. On Windows and macOS, putting the new journal in the place of one that another process has open was not.
