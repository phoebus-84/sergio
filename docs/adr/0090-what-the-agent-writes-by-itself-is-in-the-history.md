# ADR-0090: What the agent writes by itself in a turn is in the history, found when the turn ends

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (the history function,
its vocabulary and its locks) and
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
files, and asks nothing of the harness.**

- **A baseline when the turn starts.** Before the agent has its words, the gateway notes
  each file of the unit: size, times, inode. It **copies** the small texts (by their
  extension, or with none; up to 8 MiB each and 256 MiB together, the smallest first, for at
  most 5 s; a reflink where the file system has one). A file that is not copied gets the
  revision the journal last gave it, when nothing has touched it since. The code is
  `@studio/contracts/src/turn-files.mjs`, beside the history function that uses it.
- **A reconcile when it ends**: done, stopped, failed, or its process gone. Each file that
  differs, by its content where that is known, gets its line under its lock: `created`,
  `written` or `deleted`, `origin` `agent`, and the turn's id (`turn_…`, made by the
  gateway) as correlation id. All the lines of a turn are one step, undone as ADR-0084 says.
- **What was there and is not kept is said.** A picture, a sound or a clip the agent
  replaces or deletes by itself was not copied: its line has `previous: null` and
  **`notKept: true`**, for a history to show "earlier content was not kept". So has a text
  over a bound. Nothing undoes it.
- **A turn is from the agent's first message to when it has nothing left to do.** Several
  messages answered in one stretch are one baseline and one step. Under Claude, whose SDK
  ends each queued message by itself, the step ends with the last of them.
- **A change made through the history function is told apart when it is made.** Under the
  file's lock, `file-history.mjs` asks whether a turn is open over the file. If so, it first
  writes the line of what the agent had done to it until then, makes its change with its own
  line, and notes the file's state after. The agent's later work is told from that state. So
  an agent's rewrite, a person's and an agent's again are three lines, in order, and each
  undo gives the right content. It holds across processes, since the baseline is on disk.
- **Said once.** A file whose present content the journal already says, by any line since the
  turn began, gets no other, whoever wrote that line. No list of tools is kept.
- **A person's change by the gateway's other writers** is set apart the same way, around the
  route (`studio/gateway/src/journal/person-writes.ts`): a cut, a manifest, a control, a unit
  made, footage, a style, a review, a take or an asset selected, a stage executed, a piece of
  music and a render. A new route that writes a unit's files without the history function
  belongs in that table. The same routes asked with the agent's credential are not set apart:
  their files are the agent's work, and are said at the turn's end.
- **A crash loses nothing noted.** The baseline is in the unit's `.cache/turns/<turn>/`. A
  gateway that starts, and a turn that starts, first end the turns left there, then remove
  them. A change whose line was written before the crash is not said again.
- **The baseline is an engine record** (`turns`, `engine-records.mjs`): the file routes and
  the history function refuse to write, move or delete anything in a unit's `.cache/turns/`,
  or the `.cache` that holds it, with any credential. The folder goes with the last turn, so
  `.cache` can be cleaned when no turn is open. No listing shows it, the watcher says nothing
  of a `.cache`, and the reconcile does not look in one.
- **A baseline that is not whole says nothing.** The agent's shell can reach it all the same.
  Its list of files is held to its hash: one gone or changed records nothing of the turn, and
  the gateway's log says so. A copy that is gone, or not of its size, is not kept as what the
  file held: the line says `notKept`. A person's change in that turn is made, kept and said as
  ever, by the history function alone. A copy changed to another content of the same size, on
  purpose, is not noticed.
- **A rename is a delete and a create** when the content is kept: it is kept once, for the
  old path, whose undo puts the file back there; the new one stays. A file with **no copy**
  that is found at another path, the same file on disk, is a **`moved`** line: nothing was
  lost, and `notKept` would say it was. As ADR-0084 has it, a move has no undo.
- **Stop.** A stop asked while the baseline is being taken keeps the words from the agent.

**Not looked at**, so never said: the engine's own records, `.revisions`, `.locks`, a unit's
`journal/` folder; `.cache`, `.cut`, `.git`, `node_modules`; files being written (`*.tmp`);
the kept takes in `attempts/`, which are copies `stage-completed` names with their hashes;
and Pi's transcripts, which Pi writes in the unit's folder (`<time>_<session>.jsonl`): they
grow with every turn, and each turn would have kept a copy. Folders are not said, only
files. A link is said as a link, without a revision, and never followed.

### What it costs

Measured on a scratch unit of 5,000 files and 20 GB (2,500 sparse clips of 8 MB; 2,500
texts, 59 MB together), on ext4, which has no reflink, with 4 cores and a warm cache, three
runs:

| | |
|---|---|
| Taking the baseline, which the first message waits for | 200 to 240 ms |
| Disk, until the turn ends | 59 MB (the texts; the clips take a line each) |
| The event loop held, at most | 6 ms |
| Ending a turn that changed 20 files | 480 to 570 ms |
| A person's write during the turn | 16 to 28 ms (5 ms with no turn open) |

The disk is bounded by 256 MiB a turn, plus a copy of each text a person or a tool changes in
it. The time to copy is bounded by 5 s; the walk is not bounded, and grows with the number of
files. A cold or a network disk is slower, and was not measured.

## Consequences

- An agent's rewrite of a script is undone from the film's journal, as a person's is.
- `.revisions` grows with every text an agent rewrites. ADR-0084's open question, what to
  prune, is the same one.
- A turn that makes 500 files writes 500 lines.
- `@studio/contracts` is 0.18.0: a `file-changed` line may say `notKept`. The schema is
  closed, so a reader pinned to an earlier version counts such a line as malformed.
- A session reads `working` from the send, a baseline's time before the agent has the words.

**What stays unrecorded, or is said of the wrong hand:**

- **Outside a turn.** A file changed while no turn runs, by a person's own editor, a sync
  tool, or an agent started without the gateway (a studio folder open in Claude Code), has no
  line. The watcher hears it, too late: it knows a path and not what was there. To record it,
  the watcher would need a baseline that is always there, kept up to date after every change,
  and a way to tell the engine's own writers, which it hears too.
- **In a turn, a change by nobody the gateway knows** (that same editor) is said to be the
  agent's: it is told apart from nothing. So is one made between a crash and the next start.
- **A turn the agent begins by itself** (Pi's extension on review activity; a message Claude
  takes up just after a turn ended) is noted when the gateway hears of it, not before. A file
  written before the baseline is whole is not recorded.
- **A tool a person runs** (`tool-runs`, ADR-0085) while an agent works on the unit, as long
  as the tool writes files by itself: they are said to be the agent's. A tool that writes
  through the history function is told apart. So are the files left by a person's render that
  failed its audit.
- What the agent writes to a file in the moment a person's request on one of those other
  routes changes that same file is taken as that request's.
- **Files outside the unit** (its series', another episode's) are not looked at. A film's turn
  covers its scenes and shots, and says their files in the film's journal, by their path in
  the film. Two agents working on a film and on its scene at once are not told apart: the
  first turn to end says the change.
- A turn's id is on its lines alone. The session's own record (ADR-0064) does not name it.
- A line that cannot be written yet (a full disk, a file another process holds) keeps the
  baseline, and is tried again at the unit's next turn, or the gateway's next start.
