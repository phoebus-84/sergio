// ---------------------------------------------------------------------------
// pva_compose_videos: several episodes rendered on a rented machine start
// (ADR-0060, phase 2b)
// ---------------------------------------------------------------------------
// The batch form of pva_compose_video: a series' episodes (or a list) on ONE
// rented machine, which pays its start once, or split over several started
// together when the operator allows more than one (the planner decides how
// many within that cap). Every episode is checked before anything starts; the
// estimate is said first; each episode gets its own render (output/, audit,
// current.json, as here) and its own budget entry, its share of the machine's
// real cost by its seconds of video. The machines are always deleted. The
// work is rented-render.ts's; this file is the tool.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { inTurn } from "./in-turn.js";
import { Type } from "typebox";
import { episodePath, episodesContainerPath } from "@studio/contracts/src/layout.mjs";
import { chooseExecutor } from "./executors.js";
import { studioMachines } from "./machines.js";
import { machineLines, planLines, RENDER_JOB, renderedLines, renderOnRented, type EpisodeJob } from "./rented-render.js";
import { requireBuildable, sentBackAnswer } from "./spec-hold.js";
import { approvalAnswer, APPROVED_USD_PARAM } from "./rented.js";

export const COMPOSE_BATCH_TOOL = "pva_compose_videos";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The episodes a call names: slugs of one series, "channel/series/episode" refs, or every episode of the series. */
export function batchEpisodes(libraryRoot: string, params: { channel?: string; series?: string; episodes?: string[] }): EpisodeJob[] {
  const refs: EpisodeJob["ref"][] = [];
  const names = params.episodes?.map((e) => e.trim()).filter(Boolean);
  if (!names?.length) {
    if (!params.channel || !params.series) throw new Error("name the episodes, or the channel and series whose episodes to render");
    const container = episodesContainerPath(libraryRoot, params.channel, params.series);
    if (!existsSync(container)) throw new Error(`${params.channel}/${params.series} has no episodes folder`);
    for (const name of readdirSync(container).sort()) {
      if (!SLUG.test(name) || name.startsWith("_")) continue;
      const dir = join(container, name);
      if (statSync(dir).isDirectory()) refs.push({ channel: params.channel, series: params.series, episode: name });
    }
    if (refs.length === 0) throw new Error(`${params.channel}/${params.series} has no episodes`);
  } else {
    for (const name of names) {
      const parts = name.split("/");
      if (parts.length === 3 && parts.every((p) => SLUG.test(p))) refs.push({ channel: parts[0]!, series: parts[1]!, episode: parts[2]! });
      else if (parts.length === 1 && SLUG.test(name) && params.channel && params.series) refs.push({ channel: params.channel, series: params.series, episode: name });
      else throw new Error(`"${name}" is not an episode slug of the series given, nor channel/series/episode`);
    }
  }
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.channel}/${r.series}/${r.episode}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((ref) => ({ ref, dir: episodePath(libraryRoot, ref.channel, ref.series, ref.episode) }));
}

export function registerRentedRenderTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: COMPOSE_BATCH_TOOL,
    label: "Compose Videos (rented)",
    description: "Render several episodes' edit timelines on a rented machine (an AWS CPU instance of the library's machines file): a series' episodes, or a list, " +
      "on ONE machine start, or split over several started together when maxMachines allows it (the planner decides how many). Each episode is checked first " +
      "(its spec not sent back, series rules, layout sheet) and renders exactly as pva_compose_video renders it, to its own output/ with its audit and current.json; each pays its share " +
      "of the machine's real cost in its own budget by its seconds of video. The machines are always deleted. Use only when the operator asks for a rented " +
      "machine (or the settings' executors.render names one); say the estimate and the cap first (estimateOnly), then run with approvedUsd, the cap the operator approved.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "Channel slug: with series, the series whose episodes to render" })),
      series: Type.Optional(Type.String({ description: "Series slug" })),
      episodes: Type.Optional(Type.Array(Type.String(), { description: "Episode slugs of that series, or channel/series/episode refs from anywhere; omitted, every episode of the series" })),
      machine: Type.Optional(Type.String({ description: "The rented machine of the machines file (with the remotion role); omitted, the series', channel's or library's executors.render, which must name a rented machine" })),
      maxMachines: Type.Optional(Type.Integer({ minimum: 1, maximum: 16, description: "The most machines started together (default 1: one start for the whole batch). The planner may start fewer when more would barely help" })),
      episodesAtOnce: Type.Optional(Type.Integer({ minimum: 1, maximum: 8, description: "Episodes rendered at once on one machine (default the machine's remotion role's episodesAtOnce, else 1: one after the other)" })),
      profile: Type.Optional(Type.String({ description: "An output profile id, for every episode" })),
      label: Type.Optional(Type.String({ description: "Lowercase kebab-case render label, for every episode" })),
      estimateOnly: Type.Optional(Type.Boolean({ description: "Check the episodes and say what the machines would take and cost; start nothing" })),
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_id, params, signal, onUpdate) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const say = (line: string) => onUpdate?.({ content: [{ type: "text" as const, text: line }], details: { engine: line } });
      try {
        const machines = studioMachines(libraryRoot);
        const episodes = batchEpisodes(libraryRoot, params);
        const first = episodes[0]!.ref;
        const chosen = chooseExecutor(libraryRoot, RENDER_JOB, params.machine, params.channel && params.series ? { channel: params.channel, series: params.series } : first);
        if (!chosen.executor) throw new Error(`name the rented machine: no executors.${RENDER_JOB} names one for ${first.channel}/${first.series}`);
        const machine = chosen.executor;
        const hostsFile = process.env.AVG_RENDER_HOSTS || join(libraryRoot, ".render", "render-hosts.json");
        const result = await renderOnRented({
          libraryRoot, machine, episodes,
          ...(params.profile ? { profile: params.profile } : {}), ...(params.label ? { label: params.label } : {}),
          ...(params.maxMachines ? { maxMachines: params.maxMachines } : {}), ...(params.episodesAtOnce ? { episodesAtOnce: params.episodesAtOnce } : {}),
          ...(params.estimateOnly ? { estimateOnly: true } : {}), ...(params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
          remote: { configFile: hostsFile, machines },
          speedsFile: process.env.AVG_RENDER_SPEEDS || join(libraryRoot, ".render", "render-speeds.json"),
          turn: (jobs, task) => inTurn(jobs.map((job) => join(job.dir, "output", "current.json")), `the render of ${jobs.map(({ ref }) => `${ref.channel}/${ref.series}/${ref.episode}`).join(", ")} on ${machine}`, async () => {
            // One sent back while they waited for their turn: no machine has started, so nothing does, and the call is asked again.
            for (const { ref } of jobs) requireBuildable(libraryRoot, ref);
            return task();
          }, { signal }),
          ...(signal ? { signal } : {}), onLog: say,
          onProgress: (ref, p) => {
            const pct = Math.round(p * 100);
            if (pct % 10 === 0) say(`${ref.episode}: ${pct}%`);
          },
        }, machines);
        const done = result.episodes.filter((e) => e.ok).length;
        const lines = [
          result.estimateOnly
            ? `estimate only, nothing started (${machine}${chosen.from !== "call" ? `, from the ${chosen.from}'s executors.${RENDER_JOB}` : ""}):`
            : `${done} of ${result.episodes.length} episode(s) rendered on the rented ${machine}`,
          ...(result.estimateOnly || result.machines.length === 0 ? planLines(result.plan) : []),
          ...result.episodes.flatMap((e) => (e.ok
            ? [`${e.ref.channel}/${e.ref.series}/${e.ref.episode}:`, ...renderedLines(e.render).map((l) => `  ${l}`)]
            : [`${e.ref.channel}/${e.ref.series}/${e.ref.episode}: ❌ ${e.refused ? "not rendered (nothing started for it): " : ""}${e.code ? `${e.code}: ` : ""}${e.error}`])),
          ...machineLines(result),
          ...result.failed.map((f) => `❌ machine for ${f.episodes.join(", ")}: ${f.error}`),
        ];
        const failedAll = !result.estimateOnly && done === 0;
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: result as unknown as Record<string, unknown>, ...(failedAll ? { isError: true as unknown as boolean } : {}) };
      } catch (err) {
        // no approved cap, or one under the estimate: the estimate and the cap to ask for, nothing started
        const waiting = approvalAnswer(err) ?? await sentBackAnswer(libraryRoot, err);
        if (waiting) return waiting;
        const code = (err as { code?: string }).code;
        return {
          content: [{ type: "text" as const, text: `❌ ${code ? `${code}: ` : ""}${err instanceof Error ? err.message : String(err)}` }],
          details: { code: code ?? null } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });
}
