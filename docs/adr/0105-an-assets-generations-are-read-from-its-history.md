# ADR-0105: An asset's generations are read from its history, and its prompt is a file with versions

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (what is replaced is
kept, and a run is a step), [ADR-0086](0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md)
(a picture's record) and [ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md).
Amends [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md): the agent's
runs leave the `tool-run` line too, a run that generates an asset has a line when it starts,
and "not two at once" is of one asset, whatever the tool.

## Context

From the application a person does what the agent does, by the same tools: they generate an
asset by hand, let the agent do it, or correct the prompt and generate again. To do so they
need to see how it was made each time, and by what words.

The engine kept nearly all of it, in four places nobody joined: the journal, the records
beside the files, the kept versions, the ledger. Two things it did not keep:

- **The agent's runs left no line.** Their files and spends shared a step's id, and nothing
  said the tool, what was sent, or that one had failed.
- **A prompt had no file.** It was in the record, replaced with it, and in the parameters of
  a person's `tool-run` line. A version could not be prepared without generating.

## Decision

**A generation is a run, and the listing is read from the history. Nothing is stored for it.**

- **One route**, `GET {unit}/generations`, for an episode and a film's units. It walks the
  journal back and joins what it finds by the run's id: its two lines, the `file-changed`
  lines of what it made, the spends, the record as that run left it, and each result by its
  revision, in the file or among what is kept.
- **A run that generates an asset has a line when it starts**, `tool-run-started`: the tool,
  who, what was sent, the assets and their kinds. So a run is known from its first moment,
  whether or not it writes or pays, and one whose process died with money put aside is
  listed. That line is the run's place in the listing, and does not move when it ends: a
  page asked after another loses none and repeats none, whatever ended or began between.
- **What is asked for is decided from that line**, before a record or a revision is opened. A
  request looks at 3,000 lines at most, and a page holds half a mebibyte at most: past either it
  ends, and `earlier` says where to go on. So a page asked by `asset` or `kind` can be empty
  and have more after it.
- **Every file it opens is one of the unit's**, found as the file routes find it: a link out of
  the unit is not followed, for a prompt, a plan, a record or a result alike.
- **An asset is a place**: its file's path in the unit with no extension
  (`assets/images/s1`), since the provider decides that. A scene's picture, a panel's, a
  shot's clip and a line of narration need no rule of their own.
- **The agent's runs leave the line a person's do**, for each tool that makes files:
  `origin` `agent`, the parameters, the outcome and why. It is put round the tools where they are
  registered; the gateway goes on writing a person's.
- **The line says its assets**, each with its kind and its prompt's file and version; and, of a
  run of several, what became of one that was not made, and why: each asset has its own
  state, reason and cost. One table (`studio/agent/mcp/made-assets.json`) says which
  parameter of which tool names one, and what the tool makes; a name is one the tools take, or no
  asset. A workflow says what it makes once it is read: until then its kind is `unknown`.
- **What is written for a call is held to the guard of its tool.** In a unit a tool is refused,
  a link out of the library for one, no line, no prompt and no folder is left.
- **A prompt is `prompts/<asset>.txt`**: the text last sent, or prepared, for the asset. A
  person writes it by the file routes and the agent as it writes any text, and either is a
  version of the file with nothing generated. **A run writes there the text it was given
  when it starts**, as its own change in its own step, so that one that fails or is stopped
  has its version. The same text makes none. A tool goes on taking the text as a parameter,
  and a prompt that cannot be kept stops no run. For music it is the piece's code.
- **A version is told by its bytes' revision**, as any file's is. A generation says the
  revision that is its text, and whether it wrote it.
- **The prompt is not the plan.** What the pipeline reads (the art direction, the takes)
  stays the plan and is written from no prompt. Where it holds a text for the asset the
  listing says it, `plan`, and whether it `differs`. A series' spec and a shot's plan say none asset by
  asset, and `plan` is null.
- **Money is read from the ledger by the run's id**: a shot's from its film's or its scene's
  journal, whichever holds it. Of a run of several assets each has the spend
  its record names ([ADR-0102](0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md)); one with
  none named, those whose purpose names it; else the whole run's, and `spendOf` says which.
- **Running is known, not guessed.** A person's run is in the gateway's memory; the agent's
  holds a name in `.locks/` (`withNameHeld`) from before its first line to after its last. A run
  that began, has no end and nobody at work on it is `unknown`.
- **A run that only asks for a cost to be approved did not go on**, and says so in one field:
  `waitsFor`, `cost-approval` (a rented machine's, ADR-0060), the same on the gateway's `ToolRun`, on the
  run's line and on its entry in the listing. The states stay what they were, `completed` for the
  `ToolRun`, whose tool gave its answer, and `failed` for the run's line and the listing, where it made
  nothing: a client that wants to know reads the field, never the words.
- **A long text is in a file, and none is lost.** A line keeps texts of up to 16 KiB, and 64 KiB of
  parameters. What is longer is kept as the prompt is, by the run as it starts, with its versions:
  the prompt in its own file, another parameter beside it (`prompts/<asset>.instruct.txt`), and
  that of a run that makes no asset by name under `prompts/runs/`. Parameters whose bulk is no text are
  kept whole, in one `.params.json`. The line says each by its place, length, hash and file (`left`),
  and the listing where it is read now (`paramsLeftOut`). A read-only tool writes no file: its line has
  all that was sent, as before.
- **One asset has one run at a time among a person's runs, whatever the tool.** A call for an asset
  that a run of theirs is making is refused, `409 TOOL_RUNNING` with that run's id, whichever tool either
  is; a workflow's that has not told its folder is taken for any asset of its name. The agent's runs are
  in other processes, and are not looked at, as ADR-0085 left it: a person and the agent on one asset both
  run, and both pay. The one that ends last has its picture and its record in place, and the other's picture
  stays kept, in the history and in the listing.
- **Runs work beside each other on different assets**, up to four of one tool on a unit
  (`409 TOO_MANY_RUNS`). Each reservation is made under the budget's lock and counts those
  still open, so together they never pass it. Two of a tool run apart still have a process
  at once (ADR-0093). A tool that names no asset is one at a time, as before.
- **Two files of one name are said, not mended** (`twin`). There is no one rule for which is
  the asset's: a series' compiler refuses both, a cut's scenes take the first by name, the
  gateway's scenes `.jpg` before `.png`.

## Alternatives considered

- **A file of generations, written by each run.** A second truth beside the journal, to be
  kept right by every tool, and with nothing in it of what was made before.
- **The prompt written with the picture, at the end.** A run that fails would leave no
  version of the words that failed; and a text prepared while it ran would be replaced.
- **The version as a number.** Versions are the history's, and space freed takes some away:
  a number would change its meaning. A client numbers those it lists.

## Consequences

- A run that fails leaves one change in the unit, its prompt. ADR-0088's "leaves the unit as
  it was" is of what the tool makes. The prompt is not in the line's `files` nor `partial`.
- **A refused call costs one line at its start and one at its end, and one version of the prompt
  for each new text.** It takes the place of a prompt a person had prepared, which stays among
  the file's versions. So does a run that only asks for an approval: its text is what is to be approved.
- A run has a line more when it starts, and a prompt's when the text is new. Undone line by line by a client, the prompt goes back with the
  picture; when somebody has written it since, that one undo is refused as stale, and the
  others are made.
- A tool that asks for several assets writes their prompts together, before it works.
- **The step is a breaking minor of the contracts, 0.29.0.** The journal's schemas are closed: a
  validator at 0.27.0 or 0.28.0 counts both lines of these runs as malformed, and a history read with it
  leaves those runs out. An application reads with the contracts of the engine it ships.
- **A process held by its own work for longer than a name's lease (30 s) reads as `unknown`**
  until it goes on: nothing renews the lease meanwhile. Its end is then listed as any. One that
  died reads as `running` for as long as its lease lasts.
- A unit made before is listed as far as it says: the agent's runs by the record they
  wrote (`tool` when it says it, `endedAt` null), with no version of the prompt. One that failed
  left nothing to list.
- A file made again and found the same has no line: the record says the result, and of a tool
  that writes none (a speechless cue) the generation has no result.
- A page costs its length and not the journal's: of 10,000 runs it takes about what it takes of
  50, and less when it is asked for what there is none of. The process is not held by one for longer
  than it takes to parse 256 lines, or to pass over the marks of 200,000: some 2 ms at 70,000 lines.
  Whoever asks for a rare asset of a long journal asks several pages.
- **Of runs older than their first line, a filter costs more**: whether one of the agent's is asked for is
  told by its lines, so each it walks past is read. A request filtered over a journal of those takes 6 to 7
  times a page of 50 runs, and no more however long the journal: it looks at 3,000 lines, or 16 MiB, at most.
- The results that are not in place are the history's: a person who frees space may drop
  them, and the listing then says `available: false`.

## Left open

- Choosing a result, undoing a run as one step, several results of one run, and a narration
  that becomes a take: [ADR-0106](0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md).
- A kept version is answered whole, with a credential: a clip that is not in place cannot be
  played from the middle.
