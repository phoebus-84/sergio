# ADR-0078: The studio chooses the agent's model and effort, and a person reads what runs

## Status

Proposed; accepted when the change that implements it (#269, #270) is merged.
Amends [ADR-0064](0064-the-gateway-keeps-a-units-session-with-the-agent.md)
(a unit's session page says what its live session runs),
[ADR-0075](0075-the-gateway-drives-pi-over-its-rpc.md) (a Pi session starts
with the model and level chosen) and
[ADR-0076](0076-the-gateway-drives-codex-over-its-app-server.md) (a Codex
turn carries the model and level chosen). Builds on
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md).

## Context

The gateway's agent ran the model `AVG_CLAUDE_MODEL` named, or its backend's
default, at its backend's default effort. Nothing told a person which, and
changing either meant restarting the gateway with another environment.
Pi and Codex had no setting at all.

Each backend can say what it runs and what it offers, without a turn:

- The Claude Agent SDK (0.3.300) takes `model` and `effort` when a query
  starts, and between turns `Query.setModel` and
  `Query.applyFlagSettings({ effortLevel })` (null: the model's default).
  `Query.supportedModels()` lists the models, each with
  `supportedEffortLevels`. A query's `init` message names its model, and its
  effort only where the host publishes it; each assistant message names the
  model that wrote it.
- Pi's RPC (0.84.2) has `get_state` (`model`, `thinkingLevel`) and
  `get_available_models` (each with `reasoning` and `thinkingLevelMap`); its
  `set_model` and `set_thinking_level` also write them as the defaults in
  the operator's Pi settings. Its command line takes `--model` and
  `--thinking` for one process.
- Codex's app-server (0.179.0) answers `model/list` without a login, each
  model with `supportedReasoningEfforts` and `defaultReasoningEffort`.
  `thread/start` and `thread/resume` take a `model`, not an effort, and
  answer the `model` and `reasoningEffort` the thread runs; `turn/start`
  takes `model` and `effort` "for this turn and subsequent turns";
  `thread/settings/updated` and `model/rerouted` say a change.

## Decision

- **The choice is the studio's: one per gateway and backend.** A model id and
  an effort level, each optional (null: the default). Not per unit, channel
  or film: a choice per unit can come later, beside this one, and is not
  built.
- **Only the operator chooses.** `PUT /api/agent/choice` takes the operator
  key, as a decision and the release of a reservation do; with the gateway's
  token, which the agent holds, it is refused `403 OPERATOR_REQUIRED` and
  nothing changes. What a model and an effort cost is the person's to
  decide, and an agent that could raise its own would decide it. The list
  of what the agent can run is read with either credential. Opening the
  choice to the agent later would break no client; closing it later would.
- **The gateway keeps it, in its own state.** `agent-choice.json`, beside the
  operator key (another path with the gateway's `agentChoiceFile`, refused
  inside a library), `{ "choices": { "<backend>": { model, effort } } }`,
  written whole to a temporary file and renamed, mode 0600, read at start
  and held to the schema a write is held to: a choice that does not hold is
  nothing chosen, said once on the gateway's log with the file's path and
  the fields' names. Its place is judged by its entry, not by where a link
  there leads. It holds no key and is never in a library. `AVG_CLAUDE_MODEL` stays Claude's
  default model, the one a cleared choice runs.
- **When it takes hold.** A session started after a change runs it. A live
  session takes it at its next turn where the protocol lets the gateway give
  it without a turn of its own, never during one; else at its unit's next
  session. `takesHold` says which: `next-turn` for Claude (`setModel` and
  `applyFlagSettings`, given before the next turn is handed over) and Codex
  (on the next `turn/start`; a steer into a running turn carries none);
  `next-session` for Pi, because its live commands would rewrite the
  operator's Pi settings, so a Pi session is started with `--model` and
  `--thinking`. A live session that cannot take it says `next-session` for
  itself, never `held`: Claude refuses `setModel` or `applyFlagSettings`, or
  does not answer within 10 s; Codex cannot give back what a cleared part
  was before (a thread started with a chosen model answers that model, not
  its own, so a clear of it waits for the next session). A message waiting
  behind a change that fails or does not answer goes to the session as it
  is.
- **Read.** `GET /` and a unit's session page name the agent's `choice`, its
  `defaultModel` (`AVG_CLAUDE_MODEL` for Claude; null where the backend
  chooses) and `takesHold`. The page's live `session.runs` says the model and
  level the session runs, as its backend last said them (null when it has
  not), and `choice`: `held`, or when the latest choice will take hold.
- **What it can run.** `GET /api/agent/models` lists the models and, for
  each, whether it takes an effort and which levels, from the backend
  itself, kept ten minutes (a failure ten seconds). No answer starts a billed
  turn. Claude: a live session's `supportedModels()`, else a query started
  without a message, with no tool allowed, no MCP server and no session kept, closed
  once it has answered. Pi: a Pi started for the question with nothing
  loaded and `--offline`, asked `get_state` and `get_available_models`;
  never a live session, which may run the choice rather than Pi's default.
  Codex: a live session's `model/list`, else an app-server started for it,
  asked `initialize` and `model/list` and no thread. When none can answer,
  `known: false` with the reason. Every question is bounded: a live Claude
  session's 10 s, a query started for it 30 s; a stopping gateway leaves
  the question.
- **Write.** `PUT /api/agent/choice` with `{ model, effort }` sets or clears
  it. When the list is known, a model the backend does not offer is refused
  `422 MODEL_NOT_OFFERED`, a level the model (chosen, else the default) does
  not take `422 EFFORT_NOT_OFFERED`, each with a sentence that names what is
  offered. A clear asks for no list. A choice waits for the list at most 20
  s. When the list is not known by then the choice is kept, `checked: false`,
  with why in `unchecked`; the backend refuses it at the session's start or
  next turn, and the session says so as `pi-stderr`. A level that cannot be
  held to a model the list names is kept the same way. A backend whose model
  cannot be chosen answers `503 AGENT_NOT_CHOOSABLE`.
- **The answers are schemas,** in `gateway-info.schema.json`
  (`AgentModels`, `AgentChoiceBody`, `AgentChoiceAnswer`, `AgentChoiceError`,
  and `AgentRun`'s new fields) and `agent-session.schema.json`
  (`SessionRuns`). They add fields and routes and change none: additive for a
  client that ignores fields it does not know. `AgentRun` and `LiveSession`
  were closed (`additionalProperties: false`), so a client generated before
  this that validates strictly refuses the new answers and must be
  generated again, as after #259.

## What Pi and Codex do not give

- Pi: a live change without writing the operator's settings, so a choice
  waits for the unit's next session. A Pi with no provider's key lists no
  model (the installed 0.84.2, asked offline in a fresh home, answers an
  empty list), and then every model is refused.
- Codex: an effort at a thread's start (only per turn), and a way to give a
  turn "no override": a cleared choice gives back the model and level the
  thread started with, or the model's default level from `model/list`. A
  thread started with a chosen model never says its own, so a clear of
  that model takes hold at the unit's next session.
- Neither names a default model the gateway could set; `defaultModel` is null
  for both, and their list's `isDefault` says which one runs.

## Not verified without a real, billed turn

The tests drive the scripted Claude `query()`, Pi and app-server. Not seen:

- that a query started without a message answers `supportedModels()` with no
  login and no cost, and that `setModel` and `applyFlagSettings` between turns
  take hold at the next turn;
- whether Claude Code's `init` says `effort` (when it does not, `runs.effort`
  is null);
- whether Codex sends `thread/settings/updated` after a `turn/start` with an
  override, and keeps a thread's model and effort across `thread/resume`;
- that Pi's `--model` and `--thinking` do not write its settings.

## Consequences

- A person changes the model and effort from a client, without a restart,
  and reads what a live session runs.
- A new backend gives the gateway a `RunChoiceKeeper` (its list, when a
  choice takes hold) to be choosable; without one, its routes answer 503.
- A choice per unit, when wanted, is a new record beside this one; the
  studio's choice stays its default.
