# ADR-0088: What a tool makes is in the history like a hand's edit

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (the one function that
keeps, writes and journals a file) and
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (who runs a tool, and
the run's id), and amends both: how a kept content is held to its id, what a line made from
nothing offers, and what a `tool-run` line carries.

## Context

Whatever is written or generated in a film is to be versioned by one mechanism, whoever made
it: a person from the application, a person running a tool, or the agent. A tool wrote its
file straight to disk. A picture drawn again replaced the old one and nothing kept it; no
line said a file had changed; and a program stopped halfway (FFmpeg, Blender, a download)
could leave half a file at the final name.

ADR-0084 gave the function, and left the tools outside it. Built for a person's one file, it
also cost the square of a step's files, waited without end for a change in its own process,
and threw a full disk's error without saying which files of the step it had placed.

## Decision

**A tool that makes or transforms a file puts what it made in its unit through the one
function: at the end, all the files of a call at once, each with its line, under the run's
id.**

- **One way in.** `placeOutputs` (`@studio/contracts/src/unit-outputs.mjs`) takes the unit's
  folder, the files and who asked, and calls `writeFiles`. The agent's tools call it through
  `putInUnit` (`studio/agent/src/unit-writes.ts`), which holds each path to the unit first;
  `@studio/episode` and `@studio/film` call it themselves, and are handed who asked (`by`),
  since they cannot import the run's context. An integration has it as a service,
  `call.services.files`.
- **Nothing is made at its final name.** What a program writes is made in the unit's
  `.making/` (`withStaging`), on the same file system, so that placing it moves it, and it is
  removed whatever came of the work. It is a record only the engine writes (`staging` in the
  one list): no route changes it, no listing and no watcher shows it, and no unit file can
  have its name. Its owner holds it by a lock file it renews, which names its process. The
  next tool that works in the unit removes what a dead owner left, never by age: its lease has
  lapsed *and* its process is gone (a program run in the owner's own thread stops it from
  renewing); of another machine, whose processes cannot be asked for, a day past the lease.
  Blender's sheets and shots
  are still made in the system's temporary folder, and copied in where that is another file
  system.
- **A run that fails or is stopped leaves the unit as it was**, no file and no line. Three
  things are kept all the same, whole and said, because they were paid for or took an hour: a
  picture whose scaling failed (the picture as drawn), a motion that could not be carried to
  its rig, and a long version's soundtrack. So are a Blender render's frames when all were
  drawn and only their joining failed. Each says in the tool's answer what was kept and
  where. Any other failed Blender render no longer leaves its attempt: its error says the end
  of the log. A render that fails its audit is still kept, with its report, and still never
  becomes current.
- **No half step unsaid.** Two paths of a step that are one file, or one a folder of the
  other, are refused before anything is written, and so is a file to take away that cannot be.
  Whatever stops a step after (a full disk, a lost lock, a refused delete) carries `written`:
  what was placed and journaled. The tool's answer says that only part of the step was made
  and names it, and any failure of a tool that had changed files says that they stay
  (`stepPerCall`). The `tool-run` line says how many files its run changed (`files`) and, of
  one that did not complete, names them (`partial`). A stop that comes once a step is being
  placed does not cut it in two: the step is finished.
- **What was paid or worked for is never lost.** The folder it goes in is made again when it
  went away meanwhile. When it cannot be put in its unit, it is kept in the library's
  `_recovered/<run>/`, or, failing that, in the system's temporary folder, and the answer says
  where. A clip fal has made and that could not be downloaded is said with its address there.
- **No lock is held across a wait.** A file's lock is taken to place and released: never while
  a provider, a program or anything slow works, and whoever holds one takes no other but in
  the function's one ordered set. Every wait for one ends, in the process as across them: 35 s
  by default, at once for a run that was stopped, and in the function's busy refusal. Two runs
  that would make the same thing at once are kept apart by means nobody who changes files
  sees: a name held (`withNameHeld`: FLUX 3 Max's clip, a second is refused at once), and a
  turn (`inTurn`: the renders of one episode, a film's, the ingests of one catalog). The turns
  were Pi's queue for the changes of `output/current.json` and the footage's catalog, which
  the agent's own edits of those files wait on too, held for as long as a render drew and deaf
  to a stop. A second render of an episode is now refused after 35 s, where it waited out the
  first.
- **A step is a run.** Every line of a run carries its id as the event's own `correlationId`:
  the files', the `tool-run` line's (which said it only in its data), the spends', a render's
  `deliverable-current-changed`. Each call the agent makes is a run too, with an id made for
  it (`stepPerCall`, around every tool the extension registers), its origin `agent`. A film's
  render that renders its scenes first is one step across their journals.
- **A file made again and found the same is no change**: nothing is kept and nothing said.
- **What was made from nothing can be undone.** A `written` or `uploaded` line that says
  `fromNothing` offers to take the file away, guarded by the revision it left. The delete
  keeps it, so it can come back.
- **A client walks the lines of a step.** No route undoes a step whole. The client asks the
  `undo` of each entry with the step's id, newest first, under one new id, as ADR-0084 has it
  for an upload. Each request keeps its own guard, and one refused is said for the file it is
  about, which may have been changed by hand since. A route would need all the guards under
  all the locks at once, over several units for a film's render, and a third way to change
  files; it can be added over the same lines if a window finds the walk is not enough.
- **Money is not a file.** A spend's line has no undo and shares its step's id, so it says
  for itself that undoing what it paid for does not give the money back (`note`).
- **What is kept does not change.** A kept version never shares an inode with a name that was
  ever writable in the unit, of a replaced file or of a deleted one: a reflink where the file
  system has them, else a streamed copy. And a restore reads what it is about to put back: its
  hash is its id, and one that differs is refused, `REVISION_DAMAGED`, with nothing changed,
  whenever it was kept. The same content kept again mends it.
- **A step costs what its files do**, not their square: each folder is read once for the whole
  step, and a file asks its own lock's file just before it is placed. A step can be read as
  one: both journal routes take its id (`correlationId`), so that a client pages the step and
  not the journal to show or undo it.
- **A preview is a cache, not history.** The frame an editor shows while a cut is looked at
  (`POST …/cut/frame`) is drawn again from the cut whenever it is asked, at no cost, and
  nothing else reads it: it is written over in `artifacts/frames/preview/`, apart from the
  frames `pva_cut_frame` makes for someone to keep, with nothing kept and no line. For the
  same reason the pieces a cut was rendered from (a unit's `.cut/`, written by
  `pva_render_cut`) are outside: a render without them draws them again.
- **Nothing silent.** `WRITES_UNJOURNALED`, beside `OPERATOR_TOOLS`, names each tool of the
  list that writes otherwise, with why. A test runs every other one on an episode and on a
  film's unit, against fakes, compares the unit's folder before and after with the journal's
  lines, and undoes them. A tool added to the list without a case there fails it.
- **What kept versions take can be asked**, by `pva_kept_versions`, which reads only and is
  on the operator's list: per unit and per file, how many, their bytes, and the dates of the
  oldest and the newest. Nothing is pruned by itself. A person frees space by hand; that
  action is another change's.

## Alternatives considered

- **A run's folder compared before and after, by the host.** It would have needed no change to
  a tool, and could say what changed; but what was replaced is gone by then, half a file is
  seen as a file, and two runs in one unit are told apart by nothing.
- **A hard link for what is kept.** It costs nothing on any file system, and a rename does
  leave the old file whole to its other name. But a program that has the file open, or a
  shell's `>>` begun before the change, goes on writing in it, and the kept version with it.
- **A lock on the clip's folder while FLUX works**, so that it cannot go away. A person's
  delete then waits for a provider, and the clip's own placing waits for the delete: neither
  ends. A folder that went away costs nothing to make again.
- **Each file placed as it is made.** A step stopped between two would leave a picture whose
  record describes another.

## Consequences

- Where there is no reflink (ext4, for one), replacing a 2 GiB file writes 2 GiB more: the disk
  holds the old file twice while the change runs, beside the new one. It takes some 9 s on the
  machine where it took 8 before; the event loop was not held for more than some 10 ms. The disk holds every kept version after, and nothing bounds that: `pva_kept_versions`
  says how much, and follows no link out of the unit to say it.
- An animation's frames are a line each, and a step can be thousands of lines. A step of 300
  new files takes 0.7 s, of 1,000 some 2.5 s, of 3,000 some 6 to 7 s; 300 took 9 s.
- `files` and `partial` are new in a closed schema: a reader of contracts 0.16 or before counts
  a `tool-run` line that has them as malformed.
- A layout sheet made again still clears the review of the last one, which is the engine's
  record and in no history: a sheet put back by an undo is reviewed again.
- Two runs that draw one scene at once leave one run's picture with that run's record: they are
  placed under both their locks. A record that cannot be written still does not keep the
  picture out.
- What `_recovered/` holds is in no unit, no listing and no history: a person puts it where it
  belongs, and clears it.

**Still outside this rule:**

- the research tools of the operator's list (`WRITES_UNJOURNALED`), which bring material in
  under new names;
- the tools a person cannot run: takes, timelines, manifests, specs, styles, cast, cuts, a
  character's release, a kit's job. Those among them that share a mended writer keep what they
  replace already;
- a location's job note (`jobs/<step>.json`), the engine's own, gone when the job is
  collected; and the record of a cut changed outside the tools, written as it is rendered;
- the agent's own Write, Edit and Bash (ADR-0090).
