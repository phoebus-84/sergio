# ADR-0085: The gateway runs the agent's own tools for the operator

## Status

Proposed; accepted when the change that implements it is merged. Amended by
[ADR-0093](0093-a-tool-that-holds-its-process-runs-in-one-of-its-own.md): a tool that holds its
process while it works is called in one of its own. Amends
[ADR-0027](0027-the-gateway-never-produces-artifacts.md) and
[ADR-0048](0048-tools-written-once-served-to-any-harness.md), as said below. Builds on
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md) (the answers are
schemas), [ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md) (whose
credential asked, in the journal), [ADR-0078](0078-the-studio-chooses-the-agents-model-and-effort.md)
(what only the operator does) and [ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (its refusals).

## Context

From the application the operator must be able to do what the agent does. No route of the
gateway ran a `pva_*` tool: a person who wanted a picture, a sound or a clip could only ask
the agent for it. A few things had a route of their own (a cut's render, a piece's render),
each written for it.

A tool is a name, a JSON Schema and an `execute`, written once (ADR-0048), and the host that
serves them over MCP needs no agent. The gateway already depends on the agent's workspace.

Nothing said who ran a tool, because it was always the agent: the spend ledger's actor was
the constant `pi`.

## Decision

- **The same `execute`, in the gateway's process.** The gateway loads the studio extension
  in the MCP server's host (`studio/agent/mcp/host.ts`) and calls the tool it registered. No
  tool is written again, and none changed. It is loaded once, at the first request that needs
  it. Its `session_start` is not run (it opens the agent's line to a gateway); its
  `session_shutdown` is, when the gateway stops, since that is what stops and settles a
  machine a tool rented. A turn of an agent that a tool asks for is logged and not started.
- **One allowlist**, `OPERATOR_TOOLS` in `studio/agent/mcp/operator-tools.ts`, a reason beside
  each name: the tools that make or transform a media file in one unit, the research ones that
  find free material, bring it in and log it, and the read-only ones a panel needs to offer
  their choices. A tool that is not on it is neither listed nor run, so
  a new tool is a person's only once someone writes it there. A name this engine does not
  register is left out.
- **A tool is read before it is listed**, its `execute` down to the processes it starts and
  the files it opens, for four things: a shell command built from a parameter; a path or a name
  that, as it is written, leads out of where it must stay; code or commands run with no sandbox
  in this process's environment; and work that holds the process, since a gateway that waits on a tool answers no
  route, says no event and hears no stop. A tool with one of them is left out, with why, in
  `LEFT_OUT` beside the list. The agent still has it. `pva_ingest_footage` is listed though its
  files are anywhere on the machine: bringing them in is what it does, and the footage route
  already takes them so. A link already in the library is not held by all of them: where
  `footage/` is itself a link, `pva_ingest_footage` writes its media and the catalog in the
  link's target; `pva_edit_audio` writes through a linked output (issue 311, the same family).
- **Only the operator runs and stops** (`403 OPERATOR_REQUIRED`). The agent has its own way to
  its tools, and a run is a person's to answer for. Either credential reads.
- **The unit is the address's.** One route, `{unit}/tool-runs`, under
  `/api/channels/:channel/series/:series/episodes/:episode`, which already names an episode and
  a film's unit. The gateway fills the parameters that name the unit and refuses others; it
  holds the rest to the tool's schema before anything starts, and refuses a parameter the tool
  does not have, at any depth, unions included: a misspelt one would be dropped by a tool that
  spends, and an extra one used by a tool that stores or spreads what it is given. A unit's
  name below the top is refused too, even where a schema is open, unless the schema names it
  there: `pva_generate_images` spreads each image over the unit, and would have drawn in, and
  charged, another. It is let through in the open places a tool hands on as data, which the
  allowlist names with why (`opaque`), so that a workflow with an input called `scene` can be
  run: `pva_comfyui_run`'s inputs, `pva_edit_audio`'s recipe, `pva_synthesize_speech`'s voice
  settings and `pva_retarget_clip`'s bones. A tool made for a series' episode is refused on a film's unit in a
  sentence; settings asked of a series are, on the film itself, the film's.
- **A cost is asked of a call as it would be run.** `pva_estimate_cost` (ADR-0086) takes
  another tool's name and parameters. It reads the unit's settings and may measure a sound of
  it, so those parameters are not let through as data: they are held by the other tool, the
  unit filled in and no other named. What is missing or has a wrong value is left to the
  answer, since a price is asked before the prompt is written. Asked of a tool that is not on
  the list, it is refused: a person cannot make that call, and only the list says how a tool
  is held to its unit.
- **A run is followed as a render is**: `202`, events on the stream, a `DELETE` that aborts
  the signal, state in memory. A restart forgets runs, and the oldest ended ones go past 200.
  A run is held up to a size, and says in `cut` what was shortened or left out.
  A read-only tool is answered when it has ended, `200`: a panel asks it for choices and has
  nothing to follow. It may run several times at once, and its runs are kept apart, 20 of them,
  so that panels opening push out no run a person is following.
- **`cancelled` is what became of a run, not what was asked.** A tool that ignores its signal
  ends when it ends. If it gave its result, the run is `completed`. It is `cancelled` only when
  it ended because of the stop: the error is the signal's, or has a stop's name or code, or the
  tool answers that it stopped. One that broke for another reason after a stop was asked
  `failed`. Each says when a stop had been asked, in the run, its last event and its journal
  line. `pva_ingest_footage`, stopped once a clip is in, answers that it stopped, with what is
  logged, what was not made and what was not brought in. A tool that keeps only an error's words is read by them, so one that breaks while
  saying "stopped" for another reason, after a stop was asked, is taken at its word.
- **A run context says who.** `studio/agent/src/run-context.ts` carries `{ origin, actor,
  correlationId }` around `execute` with `AsyncLocalStorage`; the host puts it there. Absent
  (Pi, the MCP server, `studio:tool`) is today's behaviour: the agent, `pi`. The spend ledger
  takes its actor from it, a rented machine's reservation included, and so do the other lines
  a tool writes in the journal. The correlation id is the run's id. Whoever writes a file from
  a tool reads both there; a package or a workspace the agent's depends on cannot import it,
  and is handed them by its caller.
- **One line in the unit's journal when a run ends**, `tool-run`: the tool, the origin, the
  outcome, the correlation id, the parameters as sent, and why it did not complete. It has no
  `undo`: what a tool wrote is put back, where it can be, by what keeps files.
- **Not two at once.** A second run of the same tool on the same unit is refused, `409`, with
  the running one's id, unless the tool only reads.

### How this stands with ADR-0027 and ADR-0048

ADR-0027 says the gateway never produces artifacts: it was written against a stage executor
that fabricated them. That holds. The gateway hosts the tool, and the tool produces, with its
own checks, its ledger and its records; the gateway adds no content and performs no stage. What
is amended is where a tool may run: also in the gateway's process, when the operator asks, not
only in an agent's. A pipeline's stage is still performed by the agent or an adapter: a
person's run claims and completes none.

ADR-0048 served one implementation to several harnesses. The gateway is one more host of the
same registration, for a person instead of a model.

## Consequences

- A panel for a tool can be drawn from its schema, and a tool added to the list needs no route.
- **Not checked, and left open:** whether the agent is working on the same unit at the same
  time, with the same tool or another; claims, leases and stages. The tools check none when the
  agent calls them either, and refusing a person because an agent is at work, or the reverse,
  is a decision about who yields that this record does not take. Two different tools may run on
  one unit together. What a tool or a package locks itself (a film's render, a cut, a budget)
  still holds, for both.
- **Left open: the tools a person cannot run yet**, each to be mended and moved to the list:
  - `pva_probe_media` builds a shell command from a path it does not hold (#309);
  - `pva_render_terminal` types its tape's commands into a real terminal, and neither
    `tapePath` nor `sceneId` is held inside the unit;
  - `pva_register_take` writes a temporary file at a place made from `take` before it checks it;
  - `pva_release_model` writes into the character it is told, which may be another channel's;
  - `pva_blender_create_scene` runs a unit's Python with no sandbox, in a process whose
    environment holds the gateway's token and may name the operator's key;
  - `pva_stitch_video_clips` and `pva_render_graphics` wait for FFmpeg, and
    `pva_synthesize_sound` computes, with the whole gateway waiting for them.
- What is on the list may still hold the gateway for moments: a program asked its version or a
  file's length (`spawnSync`, most with a bound of 5 to 30 s; `pva_capability_status` asks
  FFmpeg, ImageMagick and VHS with none), and a sound of a few seconds computed.
  `pva_music_render` is the longest: Chrome plays the piece while the gateway answers, and then
  the gateway levels and analyses it, 2.7 s in one go for four minutes and more for the fifteen
  a render may last. It is listed all the same, since `POST {level}/music/render` does it in
  this process already.
- Two different tools may write one file at once. Left to the order that keeps what is replaced.
- The tools read the library, the gateway and the keys' file from the process's environment, so
  the gateway sets those for itself while they are open, as it does for an agent it starts, and
  puts them back when it stops. One process has them open on one library.
- What a tool starts (Blender, FFmpeg) inherits the gateway's environment. An agent's lacks the
  operator key's location (`AVG_OPERATOR_KEY_FILE`); here it is there when it was set for the
  gateway. A run is the operator's own, and the boundary between processes of one user is not
  this record's.
- The guard of a path inside a folder moved from the agent to `@studio/contracts`
  (`src/path-guard.mjs`), so that `@studio/film`, which cannot import the agent, holds a film's
  paths by the same one; `pva_inspect_media` read another film's file, and through links.
- A tool that brings the process down brings the gateway down. None is known to; a tool that
  did would have to be run apart.
- A read-only run writes a journal line too. A panel that asks for the voices each time it
  opens will show in the unit's history.
- A gateway started from its compiled `dist/` with plain Node cannot load the tools' TypeScript
  and answers `503 TOOLS_UNAVAILABLE`. `sergio gateway`, which the engine package runs, and
  `npm run dev` load it; the package's check asks for the list.
- An engine before this one reads a journal that holds a `tool-run` line as it reads any kind it
  does not know (ADR-0070).
