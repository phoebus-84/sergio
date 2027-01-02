// ---------------------------------------------------------------------------
// A unit's full journal, set aside by a person (ADR-0142)
// ---------------------------------------------------------------------------
//   POST /api/channels/:channel/series/:series/episodes/:episode/journal/aside
//
// The same address for an episode, a film, a scene and a shot. What is done, and
// what goes with it, is contracts' journal-aside.mjs; `vpr journal <unit> aside`
// does the same. Bodies, answers and refusals are journal-answers.schema.json's.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { NotSetAside, setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { pipelineOf } from "@studio/runtime";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import type { JournalAsideRequest, JournalSetAside } from "@studio/contracts/bindings/ts/journal-answers.ts";
import { isName, unitFolder, unitKeyOf } from "../agent/session-record.js";
import { refuse } from "../errors/index.js";
import { makeExecutionService } from "../runtime/service.js";

export function registerJournalAsideRoute(app: FastifyInstance, { root, operatorKey }: { root: string; operatorKey: string | null }): void {
  app.post<{ Params: { channel: string; series: string; episode: string } }>("/api/channels/:channel/series/:series/episodes/:episode/journal/aside", {
    schema: {
      description:
        "Set the unit's full journal aside and go on with a new one (the operator's only): { dryRun? }, answered JournalSetAside in journal-answers.schema.json. Every claim, decision and chosen take in force, and all " +
        "that was spent, go with it; the old one is kept beside it, and read with `aside` on `GET …/journal`. With dryRun true, what would be, the takes that could be chosen no more among it. 409 where it has room yet, or could not be done whole, with what a person does.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    const ref = { ...request.params };
    if (request.principal !== "operator") return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator sets a journal aside: send the operator key, not the gateway's token. Nothing was changed.");
    if (![ref.channel, ref.series, ref.episode].every(isName)) return refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    const body = request.body ?? {};
    const problems = validateJournalAnswer("JournalAsideRequest", body);
    if (problems.length > 0) return refuse(reply, 400, "BAD_REQUEST", "This is no request to set a journal aside: { dryRun? }. Nothing was changed.", { problems: problems.map(({ path, message }) => ({ path, message })) });
    const dir = unitFolder(root, ref);
    if (dir === null) return refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    /** What is built on a stage, by the unit's pipeline as its status reads it. */
    const after = async (stageIds: string[]): Promise<string[] | null> => {
      let pipeline: string;
      try {
        pipeline = pipelineOf(root, ref);
      } catch {
        return null;
      }
      return makeExecutionService((message) => request.log.info(message), root, operatorKey).stagesAfter(ref, pipeline, stageIds);
    };
    try {
      return await setJournalAside(root, dir, ref, { people: peopleOf(root, ref.channel, { key: operatorKey, warn: (message) => request.log.warn(message) }), dryRun: (body as JournalAsideRequest).dryRun === true, after }) satisfies JournalSetAside;
    } catch (error) {
      if (!(error instanceof NotSetAside)) throw error;
      return refuse(reply, error.code === "UNIT_NOT_FOUND" ? 404 : 409, error.code, `${error.message}.`, Object.keys(error.details).length > 0 ? error.details : undefined, { retryable: error.code === "FILE_BUSY" });
    }
  });
}
