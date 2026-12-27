# ADR-0075: The gateway drives Pi over Pi's own RPC, and says the agent's session in one vocabulary for either backend

## Status

Proposed; accepted when the change that implements it (#206) is merged. Amends
[ADR-0064](0064-the-gateway-keeps-a-units-session-with-the-agent.md) (Pi was the
backend that could not converse) and one line of
[ADR-0062](0062-the-engine-ships-as-a-package-per-system.md) (the Pi in
`node_modules` is now one the gateway may start). Builds on
[ADR-0048](0048-tools-written-once-served-to-any-harness.md) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md).
Amended by [ADR-0076](0076-the-gateway-drives-codex-over-its-app-server.md):
the vocabulary's `backend` grows by `codex`, and a turn's end may say its
tokens and that its cost is not known; and by
[ADR-0078](0078-the-studio-chooses-the-agents-model-and-effort.md): a Pi
session starts with the model and thinking level the studio chose.

## Context

The gateway starts Pi as `pi --mode rpc`, but its client wrote
`{"id", "method": "pva_steer", "params"}` and read `result` and
`error: {code, message}`. Pi's RPC (`docs/rpc.md` of
`@earendil-works/pi-coding-agent`, 0.84.2) takes `{"id", "type": "prompt",
"message", "streamingBehavior"}` and the like, answers `{"type": "response",
"command", "success", "data", "error"}` with `error` as text, and writes its
events flat, with no `data`. Pi refused every line the gateway sent
(`Unknown command: undefined`), so a unit's session refused a message and a
stop on Pi with `503 AGENT_NOT_WIRED`, and health said "Pi RPC not yet wired".

The Claude backend already published what a session does on the `pi` channel
in Pi's event names, with fields of its own choosing, and the record of a
unit's session (ADR-0064) reads those. Pi's own events of the same names carry
other fields (`toolCallId`, a whole `message`, a tool's `args` and `result`),
and were forwarded as Pi sent them.

## Decision

- **Pi is driven over its own RPC, never over a protocol of the gateway's.**
  The client writes Pi's commands and reads Pi's answers and events as
  `docs/rpc.md` says them. What the studio asks by method (`pva_steer`,
  `pva_run_pipeline`, …) becomes the words of a `prompt` in one place,
  `turnFor` (`studio/gateway/src/rpc/turns.ts`), for Pi and for Claude alike.
  A stop is `abort`; a session starts by asking `get_state`, and a Pi that
  does not answer it is given up with what it said on stderr.
- **One prompt at a time per session.** Pi reads its input lines
  concurrently, and asks whether a run is streaming before a prompt's
  asynchronous preflight: a second prompt written inside that window is
  answered `success: true`, is never run, and settles at once while the first
  runs. So a session's next prompt is written only once Pi has answered the
  one before; by then the run that one started is streaming, and the prompt
  says how it waits (`streamingBehavior`, which Pi reads only while a run
  streams): what bears on the work in progress goes into it (`steer`: a
  person's message, an answer, an edited file); new work waits for the turn to
  end (`followUp`: a production prompt, a rerun). A message waits behind a prompt Pi
  has not answered for at most the client's 30 s, then fails. A stop drops the
  prompts still waiting to be written, each answered to its sender as not
  sent, so that none runs after the person stopped.
- **A turn ends when Pi settles** (`agent_settled`): Pi has nothing left to
  do, steered and followed-up messages included, so the settle ends every send
  Pi took. A send is counted, and its start said, when Pi's answer to it is
  read, before any event Pi wrote after it. What Pi does with nothing counted
  (a turn the studio extension starts on review activity) is a turn with an
  end and no start, as under Claude. The turn ends as `agent_cancelled` when
  it was stopped or aborted, as `agent_end` with `isError` and Pi's words in
  `error` when the model's last answer was an error, and as `agent_end`
  otherwise; its cost is what its messages' usage says, its round trips its
  `turn_end`s. Pi exiting during a turn ends it as `agent_error`, with Pi's
  last line on stderr.
- **A turn is never left open while Pi is idle.** Pi may take a prompt and
  start no run (an extension's command, an `input` handler that handles it),
  and then nothing settles. After each prompt's answer the gateway asks
  `get_state`: Pi not streaming, with a send not ended, ends the turn as
  `agent_end`. Pi answers an abort once it is idle, so a stop ends a turn
  still open then as `agent_cancelled`.
- **A line from Pi is read up to 16 MiB** (`MAX_PI_LINE_BYTES`): Pi's
  `tool_execution_end` carries a tool's whole result, a picture's base64
  included. A longer line is not read; it is said on `pi-stderr` with its
  size, and the turn it fell in ends as `agent_end` with `isError` and an
  `error` that says a line was not read.
- **The gateway says the agent's session in one vocabulary, for either
  backend.** Every event of the `pi` channel is one the gateway builds:
  `agent_start`, `message_end`, `tool_execution_start`, `tool_execution_end`,
  `agent_end`, `agent_cancelled`, `agent_error`, each with
  `backend: "pi" | "claude"`. Pi's own events are read, never forwarded: a
  tool's input and output, and every streamed word, stay between the gateway
  and Pi. In `gateway-event.schema.json` the definitions are `AgentTurnStarted`,
  `AgentSaid`, `AgentToolStarted`, `AgentToolEnded`, `AgentTurnCancelled`,
  `AgentTurnEnded` and `AgentError` (they were `Claude…`); `PiEvent`, the open
  definition of what Pi sent, is gone.
- **Nobody answers an extension's dialog.** A `select`, `confirm`, `input` or
  `editor` an extension opens is refused at once (`cancelled: true`), so Pi is
  never left waiting for a person who is not there, and the refusal is said on
  the `adapter` channel as `pi-stderr`. What needs no answer (a status, a
  notice) is not answered; a notice, and an extension's error
  (`extension_error`), are said on `pi-stderr` with their level and text, so an
  extension's boot errors and warnings are not lost. A dialog an extension opens at start cannot be
  refused: Pi reads no input until its extensions have started, so it waits,
  and its session is given up when its first `get_state` goes unanswered.
- **Review activity under Pi stays the studio extension's.** It hears it on the
  gateway's stream and starts the turn; the gateway does not prompt Pi for it
  too.
- **Pi's protocol is checked against the Pi installed.** One test starts the
  installed Pi as the gateway starts it (its arguments, the studio's extension),
  offline, with an agent directory and a home of its own and no environment but
  PATH, checks its version against the least the gateway drives, and asks what
  never starts a model turn: `get_state`, a line that is not JSON, a command it
  does not have, an abort with nothing running. It sends no prompt. Every other test of the Pi
  backend drives a scripted process written from `docs/rpc.md`.
- **Where Pi is.** A `pi` in the usual install folders comes first; then the
  Pi installed with the repository, run by the gateway's own Node; then `pi`
  on PATH. `AVG_PI_COMMAND` overrides all three. Each is asked `--version`
  without holding the event loop, with a session's environment, for at most
  5 s; the one `AVG_PI_COMMAND` names is taken though it says no version.

## Consequences

- A unit's session routes work on Pi as on Claude: `agent.unavailable` is null,
  and `AGENT_NOT_WIRED` is left for a backend that cannot converse, of which
  there is none today. On Pi, health says from the start which Pi, its
  version and the sessions live, or is `down` with why no Pi can be used or
  why the last session did not start; on Claude it is what it was before.
- A client of the event stream follows the renamed definitions, reads
  `backend: "pi"` beside `"claude"`, and no longer receives Pi's raw events
  (`message_update`, `turn_end`, `queue_update`, Pi's `agent_end` with its
  messages, …). An agent's event that names no backend is no event of the
  gateway's.
- A new version of Pi is taken by its test against the installed binary and by
  the scripted process; what only a real turn shows (how a steer during a
  running turn is reported, the shape of a retried or compacted run) is read
  from Pi's code and docs, not tested, and is the first place to look when a
  turn reads wrong on Pi.
- A Pi the gateway starts is given its unit, and acts on that unit's events
  alone and never on a thread or a reply of the agent's. A Pi a person starts
  is held to neither: it hears every unit, and every thread opened, so one that
  opens a thread at each turn wakes itself without end. An answer of the
  agent's wakes neither (ADR-0080).
- A third backend (Codex) publishes the same vocabulary with its own `backend`,
  and the schema's enum grows by one.
