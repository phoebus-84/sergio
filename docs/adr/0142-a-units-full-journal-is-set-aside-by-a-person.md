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
   - of each stage, its last success and all since, the take it stands on with the choice of it, and the reviews that hold or that wait, with what a person signed as they signed it. In a channel that several people decide in, every choice and everything a person decided:
     another's key may show what one's own does not;
   - what came over a stage since it was last done and approved, a try more that was granted, the pairings that an approval proves, and what a person had changed of a take's files;
   - each run that has no end yet, each step that a process was stopped in, and each freeing of space not yet known to be said.
   Before anything is changed, what the lines carried say of every stage is held against what the whole journal says, for whoever asks and for a reader who holds no key. Where they differ, nothing is done.
4. **What a person loses is said before.** An older take, one that no stage stands on, cannot be chosen once its lines are in the kept journal. The dry run and the answer name those takes, stage by stage, and the list of takes says how many after.
5. **Nothing is freer for the agent.** A journal with that first line is of work under way, whatever else it holds. What the agent may claim, decide, change, move or delete is answered as before, by the same rules.
6. **What is older is read where it is.** A unit's history names the journals kept and, asked with `aside`, pages one of them by the same reader. Nothing is put back from there. Files and cuts are put back by their own kept versions, as before, which need no line.
   A page of a film's, a series' or a channel's history names the kept journals of its units and has none of their lines. A file in the folder that no first line names, or one that is named and gone or of another length, is said to be, and what is named by nobody is not read as the unit's.
7. **Who was reading goes on.** The event stream says what was added to the old one and not yet said, then the first line of the new one and what comes after the lines it began with: each once. A reader by an offset finds another file, and begins again. A place in a page named before is refused, with where the older lines are.
8. **A request sent again starts nothing.** With its key it is given its answer, or, where that was never written, told that what became of it is not known: the new journal is not taken as proof that the work never began.
9. **Two journals merged are told as that.** Where the lines of an old journal are beside those of one that took its place, the unit is `blocked` with `JOURNAL_MERGED` and a sentence that names the kept file, and no work goes on until a person mends it. What was spent is read from all the lines, and never as less.
10. **A status says that a journal is near its end**, from three quarters of its room, and then that it is full: the unit's own, and in a film that of the level it pays from.

## When it is refused

With nothing changed, and with what a person does next: while the agent is at work on the unit, or in a film on a level above or below it; for a journal with room; for one over 1 GiB; for a link or no file in the journal's place; for a line that is no event, which is named; for two journals merged; and
when more than 32 MiB is still in force. A run or a step under way does not stop it: its lines go along and it ends in the new journal.

## A series' episode

Its journal is its own, and is set aside as a shot's is. What is said of a stage, a take, a review, what is spent and what the agent may do is tested for an episode and for a shot alike. Its series' and its channel's own journals are not units', and are left out (below).

## Costs, and limits

- **Money has an end.** What was spent is always carried whole, so a ledger with more than 32 MiB of it, some 40,000 paid steps, cannot be set aside, and the refusal says so.
- **A channel's and a series' own journals, and the library's own ledger, are not set aside yet.** When a channel's or a series' own is full, its files still change and no line says so; when the library's ledger is, nothing more is put aside on it.
- **A channel shared by git.** Another copy that goes on with the old journal and is then merged leaves one that waits for a person. The dry run and the answer say when the unit is in a folder of git: take in what the others did before, and send the change at once after. There is no tool yet that mends a merged journal; [running](../running.md#a-journal-that-is-full) says how it is done by hand.
- The files of takes left behind stay under `attempts/`, and freeing space keeps their earlier copies while the kept journal names them. Nothing deletes a kept journal by itself. A person may, and what it alone said is then lost.
- Lines signed with an operator key that was replaced since are signed again in the journal in use, and not in those kept.
- The generations a unit lists, and the steps that can be undone, are those of the journal in use.
- Setting aside took 0.2 to 0.5 s on journals of 31, 45 and 60 MiB of ordinary lines, and some 4 s with 30 MiB of money, holding 50 MiB or less. With tens of thousands of attempts at eight stages it took 3, 6 and 10 s and up to 130 MiB, nearly all in the replay that a status does too. Other writers of that unit's journal wait meanwhile, or are told to ask again.
- A status costs a look at the length of each journal it concerns: 0.1 ms a shot, measured on a film of a thousand.
- Tried on Linux. On Windows and macOS, putting the new journal in the place of one that another process has open was not.
