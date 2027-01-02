# ADR-0139: A file of a level is read by one careful reader, and a journal's place is the engine's

## Status

Proposed; accepted when the change that implements it is merged. The two decisions are the library's owner's. Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) (the files only the engine writes),
[ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md) (what cannot be read stops what is paid),
[ADR-0118](0118-a-series-and-a-channel-have-a-history-of-their-own-files.md) (a channel's and a series' own journal) and
[ADR-0135](0135-what-an-earlier-review-holds-where-nobody-is-asked-now.md) (what says who decides, read whole or not at all). Amended by
[ADR-0142](0142-a-units-full-journal-is-set-aside-by-a-person.md): a person sets a unit's full journal aside.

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
   | what a listing leaves out (`.uiignore`) | 32 KiB | each file listed is held against each line, so a line is no longer than 1 KiB, and those of the folders above count together up to 64 KiB and 32 files. One listing holds names against lines for 400 million steps at the most, a letter against a sign being one |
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
   included, puts where it is read one that is longer**. So it is of a `settings.yaml`, which says who reviews a layout sheet (ADR-0140).
6. **A journal's place is the engine's**, whether or not a journal is there: no route of files writes, makes, uploads, moves or puts back anything at `journal/events.jsonl` or below it, for anybody. To the
   agent's credential the whole `journal/` of a level is closed so, and no move of the agent's makes a level of a folder that holds something in its `journal/`; a person keeps the other files they have in it, and may move or delete it while it is empty.
   What stands at a journal's name and is no regular file is a person's to move aside, or to delete; a link to something that is no file, or to nothing, is one. A link to a file is the journal: one that can be read as a journal is moved, deleted or written over by nobody, however long it is.
7. **A journal is read up to 64 MiB, and the engine does not write it past that.** A reason, an error or a note that is sent for a line is taken up to 8 KiB, and refused by its field's name when it is longer; any other text of a line is cut at 16 KiB;
   a line is no longer than 1 MiB. The last 4 MiB are kept for the lines that settle or release what was put aside, and for a person's decisions. Past that point no new work is recorded: nothing is claimed, done, asked for
   or reserved, and the refusal says so; a person's signed yes or no is. **What was put aside can always be closed**: at every moment there is room left for 32 KiB for each reservation still open, which no line takes but the one that closes one, and that line is no longer: what it says beside the money goes first.
   At most 960 are open in a journal at a time. A decision said again as it stands adds no line.
   **The look and the line are one step.** Every line is added by one module, `journal-put.mjs`: the journal is opened, its length is taken from what was opened, and the line is one call of the system, with nothing waited for between.
   From some 30 MiB on, where what is open begins to matter, each line is added while the unit's ledger is held, as money is, so what was counted is still so when the line is written, whichever process writes it.
   Before that a short line, up to 4 KiB, takes no lock; a longer one does wherever it is, for about half a millisecond, so that no two long lines are written together, whatever the system does with two at once. The last 128 KiB are kept from every count, for a short line of each of 32 processes that the system stopped between the look and the line for as long as the others took to fill the rest.
   Two lines are added without the ledger: what a unit spent before it had one, once for a unit, by code that cannot wait; and those of a channel's or a series' own journal, which has neither money nor a decision in it.
   A line that the disk takes only a part of is taken away again and said not to be recorded; where it cannot be taken away, the next begins on a line of its own. So among many processes an empty line is left now and then: every reader of a journal passes over one.
   A line that waits for the ledger in vain is not recorded, and a claim, a completion or a decision says so: `blocked`, `stage-held`. A claim stays open, and the same request can be sent again. On Linux one call was tried whole at 1 MiB, by eight processes at once, under Node and under Bun. macOS and Windows were not tried: there, that a short line of one process does not fall inside a line of another rests on the system's own adding at the end.
   What adds to the same file by other means than the engine is held to none of this.
8. **A test holds the modules to the reader** (`level-files-readers.test.mjs`), by their source: each call that opens a file to read it, in every workspace whose code the gateway runs, goes
   through it or is in a list with its reason.
9. **The agent's tools read by it too**, in whatever process they run: a person runs them in the gateway's own (ADR-0085). A file that is there and cannot be read stops the tool, which names it, says why, and says what a person does;
   it is not taken for one that is not there, and nothing is written over it. So is one whose folder is a file, or whose path goes through one. What only lists goes past it, and says so where it lists. A path that a call names is held to its unit first, as before. A hash of a long file is made a piece at a time, and waited for, where the tool can wait.

## A series' episode

Its files, its series' and its channel's are read as a shot's, its scene's and its film's. What is journalled of a channel or of a series is in a journal of its own, whose place is held the same.

## Costs, and limits

- **A full journal must not be moved by hand.** A person sets a unit's aside (ADR-0142). What is left at its end is for the money first: a person's decision may be refused there too, when it would take what is counted for that. It is that of some three times the longest film foreseen, and its unit says so when something is claimed or reserved, not before. A file changed while it is full is changed, and no line says it.
- A listing still names the default pipeline beside a unit that is blocked for its `pipeline.yaml`: the field must name one. `null` there is left to a later step, as it is a change for clients.
- A list does not yet say what it could not read: a review, a title or a `.uiignore` that cannot be read is passed over.
- What a tool hands to another program, FFmpeg or Blender, is opened by that program, and is not held by this. A tool that needs a file's bytes at once, to send them or to put them in what it makes, still reads it whole.
- A module that waits for the disk takes the reader in a later step, and so does what adds a line to a journal: those that do not yet are named in the test, and none of the first reads at once.
- What an agent with a shell does to the files it may write is not held by this (ADR-0073).
- On macOS and Windows a copy is made of the file at the name, looked at just before; on Linux, of the file that was opened.
- The reader costs a look at each file it opened, and a unit's pipeline is looked at once more to say what it cannot read: some hundredths of a millisecond for
  each unit. Measured on a film of a thousand shots, listing a scene of fifty takes 9 ms where it took 6, and the film's tree some three to seven hundredths more; what the
  gateway reads by itself as it starts, and a write that is judged, take what they took.
- Somebody whose agent kept notes of its own in a level's `journal/` finds them closed to it. A person moves them.
