// ---------------------------------------------------------------------------
// The operator runs one of the agent's tools (ADR-0085)
// ---------------------------------------------------------------------------
//
//   GET    /api/tools                  the tools a person may run
//   POST   {unit}/tool-runs            { tool, params? }: 202, or 200 for a read-only tool
//   GET    {unit}/tool-runs            the unit's runs, latest first
//   GET    {unit}/tool-runs/:run       one
//   DELETE {unit}/tool-runs/:run       ask it to stop
//
// `{unit}` is /api/channels/:channel/series/:series/episodes/:episode, an
// episode or a film's unit with `_` for a level itself, as every route a
// film's unit shares with an episode spells it. The unit is the address's:
// the parameters that name it are filled from there.
//
// Only the operator runs and stops: the agent calls its tools itself, and a
// run is a person's to answer for. Either credential reads. Which tools, what
// they take and what they do is the agent's workspace's to say
// (studio/agent/mcp/operator-tools.ts); the runs are tools/tool-runs.ts's.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import { validateToolRuns } from "@studio/contracts/src/tool-runs.mjs";
import { severalOf } from "@studio/agent/mcp/made-assets.mjs";
import type { OperatorTools } from "@studio/agent/mcp/operator.mjs";
import type { RunnableTools, ToolRunAnswer, ToolRunErrorCode, ToolRunRequest, ToolRuns as ToolRunsAnswer } from "../contracts/types.js";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { refuse as refuseInOneShape } from "../errors/index.js";
import { originOf } from "../journal/edits.js";
import { workStarts } from "../requests/keys.js";
import { refusedBeside, unitsOf } from "../tools/at-once.js";
import { newRunId, type ToolRuns } from "../tools/tool-runs.js";

export interface ToolRunRouteOptions {
  /** The library the gateway serves. */
  root: string;
  runs: ToolRuns;
}

const RUNS = "/api/channels/:channel/series/:series/episodes/:episode/tool-runs";

type UnitParams = { channel: string; series: string; episode: string };

function refuse(reply: FastifyReply, status: number, error: ToolRunErrorCode, message: string, details?: Record<string, unknown>, options?: { retryable?: boolean }) {
  return refuseInOneShape(reply, status, error, message, details, options);
}

/** The unit the route names, or null with the refusal sent. */
function unitOf(root: string, params: UnitParams, reply: FastifyReply): UnitRef | null {
  const ref = { channel: params.channel, series: params.series, episode: params.episode };
  if (![ref.channel, ref.series, ref.episode].every(isName)) {
    refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    return null;
  }
  if (!unitFolder(root, ref)) {
    refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    return null;
  }
  return ref;
}

export function registerToolRunRoutes(app: FastifyInstance, { root, runs }: ToolRunRouteOptions): void {
  /** The tools, or null with the refusal sent: the log says why, which may name the machine's paths. */
  const toolsFor = async (reply: FastifyReply): Promise<OperatorTools | null> => {
    const stopping = () => {
      refuse(reply, 503, "GATEWAY_NOT_READY", "The gateway is stopping.");
      return null;
    };
    if (runs.closed) return stopping();
    try {
      const tools = await runs.tools();
      return runs.closed ? stopping() : tools;
    } catch (err) {
      reply.log.error({ err }, "the operator's tools could not be loaded");
      refuse(reply, 503, "TOOLS_UNAVAILABLE", "The engine's tools could not be loaded: see the gateway's log.");
      return null;
    }
  };

  app.get("/api/tools", {
    schema: { description: "The tools a person may run on a unit, each with its parameters as JSON Schema: RunnableTools in tool-runs.schema.json.", tags: ["tools"] } as never,
  }, async (_request, reply) => {
    const tools = await toolsFor(reply);
    if (!tools) return reply;
    const answer: RunnableTools = { tools: tools.list().map(({ episodeOnly, filmOrEpisode, opaque: _opaque, idsAlone: _idsAlone, asksOfAnother: _asksOfAnother, ...tool }) => ({ ...tool, units: unitsOf({ episodeOnly, filmOrEpisode, parameters: tool.parameters }), several: severalOf(tool.name) })) };
    return answer;
  });

  app.post<{ Params: UnitParams; Body: unknown }>(RUNS, {
    schema: { description: "Run a tool on the unit, operator only: { tool, params? } (ToolRunRequest in tool-runs.schema.json). Answers 202 with the run at once, its progress and its end on the event stream (tool-run.*) and at …/tool-runs/:run; a read-only tool is answered 200 once it has ended. 409 TOOL_RUNNING while a run on the unit makes the same asset, whatever its tool; 409 TOO_MANY_RUNS while 4 runs of it do for others.", tags: ["tools"] } as never,
  }, async (request, reply) => {
    if (request.principal !== "operator") {
      return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator runs a tool here: send the operator key, not the gateway's token. The agent calls its tools itself.");
    }
    const ref = unitOf(root, request.params, reply);
    if (!ref) return reply;
    const found = validateToolRuns("ToolRunRequest", request.body ?? null);
    if (found.length > 0) {
      return refuse(reply, 400, "BAD_REQUEST", "A run is { tool, params? }: a tool GET /api/tools lists, and what it takes.", { problems: found.map(({ path, message }) => ({ path, message })) });
    }
    const { tool: name, params: sent = {} } = request.body as ToolRunRequest;
    const tools = await toolsFor(reply);
    if (!tools) return reply;
    const tool = tools.get(name);
    if (!tool) return refuse(reply, 404, "TOOL_NOT_RUNNABLE", `${name} is not a tool a person runs through the gateway: GET /api/tools lists them.`);

    const { prepareParams } = await import("@studio/agent/mcp/operator.mjs");
    const prepared = prepareParams(tool, { ...ref, film: projectKind(root, ref.channel) === "film" }, sent, (other) => tools.get(other));
    if (!prepared.ok) {
      const said = prepared.problems.map((problem) => `${problem.path} ${problem.message}`).join("; ");
      return prepared.reason === "unit"
        ? refuse(reply, 400, "UNIT_MISMATCH", `The run is of ${unitKeyOf(ref)}: ${said}`, { problems: prepared.problems })
        : refuse(reply, 400, "BAD_PARAMS", `These are not what ${name} takes: ${said}`, { problems: prepared.problems });
    }

    const id = newRunId();
    await workStarts(request, { what: "run", id });
    // Asked and started with nothing awaited between, so that two requests cannot both pass.
    const beside = tool.readOnly ? null : refusedBeside(runs.running(ref), { tool: name, params: sent });
    if (beside?.why === "same") {
      return refuse(reply, 409, "TOOL_RUNNING", `${beside.run.tool} is running on ${unitKeyOf(ref)}${beside.run.tool === name ? "" : ", for the same asset"}: wait for it, or stop it.`, { run: beside.run.id }, { retryable: true });
    }
    if (beside) {
      return refuse(reply, 409, "TOO_MANY_RUNS", `${beside.runs.length} runs of ${name} are at work on ${unitKeyOf(ref)}, as many as may be at once: wait for one, or stop it.`, { runs: beside.runs.map(({ id }) => id) }, { retryable: true });
    }
    const { run, begun, ended } = runs.start(tools, tool, ref, originOf(request), sent, prepared.params, id);
    const answer: ToolRunAnswer = run;
    if (!tool.readOnly) {
      // Its line is in the journal first: who is told that it started finds it among the unit's generations.
      await begun;
      return reply.status(202).send(answer);
    }
    await ended;
    return answer;
  });

  app.get<{ Params: UnitParams }>(RUNS, {
    schema: { description: "The unit's tool runs the gateway holds in memory, latest first: ToolRuns in tool-runs.schema.json.", tags: ["tools"] } as never,
  }, async (request, reply) => {
    const ref = unitOf(root, request.params, reply);
    if (!ref) return reply;
    const answer: ToolRunsAnswer = { runs: runs.of(ref) };
    return answer;
  });

  app.get<{ Params: UnitParams & { run: string } }>(`${RUNS}/:run`, {
    schema: { description: "One tool run of the unit, as far as it is: ToolRunAnswer in tool-runs.schema.json.", tags: ["tools"] } as never,
  }, async (request, reply) => {
    const ref = unitOf(root, request.params, reply);
    if (!ref) return reply;
    const run = runs.get(ref, request.params.run);
    if (!run) return refuse(reply, 404, "RUN_NOT_FOUND", `The gateway holds no such run of ${unitKeyOf(ref)}: runs are kept in memory, the latest ones, until it restarts. The unit's journal keeps a line of each.`);
    const answer: ToolRunAnswer = run;
    return answer;
  });

  app.delete<{ Params: UnitParams & { run: string } }>(`${RUNS}/:run`, {
    schema: { description: "Ask a tool run to stop, operator only: 202 with the run, `running` until its tool has stopped. It ends `cancelled` only if it ended because of that. 409 RUN_ENDED when it had ended.", tags: ["tools"] } as never,
  }, async (request, reply) => {
    if (request.principal !== "operator") {
      return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator stops a tool here: send the operator key, not the gateway's token.");
    }
    const ref = unitOf(root, request.params, reply);
    if (!ref) return reply;
    const run = runs.get(ref, request.params.run);
    if (!run) return refuse(reply, 404, "RUN_NOT_FOUND", `The gateway holds no such run of ${unitKeyOf(ref)}.`);
    if (run.state !== "running") return refuse(reply, 409, "RUN_ENDED", `${run.tool} had already ended (${run.state}).`, { run: run.id });
    runs.cancel(run);
    const answer: ToolRunAnswer = run;
    return reply.status(202).send(answer);
  });
}
