# ADR-0088: What a tool makes is in the history like a hand's edit

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) (the one function that
keeps, writes and journals a file) and
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (who runs a tool, and
the run's id), and amends both: how the previous content is kept, what a line made from
nothing offers, and the id a `tool-run` line carries.

## Context

Whatever is written or generated in a film is to be versioned by one mechanism, whoever made
it: a person from the application, a person running a tool, or the agent. A tool wrote its
file straight to disk. A picture drawn again replaced the old one and nothing kept it; no
line said a file had changed; and a program stopped halfway (FFmpeg, Blender, a download)
could leave half a file at the final name.

ADR-0084 gave the function, and left the tools outside it. It copied what it kept: 2 GiB for
each replacement of a 2 GiB clip, during which nothing else could change the file.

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
- **Nothing is made at its final name.** What a program writes is made in a hidden folder of
  the unit (`withStaging`), on the same file system, so that placing it moves it; no listing
  and no watcher shows it, and it is removed whatever came of the work. One that a killed
  process left goes a day later, when the unit is next worked in. Blender's sheets and shots
  are still made in the system's temporary folder, and copied in where that is another file
  system.
- **A run that fails or is stopped leaves the unit as it was**, no file and no line. Three
  things are kept all the same, whole and said, because they were paid for or took an hour: a
  picture whose scaling failed (the picture as drawn), a motion that could not be carried to
  its rig, and a long version's soundtrack. A failed Blender render no longer leaves its
  attempt: its error says the end of the log. A render that fails its audit is still kept,
  with its report, and still never becomes current.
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
- **What is kept is not copied.** The previous content gets a second name in the store: a
  reflink where the file system has them, else a hard link, else, on another file system or
  one with neither, the streamed copy of before. It can be a link because a change replaces a
  file by a rename, which leaves the old one whole to its other name. A file that already has
  another name is copied all the same: whoever holds that name can write through it, and what
  is kept must not change. It is still read, for its hash: a kept content's id is its hash,
  and every guard compares one.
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
- **Each file placed as it is made.** A step stopped between two would leave a picture whose
  record describes another.

## Consequences

- Replacing a 2 GiB file takes 6 to 7 s where it took 7.8 on the machine it was measured on,
  and writes nothing more to disk where it wrote 2 GiB: what is left is reading the new file
  and the old one for their hashes. The gateway's event loop was never held for more than
  some 10 ms, before or after.
- A kept content that is a link shares its blocks with nothing once the file is replaced: the
  disk still holds both, and nothing bounds that. `pva_kept_versions` says how much.
- A program that has the old file open for writing when it is replaced goes on writing in what
  was kept. A copy did not have this. No making tool writes a file in place any more; an
  editor may.
- An animation's frames are a line each, and a step can be hundreds of lines.
- A layout sheet made again still clears the review of the last one, which is the engine's
  record and in no history: a sheet put back by an undo is reviewed again.
- FLUX 3 Max holds a clip's name with a lock while it is made, where it kept an empty file
  there.

**Still outside this rule:**

- the research tools of the operator's list (`WRITES_UNJOURNALED`), which bring material in
  under new names;
- the tools a person cannot run: takes, timelines, manifests, specs, styles, cast, cuts, a
  character's release, a kit's job. Those among them that share a mended writer keep what they
  replace already;
- a location's job note (`jobs/<step>.json`), the engine's own, gone when the job is
  collected; and the record of a cut changed outside the tools, written as it is rendered;
- the agent's own Write, Edit and Bash (ADR-0090).
