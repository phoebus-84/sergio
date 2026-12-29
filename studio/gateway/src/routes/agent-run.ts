// ---------------------------------------------------------------------------
// The agent's model and effort: what it can run, and the studio's choice
// (#269, #270, ADR-0078)
// ---------------------------------------------------------------------------
//
//   GET /api/agent/models   what the agent can run, from its backend
//   PUT /api/agent/choice   { model, effort }: the studio's choice, null clears a part
//
// The choice is one per gateway and backend, kept beside the gateway's own
// files (RunChoiceFile), never in the library. Sessions started after a
// change run it; a live one takes it at its next turn, or its unit's next
// session, as `takesHold` says. A model the backend says it cannot run, or a
// level the model does not take, is refused 422 when the list is known; when
// it is not, or is not said within a bounded while, the choice is kept
// unchecked and the answer says why; a clear asks for no list. Neither
// route starts a turn. Their answers are gateway-info.schema.json's.
//
// Anyone the gateway knows may read the list; only the operator chooses.
// The agent holds the gateway's token, and what its model and effort cost
// is the person's to decide, as freeing budget is (routes/budget.ts).
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { refuse as refuseInOneShape, withoutPlaces } from "../errors/index.js";
import { validateGatewayInfo } from "@studio/contracts/src/gateway-info.mjs";
import type { AgentChoiceAnswer, AgentChoiceErrorCode, AgentRun } from "@studio/contracts/bindings/ts/gateway-info.ts";
import type { AgentSessionManager } from "../rpc/agent-sessions.js";
import { checkChoice, type RunChoice, type RunChoiceFile } from "../rpc/run-choice.js";

export interface AgentRunRouteOptions {
  manager: AgentSessionManager | undefined;
  /** Where the choice is kept. */
  file: RunChoiceFile;
}

/** A refusal of these routes, AgentChoiceError: the gateway's one error, with the request's correlation id (ADR-0079). */
function refuse(reply: FastifyReply, status: number, error: AgentChoiceErrorCode, message: string, details?: Record<string, unknown>) {
  return refuseInOneShape(reply, status, error, message, details);
}

/** The agent as GET / and a unit's page name it: with the choice, when its model can be chosen. */
export function agentRun(manager: AgentSessionManager): AgentRun {
  const keeper = manager.runChoice;
  return {
    backend: manager.backend,
    label: manager.label,
    ...(keeper ? { choice: keeper.choice, defaultModel: keeper.defaultModel, takesHold: keeper.takesHold } : {}),
  };
}

/** Why the agent's model cannot be chosen here, or null when it can. */
function notChoosable(manager: AgentSessionManager | undefined): string | null {
  if (!manager) return "The gateway runs no agent.";
  if (!manager.runChoice) return `The model of ${manager.label} cannot be chosen through the gateway.`;
  return null;
}

export function registerAgentRunRoutes(app: FastifyInstance, { manager, file }: AgentRunRouteOptions): void {
  app.get("/api/agent/models", {
    schema: { description: "What the agent can run: each model, whether it takes an effort and which levels, from the agent's backend (AgentModels in gateway-info.schema.json). Starts no turn.", tags: ["agent"] } as never,
  }, async (_request, reply) => {
    const why = notChoosable(manager);
    if (why) return refuse(reply, 503, "AGENT_NOT_CHOOSABLE", why);
    // A person who logged in reads this to be told: an agent that could not take a message is asked that again too.
    const [listed] = await Promise.all([manager!.runChoice!.models(), manager!.askAgain?.()]);
    // When they are not known, the agent's own words say why, and may name where it is.
    return withoutPlaces(listed, []);
  });

  app.put<{ Body: unknown }>("/api/agent/choice", {
    schema: { description: "Choose the agent's model and effort, or clear them (null), operator only: kept by the gateway, run by the sessions started from now, and by a live one as `takesHold` says (AgentChoiceAnswer in gateway-info.schema.json).", tags: ["agent"] } as never,
  }, async (request, reply) => {
    if (request.principal !== "operator") {
      return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator chooses the agent's model and effort: send the operator key, not the gateway's token. Nothing was changed.");
    }
    const why = notChoosable(manager);
    if (why) return refuse(reply, 503, "AGENT_NOT_CHOOSABLE", why);
    const found = validateGatewayInfo("AgentChoiceBody", request.body ?? null);
    if (found.length > 0) {
      return refuse(reply, 400, "BAD_REQUEST", "A choice is { model, effort }: each a name without blanks, or null for the default.", { problems: found.map(({ path, message }) => ({ path, message })) });
    }
    const choice = request.body as RunChoice;
    const keeper = manager!.runChoice!;
    // A clear needs no list; a choice waits for it a bounded while (LIST_WAIT_MS), then is kept unchecked.
    const clears = choice.model === null && choice.effort === null;
    const list = clears ? null : await keeper.modelsWithin();
    let unchecked: string | null = clears || list?.known
      ? null
      : list
        ? `${manager!.label}'s models could not be asked: ${list.reason}`
        : `${manager!.label} did not say its models within ${keeper.listWaitMs / 1000} s.`;
    if (list?.known) {
      const held = checkChoice(manager!.label, choice, list.models, keeper.defaultModel);
      if (held && "error" in held) return refuse(reply, 422, held.error, held.message);
      if (held) unchecked = held.unchecked;
    }
    file.write(manager!.backend, choice);
    keeper.choose(choice);
    const answer: AgentChoiceAnswer = {
      backend: manager!.backend,
      choice: keeper.choice,
      defaultModel: keeper.defaultModel,
      takesHold: keeper.takesHold,
      checked: unchecked === null,
      ...(unchecked !== null ? { unchecked: withoutPlaces(unchecked, []) } : {}),
    };
    return answer;
  });
}
