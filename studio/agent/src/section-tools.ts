// ---------------------------------------------------------------------------
// The sections of an episode, each rendered alone (ADR-0117)
// ---------------------------------------------------------------------------
// What a section's file is, where it stands and how it is made is
// @studio/episode's (sections.ts). Here is who asks: the agent, or a person
// through the gateway, by the same tool. A render takes the turn the episode's
// render takes, and draws on this machine alone, whatever machine the library
// prefers for a render: nothing here is paid.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { readSections, renderSections, type EpisodeSections, type SectionStatus } from "@studio/episode";
import { episodePath, projectKind } from "@studio/contracts/src/layout.mjs";
import { studioEnvironment } from "./config.js";
import { inTurn } from "./in-turn.js";
import { renderProgressBar } from "./render-progress.js";
import { refusedAs } from "./coded-refusal.js";
import { runBy } from "./run-context.js";
import { requireBuildable, sentBackAnswer } from "./spec-hold.js";

export const EPISODE_SECTIONS_TOOL = "pva_episode_sections";
export const RENDER_SECTIONS_TOOL = "pva_render_sections";

const UNIT = {
  channel: Type.String({ description: "Channel slug" }),
  series: Type.String({ description: "Series slug" }),
  episode: Type.String({ description: "Episode slug" }),
};
type Unit = { channel: string; series: string; episode: string };

const libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
const label = ({ channel, series, episode }: Unit) => `${channel}/${series}/${episode}`;

/** The episode's folder. Throws for a name that is none, a film's unit, and an episode that is not there. */
function episodeOf(root: string, unit: Unit): string {
  const dir = episodePath(root, unit.channel, unit.series, unit.episode);
  if (projectKind(root, unit.channel) === "film") throw new Error(`${unit.channel} is a film: what an episode has as sections, a film has as scenes and shots (pva_render_cut)`);
  if (!existsSync(dir)) throw new Error(`there is no episode ${label(unit)} in the library`);
  return dir;
}

const time = (frames: number, fps: number) => `${(frames / fps).toFixed(2)} s`;

function lineOf(section: SectionStatus, fps: number | null): string {
  const place = section.from === null || section.duration === null || fps === null ? "" : `, ${time(section.duration, fps)} from ${time(section.from, fps)}`;
  const named = section.title === null ? section.id : `${section.id} (${section.title})`;
  const sound = section.ownSound.length === 0 ? "" : `. Its file has no sound, and ${section.ownSound.map(({ item, kit }) => `${item} (${kit})`).join(", ")} plays one`;
  return `- ${named}: ${section.state}${section.rendering ? ", being rendered now" : ""}${place}${section.file ? `, ${section.file.path}` : ""}${section.citedByCut ? ", in the episode's cut" : ""}${section.reasons.length > 0 ? `. ${section.reasons.map(({ message }) => message).join("; ")}` : ""}${sound}`;
}

export function describeSections(read: EpisodeSections): string {
  const due = read.sections.filter((section) => section.state !== "current").length;
  return [
    read.problems.length > 0
      ? `${read.unit} cannot be compiled as it is, so no section of it can be said to be current: ${read.problems.map(({ message }) => message).join("; ")}`
      : due === 0 ? `Every section of ${read.unit} is current` : `${due} of the ${read.sections.length} sections of ${read.unit} ${due === 1 ? "is" : "are"} not current`,
    ...read.sections.map((section) => lineOf(section, read.fps)),
    ...(read.leftOver.length > 0 ? [`Files of sections the episode no longer has: ${read.leftOver.map(({ path, citedByCut }) => `${path}${citedByCut ? " (in the episode's cut)" : ""}`).join(", ")}`] : []),
  ].join("\n");
}

/** What the library says of where a render goes, when that is not here. */
async function preferredElsewhere(root: string, unit: Unit): Promise<string[]> {
  const { chooseExecutor } = await import("./executors.js");
  const { RENDER_JOB } = await import("./rented-render.js");
  try {
    const { executor, from } = chooseExecutor(root, RENDER_JOB, undefined, { channel: unit.channel, series: unit.series });
    return executor && executor !== "local" ? [`Drawn on this machine: the ${from}'s executors.${RENDER_JOB} names ${executor}, which renders whole episodes only`] : [];
  } catch {
    return []; // a setting that cannot be read is the whole render's to refuse: nothing here is sent anywhere
  }
}

export function registerSectionTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: EPISODE_SECTIONS_TOOL,
    label: "Episode Sections",
    description:
      "The sections of an episode in order, with where each stands: current (its file in output/sections/ still is what would be drawn), stale (and why: the spec, the style, a picture, the narration, a kit, an update), " +
      "failed (its last render, and why) or missing. Frames outside every section are parts too (before-<id>, after-<id>), so that all of them laid end to end are the episode. The files have no sound: the narration and the music are the timeline's audio tracks. Says which of them the episode's cut cites. Reads only.",
    parameters: Type.Object(UNIT),
    async execute(_id, params) {
      const read = await readSections(episodeOf(libraryRoot(), params), { episodeRef: { channel: params.channel, series: params.series, episode: params.episode } });
      return { content: [{ type: "text" as const, text: describeSections(read) }], details: read };
    },
  });

  pi.registerTool({
    name: RENDER_SECTIONS_TOOL,
    label: "Render Sections",
    description:
      "Render sections of an episode, each alone, to output/sections/<section>.mp4: those named, or every one that is not current. A section that is current is not drawn again. The old file stays until the new one is whole. " +
      "Held by what holds pva_compose_video: the spec not sent back, the series' rules, the approved layout sheet. Always drawn on this machine, at no cost. " +
      "The episode's deliverable stays pva_compose_video's render: this neither makes it nor moves output/current.json.",
    parameters: Type.Object({
      ...UNIT,
      sections: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, description: "The sections to render, by the names pva_episode_sections gives. Default: every one that is not current" })),
      force: Type.Optional(Type.Boolean({ description: "Draw those that are current too. Default false" })),
    }),
    async execute(_id, params, signal, onUpdate) {
      const root = libraryRoot();
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      const dir = episodeOf(root, params);
      try {
        // Before its turn: a spec sent back is no reason to wait.
        requireBuildable(root, episodeRef);
        const elsewhere = await preferredElsewhere(root, episodeRef);
        return await inTurn(join(dir, "output", "current.json"), `the render of sections of ${label(params)}`, async () => {
          const bar = renderProgressBar(Date.now());
          const made = await renderSections(dir, {
            episodeRef, by: runBy(), env: await studioEnvironment(),
            ...(params.sections ? { sections: params.sections } : {}), ...(params.force ? { force: true } : {}), ...(signal ? { signal } : {}),
            onProgress(progress, section) {
              const line = bar(progress, Date.now());
              if (line) onUpdate?.({ content: [{ type: "text" as const, text: `${line} · ${section}` }], details: { progress, section } });
            },
          });
          const read = await readSections(dir, { episodeRef });
          const lines = [
            ...made.rendered.map(({ id, path, frames, bytes, seconds }) => `✅ ${id}: ${path}, ${frames} frames, ${(bytes / 1024 / 1024).toFixed(1)} MB, in ${seconds.toFixed(1)} s`),
            ...(made.kept.length > 0 ? [`current already, not drawn again: ${made.kept.join(", ")}`] : []),
            ...made.failed.map(({ id, message }) => `❌ ${id}: ${message}. What was there before stays`),
            ...elsewhere, ...made.warnings.map((warning) => `⚠️ ${warning}`),
          ];
          if (made.failed.length > 0) {
            const failure = new Error(lines.join("\n"));
            const refusal = made.failed.find((one) => one.refusal)?.refusal;
            throw refusal ? refusedAs(failure, refusal) : failure;
          }
          return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { ...made, sections: read } as unknown as Record<string, unknown> };
        }, { ...(signal ? { signal } : {}) });
      } catch (error) {
        const held = await sentBackAnswer(root, error);
        if (held) return held;
        throw error;
      }
    },
  });
}
