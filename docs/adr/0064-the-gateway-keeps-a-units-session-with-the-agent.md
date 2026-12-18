# ADR-0064: The gateway keeps a unit's session with the agent, in the unit's folder

## Status

Accepted. Implemented with this record: three routes under a unit, a record in the
unit's `journal/agent-session.jsonl`, and the `agent-session` family of
`@studio/contracts` (#188). Supersedes nothing. Builds on
[ADR-0013](0013-the-browser-connects-through-an-agent-gateway.md),
[ADR-0027](0027-the-gateway-never-produces-artifacts.md),
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) and
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md).
Amended by [ADR-0075](0075-the-gateway-drives-pi-over-its-rpc.md): the gateway
drives Pi too, and Pi is no longer the backend that cannot converse; and by
[ADR-0076](0076-the-gateway-drives-codex-over-its-app-server.md): Codex is a
third backend that converses; and by
[ADR-0078](0078-the-studio-chooses-the-agents-model-and-effort.md): the page
says the model and effort chosen and what a live session runs.

## Context

[ADR-0013](0013-the-browser-connects-through-an-agent-gateway.md) has the browser reach
the agent through the gateway, which "associates persistent Pi RPC sessions with
episodes" and "survives browser refreshes and process restarts". No client could:

- The web studio's agent bar posts to `/api/intent`. No gateway mounts it:
  `registerIntentRoutes` and `registerUiBridgeRoutes` are defined in
  `studio/gateway/src/rpc/` and registered nowhere, and a gateway answers 404 to
  `/api/intent`, `/api/ui/pending` and `/api/ui/respond`.
- Nothing of a conversation was kept. The session managers publish what the agent says
  and does on the bus's `pi` channel; a client that was not connected missed it, and
  a restart lost it. The agent's own transcript is the backend's (Pi's session files,
  Claude's) and is not the same file for both.
- Pi cannot be driven by the gateway yet (health says "Pi RPC not yet wired
  (vsg-e57.6)"); the Claude backend can (`AVG_AGENT_BACKEND=claude`). The Claude backend
  said when a tool call started, never when it ended.
- A film's units use the same triple as an episode (`film/_/_`, `film/scene/_`,
  `film/scene/shot`, [ADR-0050](0050-a-film-is-produced-at-three-levels.md)), but what
  the agent was told named every unit "episode".

## Decision

**A session with the agent belongs to a unit, named by the triple the other routes
use, one session per unit. The gateway keeps its record: an append-only file in the
unit's own folder, fed from what the session managers publish and from the message
route, and serves it through three routes under the unit.**

- **The record's place: `journal/agent-session.jsonl` in the unit's folder**
  (`AGENT_SESSION_PATH` in `studio/contracts/src/layout.mjs`, the one place the path is
  named). Beside the runtime's `journal/events.jsonl`, which is read by its own name:
  nothing reads every file of `journal/`, so the record needs no folder of its own. It
  stays with the unit (the shot's in the shot's folder, `<film>/scenes/<scene>/shots/<shot>/`),
  is there after a restart, and is the same whichever backend ran. The routes that list
  a unit's files leave it out, and the workspace watcher does not announce it as a
  changed file (`session-entry` does): it is not an artifact a person edits.
- **An entry is built by the gateway, closed, and one of six kinds**, each with `id`
  (a ULID, increasing along the file) and `at` (a date-time):
  `person` (`text`, `references`: units by their key or paths inside the unit, may be
  empty); `turn-start` (`origin`: `message`, `review` or `request`; `answers`, the
  person's entry, when the origin is a message); `agent` (`text`, `subagent`); `tool`
  (`name`, `toolUseId`); `tool-end` (`toolUseId`, `failed`); `turn-end` (`outcome`:
  `done`, `failed` or `stopped`; `costUsd` and `turns` when the backend gives them;
  `error` when it failed).
- **Not recorded:** a tool's input and its output (they can hold secrets and are
  large), streaming fragments, and whatever a backend sends that the gateway does not
  know: it is left out and never breaks the record. The Claude backend now publishes
  `tool_execution_end {toolUseId, isError}` from the SDK's tool results.
- **Fed in one place, whether or not a client is connected.** The message route
  records the person's entry; everything else comes from the bus (`SessionFeed`), not
  from a client's subscription. A turn's end is kept only while a turn is open, so a
  stopped turn's own result or an error after the turn does not end it twice; a
  session that closes during a turn ends it as failed.
- **What the agent says or does is evidence that a turn is open.** The count of
  waiting sends the agent gives at a turn's end cannot tell a send folded into that
  turn from one still on its way, so an `agent`, `tool` or `tool-end` entry with no
  turn open opens one, and its end is kept; the session reads `working` again from
  the agent's first word. No `turn-start` is made up: a turn no send began has an end
  and no start.
- **Order.** Appends for one unit are queued and never interleave; an id is the next
  ULID, or the one after the file's last id when the clock has not passed it. A line
  that cannot be read is left out and counted in the gateway's log, never fatal; the
  next entry starts on a line of its own.
- **Routes**, under `…/episodes/:episode/agent`, with the token as every `/api` route:
  `GET session` answers the unit (with its level), the agent, the session's state
  (`none`, `idle`, `working`), the live session or null, and a page of entries oldest
  first (`?limit=` 1 to 200, 50 by default; `?before=` for the page before, `?after=`
  for what came since; `earlier` is the id to ask `before` with, null at the start).
  `POST messages` takes `{text, references?}`, records the person's entry, then hands
  the turn to the unit's session (made if there is none) and answers 202 with the
  entry. `POST stop` interrupts the turn in progress and answers whether there was
  one; the turn ends on the record as `stopped`. A unit that is not there is 404
  `UNIT_NOT_FOUND` on all three; a query or body the schema refuses is 400
  `BAD_REQUEST`, and nothing is recorded.
- **A message is never recorded as said and silently lost.** When the hand-over fails
  after the person's entry is written, a `turn-end` with `outcome: "failed"` and the
  reason is recorded after it, and the answer is 502 with both entries
  (`handedOver: false`): the gateway took the message, the agent did not.
- **A backend that cannot converse says so.** `AgentSessionManager.unavailable` is the
  reason, or null; Pi's is health's. The read still answers (`state: "none"` and what
  the record holds); a message and a stop are 503 `AGENT_NOT_WIRED`, and no process is
  started to find out.
- **What the agent is told** names the unit in the domain's words (`episode c/s/e`,
  `film f`, `scene f/s`, `shot f/s/h`) and lists what the message refers to, a path
  also as it is from the library, where the agent works. The review turn is unchanged.
- **Events.** Each entry, once written, is published on the `pi` channel as
  `session-entry`, with the unit's key as `episodeSlug` and `{entry}` as data. The
  entry's schema is the contracts' `AgentEntry`; the stream's envelope has none yet
  (#183).
- **The answers, bodies and refusals are the `agent-session` family** of
  `@studio/contracts` ([ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)),
  a new minor of the contracts.

## How it meets the earlier records

- **[ADR-0013](0013-the-browser-connects-through-an-agent-gateway.md), "survives
  browser refreshes and process restarts".** A client that refreshes reads the record
  and catches up with `?after=`; a gateway that restarts reads the same file, with the
  state `none` until a session is made again. The record is what a person reads; it is
  not handed back to the agent, whose own conversation is the backend's to resume.
- **[ADR-0027](0027-the-gateway-never-produces-artifacts.md), "the gateway never
  produces artifacts".** The record is not an editorial artifact: it is what a person
  and the agent said and did, appended as the stage journal is, read by no stage, and
  left out of the routes that list a unit's files. The gateway still writes nothing a
  pipeline produces.

## Consequences

- **The web studio's bar still posts to `/api/intent`**, which is not mounted; it can
  move to these routes. The intent router and the UI bridge stay as they are, unmounted.
- **Pending decisions and approvals are another mechanism** (stages, gates, the
  budget) and are not entries.
- **The record travels with a channel's repository.** A channel's `.gitattributes`
  merges `**/journal/*.jsonl` by union, which covers this file. A union of two copies
  can leave ids out of order, and the pages assume they increase along the file: two
  people's records of one unit merged that way may page wrongly. Not handled here.
- **One gateway writes a library's records.** Another process that appends is noticed
  (the file's size changed) and its last line respected, but nothing locks the file.
- **The routes' refusals have a schema of their own** (`AgentSessionError`), the
  `{error, message, correlationId, details?}` every gateway error has today; #186,
  about the gateway's errors as a whole, may take it over. A record that cannot be
  written is the gateway's `INTERNAL` 500.
- **A stop is answered before the stopped turn's end is on the record:** the end is
  recorded when the interrupted turn's own result comes, and published then.
- **Between a turn's end and the agent's first word of the next, the state reads
  `idle` and a stop stops nothing,** when the next send was on its way as the turn
  ended: nothing the agent says can show the turn before it has begun.

## Not chosen

- **The backend's own transcript as the record.** It is not the same file for Pi and
  Claude, it holds what the record leaves out, and it is not in the unit's folder.
- **A folder of its own in the unit** (`agent/`). Nothing reads every file of
  `journal/`, so a new folder would only add a name to the layout.
- **Recording from a client's subscription to the stream.** The record would then
  depend on a client being connected, which is what it is for not to.
- **202 for a hand-over that failed.** The answer would say the message went to the
  agent when it did not; a client reading only the status would show it as sent.
