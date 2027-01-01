# ADR-0139: A file of a level is read by one careful reader, and a journal's place is the engine's

## Status

Proposed; accepted when the change that implements it is merged. The two decisions are the library's owner's. Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) (the files only the engine writes),
[ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md) (what cannot be read stops what is paid),
[ADR-0118](0118-a-series-and-a-channel-have-a-history-of-their-own-files.md) (a channel's and a series' own journal) and
[ADR-0135](0135-what-an-earlier-review-holds-where-nobody-is-asked-now.md) (what says who decides, read whole or not at all).

## Context

The engine reads many files that the levels of a library hold: journals, manifests, pipelines, records, looks. Anybody may put another
thing by the name of one, and a library can come from others. Each module opened them in its own way. Some looked at the name first and then opened
it, which judges what was there and not what was opened; some did not look; few said how long a file may be. And some took a file
that could not be read for one that was not there: a unit whose `pipeline.yaml` could not be read ran the default pipeline, and said so
as if nothing else had been declared.

A journal is a record of the engine's, and its name was held only while it was the last of a path. Nothing said whose the place is while there is
no journal yet.

## Decision

1. **One reader** (`studio/contracts/src/regular-file.mjs`), in three shapes: at once, waited for, and held open. Each opens without waiting,
   and looks at what it opened and never at the name. A regular file is read, by its name or through a link; anything else is refused, and so is a file longer
   than its kind may be, unread. Each reads what the file held as it was looked at, and no more. Where one line
   of a journal answers, it is read a piece at a time, and no further than that line.
2. **One list** (`held-files.mjs`) of the kinds of file a level holds that the engine reads: what each is, where it is kept and how long it may be. A
   number is changed there and nowhere else.

   | Kind | The most it is read for | Measured, or why |
   | --- | --- | --- |
   | settings | 1 MiB | as it was |
   | a pipeline | 1 MiB | the engine's longest is 6 KB; one number for the loader, and for what says who decides |
   | a level's manifest, a look and its brief | 4 MiB | some hundreds of times what the engine writes |
   | a character, a cast, a place | 256 KiB | as it was |
   | a small record: a reference, a source, a review, a pin, a title, a report, a pointer; an episode's spec | 8 MiB | as the engine's own steps have |
   | a series' template, its texts and its code | 16 MiB | |
   | the assets with their attempts; a cut, its history, a timeline | 64 MiB | as the older spend and the cut of an episode had |
   | a journal | 64 MiB | its lines weigh 330 to 480 bytes: a film of a thousand shots with twenty paid steps in each has some 18 MiB in the journal it pays from |
   | a picture, a sound, a film, a model | none | only a regular file |

3. **What cannot be read is said, and is never taken for none.** Nothing stops and nobody waits for it. What the engine reads by itself goes past that unit and reads the rest.
4. **Where something is judged by the file, the strict reading holds.** An episode whose `pipeline.yaml`, `artifacts/qa-report.json` or `output/current.json` is there and
   cannot be read is `blocked`, and its detail says by what; so is a film's unit by its `pipeline.yaml`, and each unit under a level whose file it is. No route shows, claims,
   runs, accepts or refuses a stage of a unit whose pipeline cannot be told, whoever asks. A person mends the file or takes it away, and a review that waited is then decided.
   A `pipeline.yaml` that is read and does not parse is as it was: the default's, with every review held (ADR-0135).
5. **A manifest in a `pipelines/` folder that cannot be opened may be of any id.** One longer than a pipeline may be, a folder or a link by a manifest's name, or a folder of manifests
   that cannot be listed: a unit whose pipeline, or one it extends, is found no nearer than that is blocked as in 4, and the engine's own of the same name is not run in
   its place. One that is read and does not hold to the schema leaves every review on record held (ADR-0135). What runs a pipeline and what judges a change of it take its length from one place, and **nobody, a person
   included, puts where it is read one that is longer**.
6. **A journal's place is the engine's**, whether or not a journal is there: no route of files writes, makes, uploads, moves or puts back anything at `journal/events.jsonl` or below it, for anybody. To the
   agent's credential the whole `journal/` of a level is closed so, and no move of the agent's makes a level of a folder that holds something in its `journal/`; a person keeps the other files they have in it, and may move or delete it while it is empty.
   What stands at a journal's name and is no regular file is a person's to move aside, or to delete; a link to something that is no file, or to nothing, is one. A link to a file is the journal.
7. **A journal is read up to 64 MiB, and the engine does not write it past that.** A reason, an error or a note that is sent for a line is taken up to 8 KiB, and refused by its field's name when it is longer; any other text of a line is cut at 16 KiB;
   a line is no longer than 1 MiB. The last 4 MiB are kept for the lines that settle or release what was put aside: with less than that left nothing is claimed or reserved, and the refusal says so. What closes a reservation always fits: what it says beside the money goes first.
8. **A person sets a journal aside** that takes no more lines, or is longer than is read, by moving it to another name. The unit begins a new one at once, with one line of all that the old one says was spent (`spend-carried`, ADR-0115) and the line of
   each reservation still open, which can then be settled. A line of money that does not parse counts as a cost that is not known. The agent does not set one aside, and nobody deletes one.
9. **A test holds the modules to the reader** (`level-files-readers.test.mjs`), by their source: each call that opens a file to read it, in every workspace whose code the gateway runs, goes
   through it or is in a list with its reason.

## A series' episode

Its files, its series' and its channel's are read as a shot's, its scene's and its film's. What is journalled of a channel or of a series is in a journal of its own, whose place is held the same.

## Costs, and limits

- A journal that takes no more lines is that of some three times the longest film foreseen. Its unit says so when something is claimed or reserved, and not before. A file changed while it is full is changed, and no line says it. In the one that begins
  after it, what was done, decided and proven before is not: its stages are to be done or accepted again, and its rented machines are not listed. The old one is kept under the name it was given. One over 1 GiB is set aside on the disk, outside the application, and its money is then not carried.
- A listing still names the default pipeline beside a unit that is blocked for its `pipeline.yaml`: the field must name one. `null` there is left to a later step, as it is a change for clients.
- A list does not yet say what it could not read: a review, a title or a `.uiignore` that cannot be read is passed over.
- What holds here is of the gateway's own modules, and of the packages it is built on. A tool that a person runs from the application runs in the gateway's process (ADR-0085), and still reads some of a unit's files as it did: the test names the modules.
- A module that waits for the disk takes the reader in a later step, and so does what adds a line to a journal: those that do not yet are named in the test, and none of the first reads at once.
- What an agent with a shell does to the files it may write is not held by this (ADR-0073).
- On macOS and Windows a copy is made of the file at the name, looked at just before; on Linux, of the file that was opened.
- The reader costs a look at each file it opened, and a unit's pipeline is looked at once more to say what it cannot read: some hundredths of a millisecond for
  each unit. Measured on a film of a thousand shots, listing a scene of fifty takes 9 ms where it took 6, and the film's tree some three to seven hundredths more; what the
  gateway reads by itself as it starts, and a write that is judged, take what they took.
- Somebody whose agent kept notes of its own in a level's `journal/` finds them closed to it. A person moves them.
