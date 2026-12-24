# ADR-0105: An asset's generations are read from its history, and its prompt is a file with versions

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0084](0084-what-replaces-a-file-keeps-what-it-replaced.md) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (what is replaced is
kept, and a run is a step), [ADR-0086](0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md)
(a picture's record) and [ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md).
Amends [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md): the agent's
runs leave the `tool-run` line too, and "not two at once" is of one asset.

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
  journal back, a run at the newest of its lines, and joins what it finds by the run's id:
  the `tool-run` line, the `file-changed` lines of what it made, the spends, the record as
  that run left it, and each result by its revision, in the file or among what is kept.
- **An asset is a place**: its file's path in the unit with no extension
  (`assets/images/s1`), since the provider decides that. A scene's picture, a panel's, a
  shot's clip and a line of narration need no rule of their own.
- **The agent's runs leave the line a person's do**, for each tool that makes files:
  `origin` `agent`, the parameters, the outcome and why. It is put round the tools where they are
  registered; the gateway goes on writing a person's.
- **The line says its assets**, each with its prompt's file and version. One table
  (`studio/agent/mcp/made-assets.json`) says which parameter of which tool names one.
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
  journal, whichever holds it. Of a run of several assets each has its own when each spend names one, else
  the whole run's, and `spendOf` says which.
- **Running is known, not guessed.** A person's run is in the gateway's memory; the agent's
  holds a name in `.locks/` while it works (`withNameHeld`), whose lease ends with its
  process. A run that began, has no end and nobody at work on it is `unknown`.
- **Two runs of one tool may work at once on different assets**, up to four on a unit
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
- A step has one line more. Undone line by line by a client, the prompt goes back with the
  picture; when somebody has written it since, that one undo is refused as stale, and the
  others are made.
- A tool that asks for several assets writes their prompts together, before it works.
- The journal's `tool-run` line has a field more in a closed schema: a reader of an older
  contracts version counts such a line as malformed.
- A unit made before is listed as far as it says: the agent's runs by the record they
  wrote (`tool` when it says it, `endedAt` null), with no version of the prompt. One that failed
  left nothing to list.
- A file made again and found the same has no line: the record says the result, and of a tool
  that writes none (a speechless cue) the generation has no result.
- A page costs its length: of 1,000 generations it takes about what it takes of 50. A page of
  one asset reads the lines it walks past, and takes some three times as long there.
- The results that are not in place are the history's: a person who frees space may drop
  them, and the listing then says `available: false`.

## Left open

- Choosing a result, undoing a run as one step, several results of one run, and a narration
  that becomes a take: the next change.
- A kept version is answered whole, with a credential: a clip that is not in place cannot be
  played from the middle.
