import type { EpisodeStatus } from "../contracts/types";
import { notInLibrary, type NotInLibrary } from "./service.js";

// The canned answers below predate the library's schemas (ADR-0063) and do
// not meet them: a project without its `kind`, an episode without its
// `pipeline` and `updatedAt`, stages of another shape, and fields no answer
// from a library has (`approvalMode`, the budget, `lastActivity`). They are
// typed here as what they are, not as the contracts' answers, and
// server.ts says so where it picks this service. Whether they are brought to
// the schemas or retired (ADR-0027 serves fixtures only behind an explicit
// flag) is not decided here.

interface FixtureChannel { slug: string; title: string; seriesCount: number }
interface FixtureSeries { slug: string; title: string; episodeCount: number }
interface FixtureEpisode {
  slug: string;
  title: string;
  status: EpisodeStatus;
  currentDeliverable: boolean;
  blocked: boolean;
  staleCount: number;
  lastActivity: string;
}
interface FixtureStage {
  id: string;
  name: string;
  status: "pending" | "running" | "completed";
  attemptCount: number;
  blocked: boolean;
  stale: boolean;
  dependsOn: string[];
  progress: number;
}
interface FixtureEpisodeDetail {
  slug: string;
  title: string;
  channel: string;
  series: string;
  status: EpisodeStatus;
  approvalMode: "autopilot" | "guided" | "manual";
  budgetLimit: number | null;
  budgetSpent: number | null;
  stages: FixtureStage[];
  currentDeliverable: string | null;
  currentDeliverableValidated: boolean;
  staleCount: number;
  blocked: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Fixture workspace service for deterministic testing.
 * Returns hardcoded data matching the web UI fixtures.
 */
export class FixtureWorkspaceService {
  async listChannels(): Promise<FixtureChannel[]> {
    return [
      { slug: "tech-explainer", title: "Tech Explainer", seriesCount: 2 },
      { slug: "tutorials", title: "Tutorials", seriesCount: 1 },
    ];
  }

  async listSeries(channelSlug: string): Promise<FixtureSeries[]> {
    const byChannel: Record<string, FixtureSeries[]> = {
      "tech-explainer": [
        { slug: "how-it-works", title: "How It Works", episodeCount: 3 },
        { slug: "deep-dives", title: "Deep Dives", episodeCount: 1 },
      ],
      tutorials: [
        { slug: "rust-101", title: "Rust 101", episodeCount: 2 },
      ],
    };
    return byChannel[channelSlug] ?? [];
  }

  async listEpisodes(
    channelSlug: string,
    seriesSlug: string,
  ): Promise<FixtureEpisode[]> {
    const key = `${channelSlug}/${seriesSlug}`;
    const bySeries: Record<string, FixtureEpisode[]> = {
      "tech-explainer/how-it-works": [
        {
          slug: "ep-01-cpu",
          title: "How a CPU Executes Code",
          status: "completed",
          currentDeliverable: true,
          blocked: false,
          staleCount: 0,
          lastActivity: "2026-07-27T10:00:00Z",
        },
        {
          slug: "ep-02-memory",
          title: "Memory Hierarchies Explained",
          status: "running",
          currentDeliverable: false,
          blocked: false,
          staleCount: 0,
          lastActivity: "2026-07-27T11:00:00Z",
        },
        {
          slug: "ep-03-pipelines",
          title: "CPU Pipelines and Branch Prediction",
          status: "completed",
          currentDeliverable: false,
          blocked: false,
          staleCount: 2,
          lastActivity: "2026-07-27T09:00:00Z",
        },
      ],
      "tech-explainer/deep-dives": [
        {
          slug: "ep-01-cache",
          title: "Cache Coherence Protocols",
          status: "blocked",
          currentDeliverable: false,
          blocked: true,
          staleCount: 0,
          lastActivity: "2026-07-27T08:30:00Z",
        },
      ],
      "tutorials/rust-101": [
        {
          slug: "ep-01-ownership",
          title: "Understanding Ownership",
          status: "failed",
          currentDeliverable: false,
          blocked: false,
          staleCount: 0,
          lastActivity: "2026-07-26T16:00:00Z",
        },
        {
          slug: "ep-02-borrowing",
          title: "Borrowing and Lifetimes",
          status: "awaiting_review",
          currentDeliverable: false,
          blocked: false,
          staleCount: 0,
          lastActivity: "2026-07-27T12:00:00Z",
        },
      ],
    };
    return bySeries[key] ?? [];
  }

  async getEpisode(
    channelSlug: string,
    seriesSlug: string,
    episodeSlug: string,
  ): Promise<FixtureEpisodeDetail> {
    const detailBySlug: Record<string, FixtureEpisodeDetail> = {
      "ep-02-memory": {
        slug: "ep-02-memory",
        title: "Memory Hierarchies Explained",
        channel: channelSlug,
        series: seriesSlug,
        status: "running",
        approvalMode: "autopilot",
        budgetLimit: 2.5,
        budgetSpent: 0.84,
        stages: [
          { id: "brief", name: "Brief", status: "completed", attemptCount: 1, blocked: false, stale: false, dependsOn: [], progress: 1 },
          { id: "script", name: "Script", status: "completed", attemptCount: 2, blocked: false, stale: false, dependsOn: ["brief"], progress: 1 },
          { id: "illustrations", name: "Illustrations", status: "running", attemptCount: 3, blocked: false, stale: false, dependsOn: ["script"], progress: 0.62 },
          { id: "narration", name: "Narration", status: "completed", attemptCount: 1, blocked: false, stale: false, dependsOn: ["script"], progress: 1 },
          { id: "compose", name: "Compose", status: "pending", attemptCount: 0, blocked: false, stale: false, dependsOn: ["illustrations", "narration"], progress: 0 },
        ],
        currentDeliverable: null,
        currentDeliverableValidated: false,
        staleCount: 0,
        blocked: false,
        createdAt: "2026-07-27T10:00:00Z",
        updatedAt: "2026-07-27T11:00:00Z",
      },
    };

    /* Generate a basic detail for any other episode. */
    return (
      detailBySlug[episodeSlug] ?? {
        slug: episodeSlug,
        title: episodeSlug,
        channel: channelSlug,
        series: seriesSlug,
        status: "idle",
        approvalMode: "autopilot",
        budgetLimit: null,
        budgetSpent: null,
        stages: [],
        currentDeliverable: null,
        currentDeliverableValidated: false,
        staleCount: 0,
        blocked: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }
    );
  }

  /** What of a reference the fixtures do not hold (#200): a channel or a series they do not list; every episode of one they do is there. */
  async missing(ref: { channel: string; series?: string; episode?: string }): Promise<NotInLibrary | null> {
    if (!(await this.listChannels()).some((channel) => channel.slug === ref.channel)) return notInLibrary("channel", "channel", ref);
    if (ref.series === undefined) return null;
    if (!(await this.listSeries(ref.channel)).some((series) => series.slug === ref.series)) return notInLibrary("channel", "series", ref);
    return null;
  }

  async findEvents(
    _ref: { channel: string; series: string; episode: string },
    _query: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> {
    return [];
  }
}
