// ---------------------------------------------------------------------------
// A result of a run put in place, by the agent (ADR-0106)
// ---------------------------------------------------------------------------
// What a person does from the application (`POST {unit}/generations/choose`),
// by the same function of the contracts, so that both leave the same history.
// Undoing a step is a person's: the agent chooses the result it wants.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { isAsset } from "@studio/contracts/src/generation-assets.mjs";
import { chooseResult, whyNot } from "@studio/contracts/src/generation-results.mjs";
import { TAKES_PATH, takesAlongside, type TakesChosen } from "@studio/episode";
import { makesAsset } from "../mcp/made-assets.mjs";
import { unitAsked } from "./generations.js";
import { runBy } from "./run-context.js";

export const CHOOSE_TOOL = "pva_choose_generation";

export function registerChooseTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: CHOOSE_TOOL,
    label: "Choose Generation",
    description:
      "Put a result a run made in place as its asset's: one of several made at once (pva_generate_image with count), or one that another has taken the place of since. " +
      "The file, its record and what was made beside it go back together, as one step of the unit's history; what they take the place of is kept. " +
      "For a line of narration, the takes that were the line in place become this one, to be aligned again. " +
      "The run is the id the tool that made it answered with, or the correlationId of its lines (pva_journal). Free: nothing is made again. " +
      "Refused while a run makes the asset, and when what is chosen is no longer kept.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug, or the film's" }),
      series: Type.String({ description: "Series slug, or the scene's; `_` for the film itself" }),
      episode: Type.String({ description: "Episode slug, or the shot's; `_` for the film or the scene itself" }),
      asset: Type.String({ description: "The asset, by its path in the unit with no extension: assets/images/s1, artifacts/narration/n1" }),
      run: Type.String({ minLength: 1, description: "The run that made it: run_…" }),
      result: Type.Optional(Type.Integer({ minimum: 1, description: "Which of the run's results, by its number (1 when omitted)" })),
      expectedRevision: Type.Optional(Type.String({ pattern: "^[0-9a-f]{16}$", description: "Only while the file in place is at this revision; omitted, whatever is there" })),
    }),
    async execute(_toolCallId, params) {
      const root = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const { asset, run, result = 1, expectedRevision } = params;
      if (!isAsset(asset)) throw new Error(`"${asset}" names no asset: say its path in the unit with no extension, as assets/images/s1`);
      const unit = await unitAsked(root, params);
      if (!unit) throw new Error(`There is no unit ${params.channel}/${params.series}/${params.episode} in the library`);
      const { origin, writer, signal, placed } = runBy();
      const chosen = await chooseResult<TakesChosen>({ root, unit: unit.ref, origin, writer, signal, placed, warn: (message) => console.warn(message) }, {
        asset, run, result, expected: expectedRevision, makes: (started) => makesAsset(started, asset), alongside: takesAlongside,
      });
      if (chosen.outcome === "in-place") {
        return { content: [{ type: "text" as const, text: `${asset}: result ${result} of ${run} is in place already; nothing was changed` }], details: { asset, run, result, step: null } as Record<string, unknown> };
      }
      if (chosen.outcome !== "chosen") throw new Error(whyNot(chosen));
      const { takes = [], left = null } = chosen.said ?? {};
      const text = [
        `✅ ${chosen.path} is result ${result} of ${run} (revision ${chosen.revision}); ${chosen.files.length} file(s) changed, as one step: ${chosen.step}`,
        ...(takes.length > 0 ? [`${takes.join(", ")} in ${TAKES_PATH} ${takes.length > 1 ? "are" : "is"} now this line: pva_align_take again`] : []),
        ...(left ? [`⚠️ the takes that were the line before are not this one (${left}): pva_register_take`] : []),
      ].join("\n");
      return { content: [{ type: "text" as const, text }], details: { asset, run, result, step: chosen.step, files: chosen.files, takes, takesLeft: left } as Record<string, unknown> };
    },
  });
}
