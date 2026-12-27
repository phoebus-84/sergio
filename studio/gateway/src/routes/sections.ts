// ---------------------------------------------------------------------------
// The sections of an episode, each a file of its own (ADR-0117)
// ---------------------------------------------------------------------------
//
//   GET {unit}/sections   the parts of the episode in order, and where the
//                         file each was rendered to stands: EpisodeSections
//
// `{unit}` is /api/channels/:channel/series/:series/episodes/:episode. What a
// section is, and when its file still is what would be drawn, is
// @studio/episode's sections.ts. A person renders sections by running the tool
// the agent has, pva_render_sections, through `POST {unit}/tool-runs`
// (ADR-0085). Reading changes nothing and takes either credential.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import type { EpisodeSections } from "@studio/contracts/bindings/ts/episode-sections.ts";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import { readSections } from "@studio/episode";
import { isName, unitFolder, unitKeyOf } from "../agent/session-record.js";
import { refuse } from "../errors/index.js";

type UnitParams = { channel: string; series: string; episode: string };

export function registerSectionRoutes(app: FastifyInstance, { root }: { root: string }): void {
  app.get<{ Params: UnitParams }>("/api/channels/:channel/series/:series/episodes/:episode/sections", {
    schema: { description: "The sections of an episode in order, each with its place, whether the file it was rendered to still is what would be drawn (current, stale, failed, missing) and why not, and that file's path, which a cut cites: EpisodeSections in episode-sections.schema.json. Reads only; a section is rendered with POST …/tool-runs and pva_render_sections. 404 UNIT_NOT_FOUND; 409 NOT_AN_EPISODE for a film's unit, which has scenes and shots.", tags: ["workspace"] } as never,
  }, async (request, reply) => {
    const { channel, series, episode } = request.params;
    const ref = { channel, series, episode };
    if (![channel, series, episode].every(isName)) return refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    const dir = unitFolder(root, ref);
    if (!dir) return refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    if (projectKind(root, channel) === "film") return refuse(reply, 409, "NOT_AN_EPISODE", `${unitKeyOf(ref)} is a film's: what an episode has as sections, a film has as scenes and shots.`);
    const answer: EpisodeSections = await readSections(dir, { episodeRef: ref });
    return answer;
  });
}
