// ---------------------------------------------------------------------------
// A unit's session with the agent (#188, ADR-0064)
// ---------------------------------------------------------------------------
// Three routes under a unit — an episode, or a film's unit with `_` for the
// level itself — through which a client reads what was said and done, sends
// the agent a message, and stops the turn in progress:
//
//   GET  …/episodes/:episode/agent/session   ?limit=&before=|after=
//   POST …/episodes/:episode/agent/messages  { text, references? }
//   POST …/episodes/:episode/agent/stop
//
// Their answers are the schemas of @studio/contracts' agent-session family.
// A page is oldest first. Asked with `before` (or nothing), it holds the
// `limit` entries just before that id (or the latest), and `earlier` says
// where to ask for the page before it. Asked with `after`, it holds the
// oldest `limit` entries after that id: a page that comes full may not be
// all, and a client asks again after its last entry until one comes short.
// A message is recorded before it is handed to the agent, so it is kept even
// when the hand-over fails; that failure is recorded after it, as a failed
// turn-end that `answers` the message: it ends no turn, not even one in
// progress. What the agent then says and does reaches the record from the bus
// (SessionFeed), not from here.
//
// The agent may be one the gateway cannot converse with (Pi, until its RPC is
// wired): the page says so in `agent.unavailable`, the record is still read,
// and a message or a stop is refused with AGENT_NOT_WIRED and that sentence,
// before any session is made.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { PAGE_LIMIT, validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import { unitLevel } from "@studio/contracts/src/layout.mjs";
import type {
  AgentMessage,
  AgentMessageAnswer,
  AgentSessionErrorCode,
  AgentSessionPage,
  AgentSessionQuery,
  AgentStopAnswer,
  SessionState,
  UnitLevel,
} from "../contracts/types.js";
import type { AgentSessionManager } from "../rpc/agent-sessions.js";
import { isName, unitFolder, unitKeyOf, type SessionRecord, type UnitRef } from "../agent/session-record.js";
import { refuse as refuseInOneShape, withoutPlaces } from "../errors/index.js";
import { workStarts } from "../requests/keys.js";
import { agentRun } from "./agent-run.js";

export interface AgentSessionRouteOptions {
  /** The library the gateway serves. */
  root: string;
  manager: AgentSessionManager;
  record: SessionRecord;
}

const PREFIX = "/api/channels/:channel/series/:series/episodes/:episode/agent";

type UnitParams = { channel: string; series: string; episode: string };

function refuse(reply: FastifyReply, status: number, error: AgentSessionErrorCode, message: string, details?: Record<string, unknown>) {
  return refuseInOneShape(reply, status, error, message, details);
}

const problems = (found: Array<{ path: string; message: string }>) =>
  ({ problems: found.map(({ path, message }) => ({ path, message })) });

/** The unit the route names, or the refusal already sent. */
function unitOf(root: string, params: UnitParams, reply: FastifyReply): { ref: UnitRef; key: string } | null {
  const ref = { channel: params.channel, series: params.series, episode: params.episode };
  if (![ref.channel, ref.series, ref.episode].every(isName)) {
    refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    return null;
  }
  if (!unitFolder(root, ref)) {
    refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    return null;
  }
  return { ref, key: unitKeyOf(ref) };
}

/** The query as the schema reads it: `limit` a number when it is written as one. */
function queryOf(raw: Record<string, unknown>): Record<string, unknown> {
  const query: Record<string, unknown> = { ...raw };
  if (typeof query.limit === "string" && /^[0-9]+$/.test(query.limit)) query.limit = Number(query.limit);
  return query;
}

export function registerAgentSessionRoutes(app: FastifyInstance, options: AgentSessionRouteOptions): void {
  const { root, manager, record } = options;
  // Whether the agent takes messages is known before anything is written:
  // the page says it in the words the two refusals give (#213). Asked at
  // each read: Pi's manager knows it once it has chosen its Pi.
  // The model and effort the studio chose are said beside it (ADR-0078).
  const agentOf = () => ({ ...agentRun(manager), unavailable: withoutPlaces(manager.unavailable, [root]) });

  app.get<{ Params: UnitParams; Querystring: Record<string, unknown> }>(`${PREFIX}/session`, {
    schema: { description: "A unit's session with the agent: its state and a page of what was said and done, oldest first.", tags: ["agent"] } as never,
  }, async (request, reply) => {
    const unit = unitOf(root, request.params, reply);
    if (!unit) return reply;
    const query = queryOf(request.query ?? {});
    const found = validateAgentSession("AgentSessionQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    const { limit = PAGE_LIMIT.default, before, after } = query as AgentSessionQuery;

    // The state is taken before the entries: what ended the turn was asked
    // to be written before the session read idle, and a read waits for what
    // was asked before it. Taken after, a turn could end between the two and
    // the page say idle without the turn's end.
    const live = manager.unavailable === null ? manager.peek(unit.key) : null;
    const page = await record.read(unit.ref, { limit, ...(before ? { before } : {}), ...(after ? { after } : {}) });
    const state: SessionState = live === null ? "none" : live.working ? "working" : "idle";
    const answer: AgentSessionPage = {
      unit: { ...unit.ref, level: unitLevel(root, unit.ref) as UnitLevel },
      agent: agentOf(),
      state,
      session: live === null ? null : {
        sessionId: live.identity.sessionId,
        createdAt: live.identity.createdAt,
        lastActiveAt: live.identity.lastActiveAt,
        // What it runs, as it said it, and whether it runs the present choice (ADR-0078).
        ...(live.runs ? { runs: live.runs } : {}),
      },
      entries: page.entries,
      earlier: page.earlier,
    };
    return answer;
  });

  app.post<{ Params: UnitParams; Body: unknown }>(`${PREFIX}/messages`, {
    schema: { description: "Send the agent a message about the unit: it is recorded, then handed to the unit's session.", tags: ["agent"] } as never,
  }, async (request, reply) => {
    const unit = unitOf(root, request.params, reply);
    if (!unit) return reply;
    if (manager.unavailable !== null) return refuse(reply, 503, "AGENT_NOT_WIRED", manager.unavailable);
    const found = validateAgentSession("AgentMessage", request.body ?? null);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "A message is non-blank text, with references inside the unit.", problems(found));
    const { text, references = [] } = request.body as AgentMessage;

    const entry = await record.append(unit.ref, { kind: "person" as const, text, references }, (id) => workStarts(request, { what: "message", id }));
    try {
      const session = await manager.session(unit.key);
      await session.request("pva_steer", { guidance: text, references, answers: entry.id });
    } catch (err) {
      const reason = withoutPlaces(err instanceof Error ? err.message : String(err), [root]);
      // It names the message it is about, so that no reader takes it for the
      // end of a turn in progress (#217). A send that threw was not counted
      // by the session (Claude's throws before it starts a turn), so the
      // feed has no turn of it to close, and this goes past the feed.
      const failure = await record.append(unit.ref, { kind: "turn-end" as const, outcome: "failed" as const, answers: entry.id, error: `${manager.label} did not take the message: ${reason}` });
      const answer: AgentMessageAnswer = { entry, handedOver: false, failure };
      return reply.status(502).send(answer);
    }
    // The turn's start is on the record before the answer is sent.
    await record.flush(unit.ref);
    const answer: AgentMessageAnswer = { entry, handedOver: true };
    return reply.status(202).send(answer);
  });

  app.post<{ Params: UnitParams }>(`${PREFIX}/stop`, {
    schema: { description: "Stop the turn the unit's session is working on, if it is working on one.", tags: ["agent"] } as never,
  }, async (request, reply) => {
    const unit = unitOf(root, request.params, reply);
    if (!unit) return reply;
    if (manager.unavailable !== null) return refuse(reply, 503, "AGENT_NOT_WIRED", manager.unavailable);
    const live = manager.peek(unit.key);
    const session = live?.working ? manager.get(unit.key) : null;
    let stopped = false;
    if (session) {
      const result = (await session.request("pva_cancel", {})) as { stopped?: unknown } | null;
      stopped = typeof result?.stopped === "boolean" ? result.stopped : true;
    }
    const answer: AgentStopAnswer = { stopped };
    return answer;
  });
}
