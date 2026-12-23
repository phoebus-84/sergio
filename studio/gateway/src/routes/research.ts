// ---------------------------------------------------------------------------
// What a level's research holds (ADR-0095)
// ---------------------------------------------------------------------------
//   GET {level}/research/sources      the sources the level sees, with their records
//   GET {level}/research/references   the reference pictures it sees, with theirs
//
// `{level}` is a channel, a series or an episode; a film, a scene and a shot by
// the same three. A window would else list folders of three levels and read
// every record in them. Nothing here writes: a record is made by a tool a
// person runs (pva_add_research_source, pva_save_reference_picture), and
// changed or deleted by the file routes of the level its `at` names. What a
// text cites is pva_citations', a tool that only reads.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest } from "fastify";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { researchReferences, researchSources } from "@studio/contracts/src/research.mjs";
import type { ResearchReferences, ResearchSources } from "../contracts/types.js";
import { ErrorCode, refuse } from "../errors/index.js";
import { missingIn } from "../workspace/filesystem-service.js";

const PREFIXES = ["/api/channels/:channel", "/api/channels/:channel/series/:series", "/api/channels/:channel/series/:series/episodes/:episode"] as const;
type LevelParams = { channel: string; series?: string; episode?: string };

export function registerResearchRoutes(app: FastifyInstance, { root }: { root: string }): void {
  const read = <T>(url: string, description: string, answer: (root: string, ref: LevelParams) => T) =>
    app.get(url, { schema: { description, tags: ["research"] } as never }, async (request: FastifyRequest, reply) => {
      const params = request.params as LevelParams;
      try {
        const missing = await missingIn([root], params);
        if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
        return answer(root, params);
      } catch (error) {
        if (error instanceof UnitNameError) return refuse(reply, 400, ErrorCode.BAD_REQUEST, error.message);
        throw error;
      }
    });
  for (const prefix of PREFIXES) {
    read<ResearchSources>(`${prefix}/research/sources`, "The research sources the level sees, its own and those of the levels above it, each with its record: ResearchSources in research.schema.json.", researchSources);
    read<ResearchReferences>(`${prefix}/research/references`, "The reference pictures the level sees, its own and those of the levels above it, each with its record, and those with none: ResearchReferences in research.schema.json.", researchReferences);
  }
}
