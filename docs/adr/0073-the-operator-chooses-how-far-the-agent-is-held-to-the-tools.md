# ADR-0073: The operator chooses how far the studio holds the agent to its tools

## Status

Proposed; accepted when the change that implements it (#169) is merged. Decides no
more than what the code now does: `agent.mode` in `settings.yaml`
(`studio/contracts/src/agent-mode.mjs`), a film cut's record
(`studio/film/src/cut-record.ts`) and the render's check of archive media
(`studio/episode/src/render-provenance.ts`).

## Context

Sergio is a set of tools given to an agent the operator already runs: Claude Code, Codex
or Pi, with a shell, an editor and skills of its own
([ADR-0048](0048-tools-written-once-served-to-any-harness.md),
[ADR-0058](0058-sergio-works-in-a-studio-folder.md)). The studio's guarantees were
written as if the tools were the only way in. They are not:

- a person's lock on a clip was held by the edit operations alone, and `cut.json` is a
  file an agent can write without an operation;
- archive media carry a record of their licence, and a file could be swapped under its
  record without the render noticing.

Two operators want opposite things from this. One wants the studio to hold: nothing a
person decided is undone without a person. The other wants the studio's tools as one
more capability of an agent that is otherwise free, and finds a refusal in the way.
Neither is wrong, and guessing one for everybody is.

There is also a limit to say plainly. The agent runs as the operator's user. Anything
the studio writes to disk to check on the agent, the agent can write too. Only what is
signed with the operator key, which the agent's process does not hold, is beyond it:
approvals and the operator's take ([the operator key](../running.md#the-operator-key)).

## Decision

**The operator chooses a mode, per channel, series or film, in `settings.yaml`.**

```yaml
agent:
  mode: free        # guarded (the default) | free
```

- **guarded**: work done outside the tools is noticed, and where it goes against
  something a person decided the studio stops and says so, until a person answers.
- **free**: the agent uses the studio's tools together with its own, and may write the
  studio's files directly. Work done outside the tools is noticed and recorded, never
  refused.

What the mode governs today:

| | guarded | free |
|---|---|---|
| A film's cut changed outside the tools, touching nothing locked | recorded, accepted | recorded, accepted |
| The same, against a lock (a locked clip or track changed, moved, removed, unlocked; a lock set) | the cut is held: no agent edit, no assembly, no render, until a person keeps it or it is put back | recorded with what it touched, accepted |
| An episode's archive media no longer match their records | the render is refused | the render goes ahead; the problems are in its warnings and report |

What the mode does not change:

- **The tools themselves.** `pva_edit_cut` refuses an operation on a locked clip in
  either mode. The mode is about work the studio did not do.
- **The runtime.** Gates, approvals, leases, the operator's take, staleness, the
  budget, and what a stage must deliver to complete are the same in both. They are the
  journal's honesty, not a restriction on the agent.

Rules that follow:

- The mode is read from the series' `settings.yaml` and then the channel's, or from the
  film's. Never from an episode's, a scene's or a shot's own settings, which the agent
  writes as part of its work.
- Only an absent declaration inherits. Settings that cannot be read or parsed, or a mode
  that is neither word, are guarded: a setting that cannot be read never loosens
  anything.
- A new guarantee that depends on the agent going through a tool says, in its own
  record, what each mode does about work done outside it. "Refuse in guarded, record in
  free" is the default answer.
- Noticing needs something to compare with. A film cut's is `artifacts/cut-record.json`,
  written by every write through the store: the cut as stored and the hash of its bytes.
- Through the studio's routes the credential is known, so the record and the mode are a
  person's: the gateway refuses the agent's credential a write, a move, a delete or a
  restore of a cut's record, and of a `settings.yaml` that would change `agent.mode`
  (403 `operator`), as it refuses it keeping a held cut. A shell is still not held.
  *Amended by [ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md):*
  a `budget`, at any level, and the prices in the library's `.render` are a person's too, and
  what is kept there of rented machines is the engine's.
  *Amended, 24 December 2026:* a change is judged by the real places it touches, never by
  how they are spelled. A person may keep one of these files, its folder or its unit
  elsewhere, through links, one after another; so may be kept the records only the engine
  writes, which the same rule holds for every credential.
  - The library is looked at for the names that these files are read by, and for where each
    leads (`guardedNames`, `studio/contracts/src/guarded-names.mjs`). A **write**, or a
    folder made, is refused where one of them leads, or would be made, by whatever name it
    is asked.
  - A **move** or a **delete** is judged by the library as it would be after it. Refused is
    one by which such a name would be read from another file, from none, or from one where
    there was none: whether it takes the file, a folder that holds it or a link on the way
    to it, or puts something in the place of one. A link that none of these names goes
    through is anyone's to move or to take away, also when it leads to such a file.
  - **A level that holds one of these files moves only to a place of the same kind**: a shot
    to where a shot is read, a scene to where a scene is. This is for a cut's record, held
    from the agent, and for whatever is kept through a link. What makes it a level does
    not leave from over it: its film's `film.yaml`, the folder its kind is in. A record of
    the engine's that is in its unit is known wherever the unit is. A level deleted whole
    is gone; the link of a unit kept elsewhere is a person's to take away.
  - **For the agent, a level that travels whole to a place of its kind is all that brings one
    of these files to where it is read.** A folder that would become a level with one
    already in it is refused, whoever put it there: a person brings back a unit that was
    set aside. A project that is there is made a film, or a film no more, by no agent:
    `film.yaml` is what tells it, as a file or a folder. An episode, a series, a scene or a
    shot is one by its folder's place.
  - A write replaces no folder and brings no link, so it is judged by the look alone: by the
    names there are; by what a file so placed would be, in a folder kept through a link,
    whether or not it is there (a template's signed reference, a render one names, a file of
    a level not made yet); by whether it makes a film of a channel; and by the links that
    lead to nothing yet. A test holds this against the library as each write leaves it
    (`studio/contracts/test/made-things.test.mjs`), one write at a time.
  - **The place that is judged is the place that is written.** A path is followed once, and
    judged under its lock, by its names and by the look; just before the change is made it
    is asked whether the path leads there still. The gateway makes a move or a delete with
    nothing beside it (`studio/contracts/src/one-at-a-time.mjs`): so two requests at once are
    answered as if one came after the other. **Nothing is judged in that turn**: it is only
    told, from memory, whether anything a change was judged by is not so any more: something
    moved, settings written, or a file written that would be a guarded one before the change or after
    it. Then the turn is left and the change is judged again. It is judged three times at most,
    and is then refused as busy, a person's as the agent's: the library was changed by others each
    time, and it can be asked again (`409 FILE_BUSY`).
  - **What writes a level's files beside the history asks the same doors**, by one helper
    (`studio/contracts/src/guarded-write.mjs`): the styles, a film's documents and
    footage, an episode's record and spec, its pins and takes, reviews, assets, a channel's
    source, and the agent's making of a unit; so does what a tool puts in a unit through the
    history. A folder it moves is asked for by all it holds. Who asks, and the look, are
    carried by the context of the request or of the tool's call (`doors.mjs`); a write for
    the agent that finds no look is refused.
  - **Every writer of a level's files goes that way** (25 December 2026): the making of a
    channel, a series and an episode, and its undoing; what the episode package, the
    adapters, the cast and the film package write; and what the agent's tools write beside
    the history: a release, a job's results, the note of a paid job. What is made in a
    folder of its own, hidden until it is whole, is asked for with all it holds as it is
    given its name. A record of the engine's is written by the writer that keeps it, at that
    record's own name, and by no other. The work is done in one go (`inOneGo`): each place is
    asked for and written with nothing awaited between; of several files, all are asked for
    before the first is written, the work makes nothing before that, a folder neither, so that
    a thing refused holds no name; and what follows the first goes by the same look; no writer took a lock for it that it did not take before, so of two
    processes that write one file the last wins, as before.
  - What works for a while before it writes, a fetch, a comparison, an alignment, a job,
    looks again just before it does (`folderNow`). What was moved elsewhere meanwhile stops
    nothing; and while something is moved during that very look, by any process, the library is
    looked at again, twenty times at most, until nothing was. A folder that was moved
    itself is not made again where it was, and whoever asked is told to try again.
  - What says nothing is a settings file by its own name, of blank lines and comments only. A README
    or a visual bible that is only a heading is a text, also where a link has it read as settings.
  - **A cut and its record stand or fall together**, by every route that puts a cut in its file (a
    text written, made, uploaded, moved in or restored, a result chosen, a step undone or
    finished) and by the cut's own. The record is asked for before the cut is written: refused, or
    with the library not to be looked at, nothing is written (`403`, `409 FILE_BUSY`). Both are
    then made at once, under the cut's lock: whoever edits the cut comes before both or after
    both. Where the record cannot be written, what was there is back, and the answer is a `500`
    that says so, or, where it could not be put back either, that the cut is written and its
    record is not. The record says the bytes that were written, and only those are accepted as
    whose write it was. The history asks it of whoever calls it (`recordOf`,
    file-history.mjs). A series' episode has no cut the engine keeps a record of.
  - Something that would be written in a library that was there as it was looked at, and is not there
    now, or is another folder, is refused, `409 FILE_BUSY`, for whoever asks. That is asked just before
    each write, and no further: a library taken away between that asking and the end of the change can
    still be made again where it was, with what was being written, or its line of the journal, in it.
    One that was not there yet is made by the first thing made in it.
  - A folder that stands in the library is a channel, empty or not: a film asked for by its name is
    refused, `name-taken`, for whoever asks. What is being written in it was judged as a channel's.
  - A unit made is no reason to judge a move again: whoever writes says where (guarded-write.mjs), and
    a move is judged again only where that counts for it: settings that say something, a cut's
    record, a place a link leads to, a film made of a channel, or a thing moved, replaced or
    linked. So a person's move is made though the agent makes one unit after another.
  - A unit that is there whole is never answered as refused. A film, a channel or a series made
    while its style could not be applied, and a scene, a shot or an episode whose pin could not
    be written, is `201` with `styleNotApplied`, which says why and what to do; the agent's tools
    say it in a line. A channel, a series or an episode is taken back only for a style that does not
    hold, or a file of it that is not the asker's to write.
  - A channel, a series or an episode that someone else made while the agent's tool was making it is
    theirs: the tool puts nothing in it, and says that it was late (`made-meanwhile`). `operator` is
    answered where a person's file is the reason, and nowhere else.
  - What was made is not lost by it. Where its note goes is asked for before a paid job is sent:
    refused there, nothing is spent. A job a provider took is waited for by the call that sent it,
    though its note could not be written, and that is said. One exception is left to a step of its own,
    on the notes of paid jobs: when a location's set is posed, and its record cannot be written once
    the provider has the job, the call ends there with no note, and asking again does not collect
    what was made. A job's result that may not have its place is kept in the run's folder;
    an alignment, a hearing, a fetch, a comparison and a medium made here, as ADR-0088 keeps what has
    no place. The answer says where, and so does the status of a run whose work was done and whose
    results, or last step, had no place. The record of a run is the engine's own, in the library's
    `.render`, and is written without a look: a run that ended is not left as one that runs.
  - A test lists what writes files in `studio/` and `integrations/`
    (`studio/gateway/test/library-writers.test.ts`): each that does so by its own call is
    there with its reason and its count, and it fails on one that is not. The libraries under
    `packages/` write where they are told; a job's results are given their names by who
    runs it. What a program that is run writes under other names than the ones it was given
    is not asked for, nor is a module of the file system handed on as a value followed, nor
    a folder made counted.
  - **A change of the agent's is judged again when anything of the library was moved since it
    was looked at, by any process of the engine.** The gateway, a tool's own process and the
    command line count each move, each removal and each link they make in a file of the library's
    `.locks` (`studio/contracts/src/library-moves.mjs`), before it and after it. Whoever makes one says
    which library it is in: it is not worked out from the path, and with none said nothing is moved. The count is
    read before a look and again as the change is made, and is one of the engine's records:
    refused to everybody, by any name (`ENGINE_RECORD`; through a link of a level, the file routes
    refuse it as what leads out of the level). It is compared by which file it is, its size and when
    it was last changed, so one that is gone, shorter or another is not the one that was
    read. The history function then looks again by itself, and so does what is done in one
    go; what is left answers `409 FILE_BUSY`, to be asked again. A person is not stopped by the count.
    Where what has its name is no file the engine can write, a folder, a link, a pipe, or
    a library whose `.locks` cannot be written, what was moved cannot be told: the agent
    changes nothing, and the answer names the file and says that a person is to look at it.
  - A move is told of twice. The first time is enough for a look begun before it, also when
    the process ends before it tells again. The second is for a look begun between the
    first and the move. A process that ends in that instant, with such a look under way,
    is not heard of.
  - Beside moves made one after the other without a pause by another process, nothing done in
    one go was refused, in 7,334 writes of a library of 50 episodes and 638 of one of 2,000.
  - Not in this change: a program or a hand that moves things without the engine is not
    heard of, but seen by the next look.
  - Names are compared as the widest of the disks that do not tell names apart may take
    them (`guardedName`): the case of every letter, one that folds to another's or to two, a
    mark in one character or two, a character that shows nothing, a space before the name, a
    dot or a space after it, what follows a colon. A disk cannot be asked what it would do
    with the name of a file that is not there without making it, so the agent is refused a
    spelling too many. The engine's records are compared so only on a disk that says it
    folds case; a folder only the engine reads, on any. How macOS and Windows take names
    was read, not run: no such disk was tried, and a short name Windows makes (`SETTIN~1`)
    is not among them.
  - A hard link is no name of the file: the file routes, and the writers above, put a new
    file in its place, and the other name keeps what it had.
  - A request takes one look for a write and two for a move or a delete, a person's as the
    agent's. A look has the disk asked again for all that the one before it read, whoever may
    have changed it: a folder by its times, and by its list unless that was read after its
    time was older than the coarsest tick of a disk's clock; a link, an entry and a
    reference by what is there now. Nothing is taken for as it was because it was so
    lately. On Windows, where a folder's times were not tried, each look reads all.
  - **A disk that is slow, or does not answer, stops nobody who changes nothing there.** A look is
    taken in parts, a project each, by threads of its own (`look-thread.mjs`,
    `look-threads.mjs`). A **person's** change waits for the projects it is of. For another it
    waits half a second at most, and not at all for one whose last look took longer; then what was
    last seen of that project stands in, while the look of it goes on and serves the next. The
    **agent's** waits for the whole library.
  - When one call is not answered in 3 seconds, its project is **unknown**: it is not asked
    again until that call returns or its link leads elsewhere. The agent's change is then
    refused, in the whole library, naming the project and what to do (`409 FILE_BUSY`): what it
    keeps elsewhere, and where, is not known. When it answers, the next look is whole.
  - What was last seen holds if it was seen: of a project whose disk has been silent, or slow,
    since the process began, a person's change is judged by the names of its own path alone. The
    gateway looks at the library as it begins. And it holds as it was seen: a link made by
    hand there may go unseen by a person's next changes until the look under way ends. The agent's
    never go by it.
  - Such a disk was tried on Linux, as a FUSE mount that stops answering; no real network share,
    macOS or Windows was. A process, the gateway or a tool's, does not end while a thread of its
    waits for a disk that does not answer: Node waits for its threads.
  - A turn in the library is waited for 10 seconds at most, and holds only the name given to
    what was made ready before it: a long copy holds nobody. One that never ends, on such a
    disk, has what comes after it told to ask again.
  - In a library of 2,000 units a write is answered in some 50 ms where it was 22, and a move
    in 100 where it was 28; the first write of a process in some 350. A look holds the process
    for no more than some 11 ms at once. With four writers at once and a mover beside them, all
    without pause, the median write was 143 to 165 ms measured in process, and through the
    gateway on another machine of four cores 295, and the move 328; at an ordinary pace there, 65 and 106, and
    none was refused.
  - What the asking costs, in ms, the medians of two runs through the gateway, before every
    writer asked and since, for the agent and for a person:

    | | 50 episodes, agent | a person | 2,000 episodes, agent | a person |
    | --- | --- | --- | --- | --- |
    | an episode made | 8, 10 → 9, 10 | 9, 12 → 9, 10 | 37, 42 → 39, 43 | 39, 45 → 42, 41 |
    | a channel made | 6, 7 → 6, 7 | 7, 9 → 6, 6 | 37, 36 → 31, 34 | 37, 39 → 35, 33 |
    | a file written | 9, 10 → 10, 12 | 11, 13 → 11, 11 | 42, 49 → 48, 49 | 46, 48 → 46, 47 |
    | a file moved | 14, 15 → 15, 18 | 16, 18 → 18, 19 | 75, 86 → 91, 86 | 90, 93 → 84, 90 |
    | an episode renamed | 13, 16 → 15, 16 | 15, 17 → 15, 16 | 69, 85 → 81, 87 | 78, 80 → 74, 79 |

    An episode is asked for by each of its files, some 2 ms in all, where the names of the
    library's channels are folded once for the look. The agent and a person are asked the same,
    but for what only the agent is refused. What takes a look of its own before it writes, as a stage's
    report does, takes that much longer: some 25 ms in 2,000 episodes, 2 in 50.
  - Every writer of a level's files looks, whoever asks: a fetch into a unit does so too, where it took
    no look before. A look asks about every project of the library, three or four calls on the disk each,
    since any of them may keep a file through a link: some 2 ms beside 10 projects, 26 beside
    1,000, 121 beside 5,000 and 533 beside 20,000 (62, 257 and 1,191 while each was asked of in a message of
    its own), the first four to six times that. Beside 20,000 the process itself is held about 310 ms at a
    time. The projects that are
    no links are asked of the look's thread many in one message; which of them is slow, or on a disk that
    does not answer, is known all the same, and the others are asked of another thread. What lies beside
    the library's root is asked nothing. A folder a channel is in is its library, whatever else it holds;
    no command of the engine writes for a unit whose library was not named. A library of thousands of
    channels is not one the engine is made for. A tool that makes a unit, or applies a style, takes its
    look as it writes, and none as it is called: an episode is made in some 15 ms beside 10 projects, 45
    beside 1,000, 0.2 s beside 5,000 and 0.65 beside 20,000.
  - One judgement of the agent's waits for two looks at most of a slow project: the one under
    way, and its own. So a change of its is answered within six, whatever others do meanwhile.
    A person's change elsewhere costs what it did. Measured with a project of 100 episodes on
    such a disk, a person writing in another channel, in seconds:

    | The agent's move / delete / write | 1 ms a call | 5 ms a call |
    |---|---|---|
    | Through a FUSE mount, alone | 2.0 / 1.9 / 1.9 | 7.4 / 7.4 / 7.3 |
    | with a write every 0.2 s | 3.8 / 3.7 / 3.9 | 14.7 / 14.5 / 14.6 |
    | with writes without pause | 2.4 / 3.8 / 3.7 | 27.3 / 28.6 / 14.2 |
    | In process, each call delayed, alone | 1.1 / – / 1.05 | 4.8 / – / 4.8 |
    | with a write every 0.2 s | 1.6 to 1.9 / 1.6 / – | 9.1 to 9.4 / 9.0 to 9.1 / – |

    All were made. A look there is about 2 and 7 seconds through the mount, which has a cost
    of its own, and 1 and 5 in process. The person's longest write beside them took 49 to 179 ms
    through the mount, and 18 in process; none was refused.
  - **Judging no more than three times has a cost.** Beside a slow project, while a person moves
    things without pause (one every 0.4 s), the agent's move and its write are refused, after
    some 16 seconds at 1 ms a call; the person's moves are all made. In a healthy library, three
    movers without pause and two writers had 6 of 60 moves refused, three of them a person's, and 5 of 66
    writes, each to be asked again, where such a change would else wait in its turn; two movers never brought it about.

## Consequences

- An operator who changes nothing gets guarded. A cut with locks that is edited by hand
  now waits for a person once: **Keep it as it is** in the editor, any save there, or
  `POST …/cut/accept`. From the file nobody can tell a person's edit from an agent's, so
  the rule is about what changed and not about who.
- A cut written before the record existed is not held: it gets its first record the next
  time it is written or rendered.
- This is not a sandbox. In guarded mode an agent that rewrites both a cut and its
  record, or the settings file, leaves nothing to compare. Guarded mode makes outside
  work visible and stops the studio from building on it; containing an agent is the
  harness's job (permissions, a container). What must hold against the agent is signed
  with the operator key, and the list of what is signed is short on purpose.
- The table above grows. The measures of a take against its references, and hand edits
  to a compiled timeline, are the next rows; each arrives with its own record.
- A film's archive media are not checked at render yet: `@studio/film` does not depend
  on `@studio/episode`, where the check lives. `pva_check_provenance` covers a film's
  units as before.
