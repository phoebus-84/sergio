// ---------------------------------------------------------------------------
// Production context injection
// ---------------------------------------------------------------------------
// Gathers current production state (pipeline, budget, staleness, reviews)
// and formats it as a compact context string for injection into the Pi model
// without flooding the model window.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { channelPath, episodePath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { readEpisodeManifest, readSource } from "@studio/episode";
import { approachLines } from "../src/approach-tools.js";
import { gatewayOf, resolveConfig } from "../src/config.js";
import type { SkillCatalog } from "../src/skills.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

// ── Types ───────────────────────────────────────────────────────────────────

export interface ProductionContext {
  /** Episode slug. */
  episodeSlug: string;
  /** Pipeline name and snapshot version. */
  pipeline: { name: string; version: number };
  /** Stage progress summary. */
  stages: { id: string; state: string; completedAt?: string }[];
  /** Budget status in human-readable format. */
  budget: { currency: string; limitMicros: number; consumedMicros: number; remainingMicros: number };
  /** The stages the unit's status says are stale (#212). */
  staleness: { staleCount: number; stale: string[] };
  /** Open review threads count. */
  reviews: { openCount: number; totalCount: number };
  /** Timestamp of context snapshot. */
  capturedAt: string;
}

export interface ContextInjection {
  /** Compact markdown summary for Pi system prompt. */
  summary: string;
  /** Structured data for tools. */
  data: ProductionContext;
  /** Whether any production-blocking issues exist. */
  hasBlockers: boolean;
  /** Skill catalog (reference, not loaded content). */
  availableSkills: string[];
}

// ── Gateway client ──────────────────────────────────────────────────────────

interface GatewayClient {
  fetch(path: string): Promise<any>;
}

function createClient(baseUrl: string, token: string): GatewayClient {
  return {
    async fetch(path) {
      const headers: Record<string, string> = {};
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}${path}`, { headers });
      if (!res.ok) throw new Error(`Gateway ${res.status}`);
      return res.json();
    },
  };
}

// ── Context builder ─────────────────────────────────────────────────────────

export function normalizeEpisodeStatus(status: any): {
  pipeline: { name: string; version: number };
  stages: { id: string; state: string }[];
  hasBlockers: boolean;
} {
  const pipelineName = typeof status?.pipeline === "string"
    ? status.pipeline
    : (status?.pipeline?.name ?? "unknown");
  return {
    pipeline: { name: pipelineName, version: status?.snapshot?.version ?? status?.pipeline?.version ?? 0 },
    stages: Array.isArray(status?.stages)
      ? status.stages.map((stage: any) => ({ ...stage, state: stage.state ?? stage.status ?? "pending" }))
      : [],
    hasBlockers: Array.isArray(status?.blockers) && status.blockers.length > 0,
  };
}

/**
 * Gather current production context for an episode.
 * Fetches pipeline state, budget, staleness, and reviews from the gateway.
 */
export async function gatherContext(
  channel: string,
  series: string,
  episode: string,
  skillCatalog?: SkillCatalog,
): Promise<ContextInjection> {
  const config = await resolveConfig();
  const gateway = gatewayOf(config);
  const client = createClient(gateway.url, gateway.token);
  const slug = `${channel}/${series}/${episode}`;
  const now = new Date().toISOString();

  let pipeline = { name: "unknown", version: 0 };
  let stages: { id: string; state: string }[] = [];
  let budget = { currency: "USD", limitMicros: 0, consumedMicros: 0, remainingMicros: 0 };
  let staleness: ProductionContext["staleness"] = { staleCount: 0, stale: [] };
  let reviews = { openCount: 0, totalCount: 0 };
  let hasBlockers = false;

  // Try to fetch status from gateway
  try {
    const status = await client.fetch(`/api/channels/${channel}/series/${series}/episodes/${episode}`);
    const normalized = normalizeEpisodeStatus(status);
    pipeline = normalized.pipeline;
    stages = normalized.stages;
    hasBlockers = normalized.hasBlockers;
  } catch {
    // Gateway not available — use defaults
  }

  // Budget
  try {
    const budgetData = await client.fetch(`/api/channels/${channel}/series/${series}/episodes/${episode}/budget`);
    budget = {
      currency: budgetData.currency ?? "USD",
      limitMicros: budgetData.limitMicros ?? 0,
      consumedMicros: budgetData.consumedMicros ?? 0,
      remainingMicros: budgetData.remainingMicros ?? budgetData.limitMicros ?? 0,
    };
  } catch { /* use defaults */ }

  // Staleness: the stages the unit's status says are stale. A staleness
  // route answered here, and always said nothing was (#212).
  try {
    const st = await client.fetch(`/api/channels/${channel}/series/${series}/episodes/${episode}/status`);
    const stale = Array.isArray(st?.data?.stages)
      ? st.data.stages.filter((stage: any) => stage?.state === "stale").map((stage: any) => String(stage.stageId))
      : [];
    staleness = { staleCount: stale.length, stale };
  } catch { /* use defaults */ }

  // Reviews
  try {
    const rev = await client.fetch(`/api/channels/${channel}/series/${series}/episodes/${episode}/reviews`);
    reviews = {
      totalCount: rev.threads?.length ?? 0,
      openCount: rev.threads?.filter((t: any) => t.messages?.some((m: any) => m.status === "open")).length ?? 0,
    };
  } catch { /* use defaults */ }

  const data: ProductionContext = {
    episodeSlug: slug,
    pipeline,
    stages,
    budget,
    staleness,
    reviews,
    capturedAt: now,
  };

  const availableSkills = skillCatalog
    ? [
      ...skillCatalog.list({ seriesSlug: `${channel}/${series}` }).map((s) => s.id),
      ...skillCatalog.list({ source: "channel-local", channelSlug: channel }).map((s) => `${s.id} (channel)`),
    ]
    : [];
  const approach = await approachOf(config.libraryRoot, channel, series, episode);
  const instructions = await libraryInstructions(config.libraryRoot, channel, series, episode);

  // Build compact summary
  const completedStages = stages.filter((s) => s.state === "completed").length;
  const totalStages = stages.length;
  const budgetDollars = (budget.consumedMicros / 1_000_000).toFixed(2);

  const summary = [
    `**Production: ${slug}**`,
    `Pipeline: ${pipeline.name} (v${pipeline.version}) — ${completedStages}/${totalStages} stages complete`,
    `Budget: $${budgetDollars} consumed of $${(budget.limitMicros / 1_000_000).toFixed(2)}`,
    staleness.staleCount > 0
      ? `⚠️ ${staleness.staleCount} stale stage(s): ${staleness.stale.join(", ")}`
      : "✓ No stale stage",
    reviews.openCount > 0
      ? `📝 ${reviews.openCount} open review thread(s)`
      : "",
    hasBlockers ? "🚫 Production has blocking issues" : "",
    approach.length > 0 ? `How it is meant to be made, for the most part (pva_approach):\n${approach.map((line) => `- ${line}`).join("\n")}` : "",
    instructions.length > 0
      ? `Read before working (the library's own instructions):\n${instructions.map((i) => `- ${i}`).join("\n")}`
      : "",
    availableSkills.length > 0
      ? `Skills available: ${availableSkills.slice(0, 10).join(", ")}${availableSkills.length > 10 ? ` +${availableSkills.length - 10} more` : ""}`
      : "",
  ].filter(Boolean).join("\n");

  return {
    summary,
    data,
    hasBlockers,
    availableSkills,
  };
}

/** How the episode is meant to be made, its own parts and its series' (ADR-0082). A film's unit says it in pva_film. */
async function approachOf(libraryRoot: string, channel: string, series: string, episode: string): Promise<string[]> {
  try {
    if (projectKind(libraryRoot, channel) === "film" || !existsSync(episodePath(libraryRoot, channel, series, episode))) return [];
    return approachLines(await readEpisodeManifest(libraryRoot, { channel, series, episode }));
  } catch (error) {
    return [`⚠️ It could not be read: ${error instanceof Error ? error.message : String(error)}`];
  }
}

/**
 * The library's instruction files for this episode (avg-dcf.2): the channel's
 * and the series' README.md, and the README.md of every channel source the
 * episode pins, with its status. Paths relative to the library.
 */
export async function libraryInstructions(libraryRoot: string, channel: string, series: string, episode: string): Promise<string[]> {
  const out: string[] = [];
  const rel = (...parts: string[]) => parts.join("/");
  if (existsSync(join(channelPath(libraryRoot, channel), "README.md"))) out.push(`${rel(channel, "README.md")}: the channel`);
  if (existsSync(join(seriesPath(libraryRoot, channel, series), "README.md"))) out.push(`${rel(channel, "series", series, "README.md")}: the series`);
  const pins = join(episodePath(libraryRoot, channel, series, episode), "source", "pins");
  for (const name of existsSync(pins) ? readdirSync(pins).filter((n) => n.endsWith(".json")).sort() : []) {
    try {
      const pin = JSON.parse(readHeldTextSync("record", join(pins, name))) as { id?: string; source?: { kind?: string; name?: string } };
      if (pin.source?.kind !== "channel-source" || typeof pin.source.name !== "string") continue;
      const info = await readSource(libraryRoot, channel, pin.source.name);
      out.push(`${rel(channel, "sources", pin.source.name, "README.md")}: source pinned as "${pin.id}"${info.status ? ` (${info.status})` : ""}${info.problem ? ` ⚠️ ${info.problem}` : ""}`);
    } catch { /* a broken pin is reported by the episode's checks */ }
  }
  return out;
}
