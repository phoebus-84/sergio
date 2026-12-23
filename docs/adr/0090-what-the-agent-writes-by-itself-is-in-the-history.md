# ADR-0090: What the agent writes by itself in a turn is in the history, found when the turn ends

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (the history function,
its vocabulary and its locks),
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (what a tool makes is
placed through it) and
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (the `file-changed`
line) to files changed by nobody that calls them.

## Context

The agent writes scripts, bibles, prompts and notes with its harness's own tools: an edit,
a patch, a shell command. None calls the engine. What such a write replaced was gone, a file
deleted left no line, and a person could not undo an agent's rewrite of a script.

The harnesses differ. Pi's extension sees `edit` and `write` calls, Claude Code's plugin has
no tool hook, Codex reports a change without its paths; and a shell command escapes all
three. A mechanism that asks a harness what was written would be three, with one hole.

## Decision

**When an agent's turn on a unit ends, every file of the unit that is not as it was has one
`file-changed` line, and what it held is kept. The gateway finds this by looking at the
files, and asks nothing of the harness. What it cannot record, it says that it could not.**

- **A baseline when the turn starts.** Before the agent has its words, the gateway notes
  each file of the unit: size, times, inode. It **copies** the small texts (by their
  extension, or with none; up to 8 MiB each and 256 MiB together, those changed last first).
  The copying may take 5 s, by itself: the look at the files before it does not count, and is
  not bounded. How many texts were left with no copy goes to the gateway's log once and is in
  the turn's record; a change to one of them says `notKept`. The code is `@studio/contracts/src/turn-files.mjs`, beside
  the history function that uses it.
- **A reconcile when it ends**: done, stopped, failed, or its process gone. Each file that
  differs gets its line under its lock: `created`, `written` or `deleted`, `origin` `agent`,
  and the turn's id (`turn_…`, made by the gateway) as correlation id. All the lines of a
  turn are one step, undone as ADR-0084 says.
- **Media is never read.** That a picture, a sound or a clip changed is known by its size and
  times, so that the end of a turn does not take the time to read one. Its line says
  **`revisionUnknown: true`**, and, when it replaced or deleted one, **`notKept: true`**, for
  a history to show "earlier content was not kept". Nothing undoes these. One that is the same
  file on disk, of the same size, and has only a newer time may or may not have changed: a
  turn has **one line for all of those**, `turn-unrecorded` with `scope: "touched"`, how many
  they are and the first 20 paths; the whole list is in the turn's record, which the line names. A text over a bound is treated as media is.
- **A turn is from the agent's first message to when it has nothing left to do.** Several
  messages answered in one stretch are one baseline and one step. Under Claude, whose SDK
  ends each queued message by itself, the step ends with the last of them.
- **A session ends its own turn only** (`UnitTurns`, one guard for the three managers). Once
  closed it begins and ends nothing, whatever its process still says.
- **A change made through the history function is told apart when it is made.** Under the
  file's lock, `file-history.mjs` asks whether a turn is open over the file. If so, it first
  writes the line of what the agent had done to it until then, makes its change with its own
  line, and notes the file's state after. The agent's later work is told from that state. So
  an agent's rewrite, a person's and an agent's again are three lines, in order, and each
  undo gives the right content. It holds across processes, since the baseline is on disk; and
  it costs the same whatever the unit holds, the files being listed in up to 1024 lists by a
  hash of their path. (A folder moved or deleted reads them all.)
- **Said once.** A file that the journal already says as it is, by any line since the turn
  began, gets no other, whoever wrote that line. No list of tools is kept.
- **A holder that lost its lock says nothing**, as ADR-0084 has it for a file: the lock is
  asked in the same breath as the line is appended, with nothing of the process between.
- **A person's request claims only the files its writers report.** The gateway's other routes
  write a unit's files by other means than the history function: the film package, the style's,
  the runtime, the stages' performers. Each of those writers reports a file as it writes it
  (`reportWrite`, `reportMaking`, `@studio/contracts/src/write-ledger.mjs`): what it was just
  before, and what it is just after, by its size, time and inode, and by its bytes when it is a
  small text. The **ledger** is the request's, found by its asynchronous context, so a writer is
  handed nothing and knows nothing of turns. It goes on after the answer, with a tool the request
  started. What the file was before, when the agent had changed it, is said as the
  agent's; what it is after is noted in the turn, and what the agent does to it from then on is
  told from that, with what the route wrote as the earlier content, even when it came before the
  note. **A path that was not reported is never the person's**: there is no list of paths, and
  nothing new in a folder is taken for the route's. A request refused, or that failed early,
  claims what it wrote until then, and nothing when it wrote nothing. A file being made for long
  (a proxy of a clip) is nobody's until it is made.
- **A tool, a render and a piece of music are the history's** (ADR-0088): they are made in the
  unit's `.making/`, which a turn never looks at, and placed through the history function, which
  journals each file once, with who asked and the run's id, and notes it in the turn. The turn's
  end adds nothing. So a render that fails leaves nothing to say. The few tools that bring
  material in write past it (`WRITES_UNJOURNALED`, `studio/agent/mcp/operator-tools.ts`): an
  archive's file, footage, a contact sheet. They report to the ledger like any writer. What is
  placed for a person's request by a writer that names nobody, as a stage's performers do, is the
  person's: the ledger says who asked.
  Whose a placed file is: the origin its writer names, always; else who asked for the request it is
  made in, by that request's own asynchronous context; else `agent`, never `human`: with no request
  it is the agent's own process, where that is true. Nothing on the command line performs a stage now
  (`vpr run` only claims one, `vpr rerun` has no dispatcher). If it ever does, it names the origin,
  from the credential it already resolves (`studio/runtime/src/cli.ts`), and `service.rerun` would
  need a principal.
- **A writer that cannot report claims nothing**, and what is last changed while it runs is
  said with `origin: "unknown"`: it may be the writer's or the agent's. When a file that is gone went
  is told by the folder it was in. There is one:
  `POST …/snapshot`, which is the runtime's CLI in a process of its own
  (`studio/gateway/src/runtime/client.ts`).
- **What the engine derives is no one's.** Reading an episode writes `artifacts/episode.json` when
  its scenes can be told from the rest and nothing names them (`scene-spine.ts`): that is reported
  too, whoever reads, and the agent's own work on it is told from there.
- **Every route asked to change something** is in one of four lists
  (`studio/gateway/src/journal/person-writes.ts`): its writers report, or cannot; it goes through
  the history function; or it writes nothing a turn is told from, and why. A test walks the
  gateway's own routes and fails on one in none, and asks each during a turn: by a person, by the
  agent, and, of those said to write nothing, that nothing changed. Asked with the agent's
  credential there is no ledger: its files are its work. One route has one whoever asks: a stage
  completed over a take a person chose puts that take back, which is the engine's doing. With **no
  turn open on the unit** a report costs one look at a folder.
- **Each open turn is marked** in `<library>/.locks/turns/<turn>.lock`, beside the locks of the
  library's files: outside the `.cache` a person may empty, and an engine record like them.
  The mark is a lease of the gateway that has the turn, renewed as a file's lock is, and told
  dead the same way: its time past, or not renewed for a whole lease as the one that looks has
  itself seen; never by a process's number. A gateway that starts, and one whose agent is
  about to work, end the turns the dead left, and leave a living one's. Until the lease of one
  that died has run out (30 s) it may live: a turn begun meanwhile first has what differs said
  in the older one's name, notes what could not be said, and then goes its own way. Whoever
  ends the older one says only that, or, if its gateway lived on, what it did since. The mark
  says how far its turn is: `taking` its baseline, `open`, or all `said`. Of one that died in the
  first, before the agent had its words, or in the last, there is nothing to say, and nothing is.
  The mark of a turn whose unit is gone is removed. Their folder never is, since another turn may be
  about to put its own there; and one that finds it gone makes it again.
- **A baseline that does not hold is not believed.** It is an engine record (`turns`,
  `engine-records.mjs`): the file routes and the history function refuse to write, move or
  delete anything in a unit's `.cache/turns/`, or the `.cache` that holds it, with any
  credential. No listing shows it and the watcher does not say it. The agent's shell can reach
  it all the same, so each list is held to its hash, and each copy to its own, which the list
  says. A copy that does not hold is not kept: the line says `notKept`.
- **A turn is never closed in silence.** Each change is said in its line, or a line of the
  unit's journal says that it is not: `turn-unrecorded`, with the turn's id, whether it is the
  whole `turn` or a `part`, why in sentences, how many files and the first 20 paths. So it is
  when the baseline could not be taken, is gone (its mark is there still) or was changed; when
  files could not be recorded by the time the next message had to go; and when a file changed
  whose name is not UTF-8, which a journal cannot name. The baseline and its copies are
  removed after that, and when the line itself cannot be written they stay, for the next turn
  or the next start. Whatever became of one turn, the next has a fresh baseline. A person's
  change in such a turn is made, kept and said as ever.
- **No record of a turn is reached through a link.** `.cache/turns`, `journal/turns` and the
  library's `.locks/turns` are the engine's own folders, held to be real ones each time they are
  used (`engine-folder.mjs`): with a link there nothing is written, read or removed through it,
  and the turn says that it could not be recorded.
- **A turn's record** stays in the unit, `journal/turns/<turn>.json`, when there is something its
  lines only count: the whole list of the files touched and not read, that of the changed files
  not recorded, and how many texts had no copy. It is an engine record (`turns`): read by anyone,
  written by no route. Nothing removes it: at 200,000 files touched it is 7 MB, and
  `pva_kept_versions` does not count it.
- **A file another holds is come back to**, once every other is said: another process, or a
  change of the gateway's own. The turn's end waits for neither past its own time.
- **A line that counts is said once** for a turn, of each scope: whoever ends it again after a crash
  finds it in the journal, by the turn's id.
- **A crash loses nothing noted.** The baseline is in the unit's `.cache/turns/<turn>/`, made
  under a hidden name and renamed once whole, and renamed again before it is removed. A change
  whose line was written before the crash is not said again.
- **The next message waits while the turn before is being recorded**: as long as some of it was
  done in the last 5 s, and 60 s at most; then for its own baseline. The conversation's events
  say so meanwhile (`turn-recording`, `started` and `ended`, of the `phase` `recording`), and of a
  baseline that takes over a second (`preparing`): at 200,000 files the first word waits 9 s for
  it, which is accepted. What is not recorded by then is
  said not to be.
- **A rename is a delete and a create** when the content is kept: it is kept once, for the
  old path, whose undo puts the file back there; the new one stays. A file with **no copy**
  that is found at another path, the same file on disk, is a **`moved`** line: nothing was
  lost, and `notKept` would say it was. As ADR-0084 has it, a move has no undo.
- **No link is followed.** A link is said as a link. A folder made a link to another has what
  was in it said deleted; the other's files are not looked at. An entry whose path goes
  through a link now, or is one, offers **no undo**: it would write the link's file.
- **Stop.** A stop asked while the baseline is being taken keeps the words from the agent.

**Not looked at**, so never said: the engine's own records, `.revisions`, `.locks`, `.making`, a unit's
`journal/` folder; folders named `.cache` (with the index of what a film's media show, ADR-0087,
whoever builds it), `.cut`, `.git` and `node_modules`; the engine's own
files being written (`isWriteTemporary`; another's `*.tmp` is a file like any); the kept takes
in a unit's `attempts/`, which are copies `stage-completed` names with their hashes; and Pi's
transcripts, which Pi writes in the unit's own folder (by that place, their name and how they
begin): they grow with every turn, and each turn would have kept a copy. Folders are not said,
only files.

### What it costs

Measured on scratch units, half of the files sparse clips (20 GB together) and half texts, on
ext4, with 4 cores and a warm cache:

| | 5,000 files (59 MB of texts) | 200,000 files (60 MB of texts) |
|---|---|---|
| Taking the baseline, which the first message waits for | 0.5 s | 8.8 s, 5 s of it copying |
| Disk, until the turn ends | 59 MB | 171 MB |
| A person's write, with a turn open (with none) | 4 ms (3 ms) | 7 ms (5 ms) |
| Ending a turn that changed 20 files | 0.2 s | 4.6 s |
| … 500 files, 2,000 files | 0.7 s, 2.0 s | |
| The event loop held, at most | 12 ms | 78 ms |
| The process's memory, at most (before) | 113 MB (70) | 269 MB (87) |

A person who selects a take of 3 GiB waits 8 s for the copy, with a turn open or with none,
and the event loop is held 10 ms at most in either. A stage a person runs in a unit of 20,000
files is no slower with a turn open: 12 ms in both, for one that places a picture.

A tool that writes many texts of 8 KB in one step, with a turn open (with none):

| | 300 files | 3,000 files |
|---|---|---|
| New files | 0.9 s (0.7 s) | 8.9 s (6.8 s) |
| Over texts that were there | 1.2 s (1.0 s) | 10.9 s (8.5 s) |

The turn and its lists are read once a step. The lists held are bounded (16,384 files' states), so
in a unit of many more files they are read again. What is left, for each file:
- **a look at which turns are open, and at the file's note**: another process may have ended one,
  begun one or noted the file since the file before;
- **a second copy of a text**: `.revisions` has what it replaced, and not what it holds now, which
  the agent may write over next. It is read back from the file, not taken from the step: the
  agent's shell may have written the file since, and its size and times can be made to hide it;
- **its note**, written before the next file is: a crash in the middle of a step loses none.

A clip replaced costs its line, whatever its size. The disk is bounded by 256 MiB a turn, plus a
copy of each text a person or a tool changes in it. The time to copy is bounded by 5 s; the walk
is not bounded, and grows with the number of files, as memory does with their paths. A cold or a
network disk is slower, and was not measured.

## Consequences

- An agent's rewrite of a script is undone from the film's journal, as a person's is.
- `.revisions` grows with every text an agent rewrites. ADR-0084's open question, what to
  prune, is the same one.
- A turn that makes 500 files writes 500 lines.
- `@studio/contracts` is 0.19.0: a `file-changed` line may say `notKept` and `revisionUnknown`,
  its `origin` may be `unknown`; `turn-unrecorded` is a new kind of line, and `turn-recording` a
  new event of the gateway. The schema is closed, so a reader pinned to an
  earlier version counts such lines as malformed.
- A session reads `working` from the send, a baseline's time before the agent has the words.

**What stays unrecorded, or is said of the wrong hand:**

- **Outside a turn.** A file changed while no turn runs, by a person's own editor, a sync
  tool, or an agent started without the gateway (a studio folder open in Claude Code), has no
  line. The watcher hears it, too late: it knows a path and not what was there. To record it,
  the watcher would need a baseline that is always there, kept up to date after every change,
  and a way to tell the engine's own writers, which it hears too.
- **In a turn, a change by nobody the gateway knows** (that same editor) is said to be the
  agent's: it is told apart from nothing. So is one made between a crash and the turn's end.
- **A turn the agent begins by itself** (Pi's extension on review activity; a message Claude
  takes up just after a turn ended) is noted when the gateway hears of it, not before. A file
  written before the baseline is whole is not recorded.
- **While a snapshot is made** what the agent changes is of unknown origin too.
  A file the agent, or the snapshot, deletes meanwhile is dated by its folder, so it reads as the
  agent's when something else in that folder changes later. Its content is kept in either case.
- What a person's request leaves half made in the unit, because it failed as another program was
  writing it there (a proxy, a contact sheet), is said to be the agent's.
- What the agent writes to a file in the instant between a report's look and the write, a few
  system calls of one process, is taken as the request's.
- **An agent's shell that means to deceive** can rewrite a whole baseline so that it holds, as
  it can the journal and `.revisions` themselves: the turn's end then writes a normal line, and
  what it says was there before is false. What is caught is damage, and a copy or a list
  changed alone. One that removes the baseline and the mark leaves nothing to say it by.
- **A second gateway whose clock is 60 s ahead** takes a living one's lease for run out, as it
  would a file's lock, and ends its turn. What the agent does after that is said unrecorded, by
  the first, whose baseline is gone.
- **Files outside the unit** (its series', another episode's) are not looked at. A film's turn
  covers its scenes and shots, and says their files in the film's journal, by their path in
  the film. Two agents working on a film and on its scene at once are not told apart: the
  first turn to end says the change.
- A process stopped by the system exactly between the last look at its lock and its line, two
  system calls apart, can still write that line late.
- A turn's id is on its lines alone. The session's own record (ADR-0064) does not name it.
