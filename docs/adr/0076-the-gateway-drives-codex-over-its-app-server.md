# ADR-0076: The gateway drives Codex over `codex app-server`, a third backend in the same vocabulary

## Status

Proposed; accepted when the change that implements it (#271) is merged. Amends
[ADR-0064](0064-the-gateway-keeps-a-units-session-with-the-agent.md) (a third
backend converses) and
[ADR-0075](0075-the-gateway-drives-pi-over-its-rpc.md) (the vocabulary's
`backend` grows by `codex`, and a turn's end may say its tokens and that its
cost is not known). Builds on
[ADR-0048](0048-tools-written-once-served-to-any-harness.md) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md).
Amended by [ADR-0078](0078-the-studio-chooses-the-agents-model-and-effort.md):
a turn carries the model and effort the studio chose, and the model and
effort are no longer always Codex's defaults.

## Context

The gateway ran a unit's session on Pi (over its RPC, ADR-0075) or on Claude
(the Claude Agent SDK). Sergio already reaches Codex as a plugin in a studio
folder (`sergio init`), but an operator whose agent is Codex could not converse
with Sergio through the studio.

Codex CLI 0.179.0 has three headless interfaces. `codex exec --json` (and the
TypeScript SDK, a wrapper around it) runs one turn per process: no steer, and
an interrupted turn ends with no end event. `codex mcp-server` and
`codex proto` do not exist in 0.179.0. `codex app-server` speaks JSON-RPC 2.0
(without the `"jsonrpc"` field) on stdio, one object per line, and is the only
one with several turns per process, a steer into a running turn, an interrupt
with a definite end, item-level events, and a thread to resume. Its
subcommand is labelled "[experimental]" in `--help`; the methods used here
(`initialize`, `account/read`, `skills/extraRoots/set`, `thread/start`,
`thread/resume`, `turn/start`, `turn/steer`, `turn/interrupt`) are in the set
its schema generates without `--experimental`. Its reference is the schema it
generates (`codex app-server generate-json-schema`) and its source at
`rust-v0.179.0`.

## Decision

- **One `codex app-server` per unit, one thread, driven over stdio.**
  `AVG_AGENT_BACKEND=codex` selects it. The process runs in the unit's folder;
  a session starts by `initialize` (opting out of every delta notification:
  the contract carries whole messages, ADR-0064), `initialized`,
  `account/read`, `skills/extraRoots/set`, and `thread/start` (Codex's default
  model and effort: choosing them is #269 and #270) or `thread/resume` of the
  unit's earlier thread.
- **What is shared with Pi is not copied.** The line reader (on `\n` only, on
  bytes, 16 MiB bound, a line over it said and its turn failed), the choice of
  a binary by its version (asked without holding the gateway, in a session's
  environment), and the hand-over of one message at a time that a stop empties
  (each sender told it was not sent) are one module each, used by both.
- **Which Codex.** `AVG_CODEX_COMMAND`, else `~/.local/bin`, `~/.bun/bin`,
  `/usr/local/bin`, `/opt/homebrew/bin`, then `codex` on PATH. The least
  version is 0.179.0: the one this client was written from and checked
  against, not a measured minimum. Codex is not a dependency of the repository.
- **Whose configuration.** The operator's own `CODEX_HOME`, read as it is, so
  their login works; their own configuration (MCP servers, plugins, project
  trust, `AGENTS.md` lookup) applies too. `AVG_CODEX_HOME` names another. The
  gateway writes nothing there. Sergio's tools are the `pva` server the Claude
  backend gives (`node bin/sergio mcp`, in the library), named on the command
  line: `-c mcp_servers.pva.{command,args,cwd,env_vars,default_tools_approval_mode="approve",required=true,tool_timeout_sec}`.
  Its environment is handed by name (`env_vars`), so no token reaches the
  command line. Its tools' time-out is two days, above the longest bound a
  tool keeps itself (a rented machine's day and its waits): Codex's 300 s
  default would end a render as failed while it still ran, and Codex's
  time-out must never be the one that fires. Sergio's skills are the plugin's
  folder, given with `skills/extraRoots/set`, held in memory by Codex. The
  gateway writes nothing to any configuration file; Codex itself keeps its
  threads and state in that `CODEX_HOME`, so the gateway's threads show in the
  operator's Codex history.
- **The configuration is read before a session.** The command line wins over
  `config.toml` only for what it sets: the operator's file may still turn the
  `pva` server off, turn some of its tools off (`disabled_tools`) or keep only
  some (`enabled_tools`), ask approval for one (`tools.<name>.approval_mode`),
  or give it an `env` that points it at another library. The gateway reads the
  configuration Codex runs with (`config/read`, in the stable API) when it asks
  the login, and at each session's start in the unit's folder; when the `pva`
  server is not what it gave, Codex is unavailable, saying what and in which
  file, and asked again until it no longer is.
- **Unattended and confined.** `approvalPolicy: "never"`; a permission profile
  of the gateway's own, given on the command line (`default_permissions`), over
  Codex's `:workspace`: the unit's folder can be written, but for the engine's
  own in it, which are read (`.locks/`, `.cut/`, and the caches of its renders,
  [ADR-0117](0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own.md)),
  and there is no network. Those are the unit's own: on a film, or on a scene,
  the same folders of the scenes and shots within it can be written by Codex's
  own editor and shell. No request gives a sandbox, which would win over it; a
  thread from before it is held by it once resumed. The gateway makes those
  folders before each turn, since Codex holds one that is not there by a file at
  its name while a command runs. What is confined is the
  model's own shell commands and file edits; they may still write in `/tmp`
  and `$TMPDIR`, which the sandbox leaves writable. Sergio's tools, and the
  operator's own MCP servers, run outside the sandbox, with the network, as
  MCP servers do, approved by `default_tools_approval_mode`:
  under `never`, a tool without annotations would otherwise be denied. A
  request of Codex's that asks a person something is refused at once and said
  on `pi-stderr`: a command's or a file change's approval is declined, an MCP
  elicitation declined, anything else answered with an error. Nothing waits.
- **Turns.** A message starts a turn (`turn/start`); one sent while a turn runs
  goes into it (`turn/steer` with the turn's id). New work (a production
  prompt, a rerun: Pi's follow-ups) is held by the gateway and started as a
  turn of its own at `turn/completed`; the stable API has no queue (the
  `thread/queue/*` methods are experimental). A steer Codex refuses (its turn
  ended before the gateway read the end) goes again as `turn/start`, so the
  message is not lost. The answer to `turn/start` and the turn's own
  notifications may come in any order: a turn is known by its id from
  whichever comes first, its send counted, and its start said, once, before
  its end; an ended turn is never reopened by what comes after it, and the end
  of another turn than the one in progress ends nothing. A stop is
  `turn/interrupt`: the turn ends as `agent_cancelled` only on
  `turn/completed` with status `interrupted`; a stop asked while a
  `turn/start` is on its way waits, within its time, for that turn's id and
  interrupts it; a refused or unanswered interrupt fails the stop and leaves
  the turn working. A stop drops what is held, and what waits to be handed
  over, each sender told it was not sent. Review activity starts a turn, as
  under Claude: the gateway hears it.
- **Events.** `item/completed` of an `agentMessage` is `message_end`
  (`subagent` when its thread is not the unit's); `item/started` and
  `item/completed` of a tool item (`mcpToolCall` by its tool's name,
  `commandExecution` as `shell`, `fileChange` as `apply_patch`, …) are
  `tool_execution_start` and `tool_execution_end`; `turn/completed` is
  `agent_end` (`completed`; `failed` with Codex's words) or `agent_cancelled`;
  the process exiting during a turn is `agent_error` with what it said last on
  stderr. Codex's own messages are read, never forwarded.
- **Cost is not known, and the contract says so.** Codex reports tokens, never
  money. `costUsd` stays required and is 0 under Codex; `agent_end` and
  `agent_cancelled` add, optional, `costKnown: false` (the schema then holds
  `costUsd` at 0 and `turnCostUsd` absent) and `tokens`: the turn's (the
  thread's total at its end less at its start) and the session's (the
  thread's). The record of a unit's session keeps no cost for such a turn.
  `turns` counts the token-usage reports during the turn whose total grew: one
  per model response, as Codex's source sends them. `queued` is 0. No existing
  field changes meaning or becomes nullable.
- **Before any turn.** Health says which Codex and its version, `unknown`
  while choosing or asking, `down` with the reason. A Codex not logged in
  (`account/read`: no account, `requiresOpenaiAuth: true`) is said, with
  `codex login`, as the page's `agent.unavailable`, the 503 and health's
  detail; it is asked in an app-server that starts no thread, and asked again,
  at most every 10 s, while the page is read.
- **Identity.** The thread id is the agent's own id (`codexThreadId`), kept per
  unit in memory, as Claude's session ids are: it does not outlive the
  gateway. A session that starts again for a unit resumes its thread
  (`thread/resume`), or starts a new one when Codex refuses.

## What Codex does not give

- A turn's cost in money. Only tokens (`thread/tokenUsage/updated`).
- A stable queue for after the turn: the gateway holds follow-ups itself.
- A count of round trips matching `turns`: the count above is the nearest.

## Not verified without a real, billed turn

The scripted app-server the tests drive is written from the schema and the
source; one test starts an installed Codex with the gateway's arguments for a
handshake and read-only listings, with fresh homes and no login. What only a
real turn would show was not seen:

- whether `turn/start` on an active thread reports "steered" in a way a client
  can tell apart from "started" (the gateway steers with `turn/steer`);
- the order of `item/completed`, `thread/tokenUsage/updated` and
  `turn/completed`, and whether usage always comes before the turn's end;
- that `turn/interrupt` during a long `pva_*` call ends the turn promptly, and
  what that call's item says then;
- that `default_tools_approval_mode = "approve"` with `approvalPolicy:
  "never"` lets every `pva_*` call run, and that no other request (a sandbox
  escalation, an elicitation) is raised in practice;
- the order in which Codex writes its answer to `turn/start`, `turn/started`
  and `turn/completed` (the gateway holds in any order);
- that a tool call longer than 300 s runs to its end under the
  `tool_timeout_sec` given (Codex reads it back through `config/read`);
- whether `thread/start.config` takes `mcp_servers` per thread (the command
  line is used instead);
- `thread/resume` after a session ended: whether an unfinished turn's replay is
  complete, and the thread's model and effort are kept;
- whether a sub-agent's notifications reach the parent's connection, and with
  which `threadId`;
- a ChatGPT login under an operator's `CODEX_HOME` used by a process the
  gateway starts (a keyring-stored login tied to its path);
- the size of an `mcpToolCall` item's line when a tool answers with a picture.

## Consequences

- A unit's session routes work on Codex as on Pi and Claude; a client reads
  `backend: "codex"` beside the others in the event stream, the page and
  `GET /`, and reads an absent `costKnown` as true.
- An operator's Codex configuration applies to the gateway's sessions, but
  for what would undo the `pva` server, which makes Codex unavailable: their
  other MCP servers load beside it (with the network, outside the sandbox),
  and Codex reads the `AGENTS.md` files above the unit's folder up to its
  project root, so a library kept inside a checkout hands it that checkout's.
  Neither was seen in a real turn.
- The gateway's threads are kept by Codex in the operator's `CODEX_HOME` and
  show in their Codex history.
- A new version of Codex is taken by its test against an installed binary and
  by the scripted app-server; what only a real turn shows (the list above) is
  the first place to look when a turn reads wrong on Codex.
