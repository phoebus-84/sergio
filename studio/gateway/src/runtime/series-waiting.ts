// ---------------------------------------------------------------------------
// What waits for a person in a series (ADR-0098)
// ---------------------------------------------------------------------------
// A client asked every episode's status in turn and worked out by itself which
// stages a person holds up. Here it is one answer, a page at a time: each
// stage as the status route gives it, for the caller, with why it waits in the
// status' own words and since when, as the journal or the sheet says.
//
// A page is found by reading episodes in the order of their names until it is
// full. It reads one status at a time and gives the event loop back between
// two, so the longest it holds the gateway is what one status does; and it
// reads a bounded number of episodes, after which it says where to go on.
// ---------------------------------------------------------------------------

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as breath } from "node:timers/promises";
import type { StageStatusReport as Report } from "@studio/runtime";
import { defaultPipeline, pipelineOf, type ExecutionService } from "@studio/runtime";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { SERIES_WAITING_LIMITS } from "@studio/contracts/src/series-answers.mjs";
import { LAYOUT_SHEET_REPORT } from "@studio/contracts/src/sheet-reviews.mjs";
import type { SeriesWaiting, WaitingKind, WaitingStage } from "@studio/contracts/bindings/ts/series-answers.ts";
import { withoutLibraryPlace } from "../errors/index.js";
import { listedEpisodes } from "../workspace/listed.js";
import type { Judge } from "@studio/contracts/src/people.mjs";
import { readEvents, reviewRecordsOf, standingRejectionsOf, type ParsedEvent, type UnitReviewRecord } from "./reviews.js";

/**
 * Why a stage waits for a person, or null when it does not: read from the
 * episode's status alone, by its reason codes, and the same whoever asks. A
 * stage only a person may take is `attendance` whatever else holds it that a
 * person clears (its retry limit, its budget): the agent is told no more of
 * it than that, and `stage` says the rest to a person. One that waits for
 * another stage first (not done, stale, or its review not given) does not wait
 * for a person yet: that other one does, or the agent has it.
 */
export function waitingKind(stage: Report, stages: readonly Report[]): WaitingKind | null {
  const { state, stateReasonCode: code, attended } = stage;
  if (state === "awaiting_review") return "review";
  if (state === "completed" || state === "pending") return null;
  // Only a person claims a stage that declares `autopilot: false`, unless they took it for the agent.
  if (state === "running") return attended && !stage.lease.forAgent ? "holder" : null;
  if (code === "stale-upstream" || code === "dependencies" || code === "review") return null;
  if (!attended) return code === "retry-limit" || code === "budget" ? code : null;
  // The agent is told of the attendance before the review of the stage it follows.
  // One that a rejection holds, where nobody is asked, is the agent's to run again (ADR-0135).
  const holds = (before: Report | undefined) => before?.state === "awaiting_review" || (before?.state === "completed" && before.stateReasonCode === "review");
  return stage.dependsOn.some((id) => holds(stages.find((each) => each.stageId === id))) ? null : "attendance";
}

const at = (event: ParsedEvent | undefined): string | null => (typeof event?.at === "string" && event.at !== "" ? event.at : null);
const stageOf = (event: ParsedEvent): unknown => (event.data as { stageId?: unknown } | undefined)?.stageId;

/** What ends an attempt, or lets the stages after it begin. */
const ENDS = new Set(["stage-completed", "stage-failed", "stage-released", "take-selected", "approval-granted"]);

/** Since when a stage waits, as its unit's journal says it; null when no line does. */
export function waitsSince(kind: WaitingKind, stage: Report, events: readonly ParsedEvent[]): string | null {
  const last = (test: (event: ParsedEvent) => boolean) => at(events.filter(test).at(-1));
  if (kind === "review") return last((e) => stageOf(e) === stage.stageId && (e.type === "stage-completed" || e.type === "take-selected"));
  if (kind === "holder") return last((e) => stageOf(e) === stage.stageId && e.type === "stage-leased");
  // A claim that ran out writes no line: its attempt ended when it did.
  if (stage.lease.state === "expired" && stage.lease.expiresAt) return stage.lease.expiresAt;
  const before = new Set<unknown>([stage.stageId, ...stage.dependsOn]);
  // A first stage waits since the episode began.
  return last((e) => before.has(stageOf(e)) && typeof e.type === "string" && ENDS.has(e.type)) ?? (stage.dependsOn.length === 0 ? at(events[0]) : null);
}

/**
 * Since when a stage that follows the episode's files waits, as its `review`
 * says: when it was asked or sent back. No record says when files changed
 * under a decision, nor since when one does not hold.
 */
const reviewWaitsSince = ({ state, at: when }: NonNullable<Report["review"]>): string | null =>
  (state === "requested" || state === "rejected" ? when ?? null : null);

/** When the layout sheet on disk was made, for an episode whose stages follow its files. */
async function sheetMade(dir: string): Promise<string | null> {
  try {
    const { createdAt } = JSON.parse(await readFile(join(dir, LAYOUT_SHEET_REPORT), "utf-8")) as { createdAt?: unknown };
    return typeof createdAt === "string" && createdAt !== "" ? createdAt : null;
  } catch {
    return null;
  }
}

export interface SeriesWaitingInput {
  root: string;
  channel: string;
  series: string;
  service: Pick<ExecutionService, "status">;
  /** Whose decisions count in the channel. */
  people: Judge;
  principal: "operator" | "agent";
  limit?: number | undefined;
  after?: string | undefined;
}

export async function seriesWaiting({ root, channel, series, service, people, principal, limit = SERIES_WAITING_LIMITS.default, after }: SeriesWaitingInput): Promise<SeriesWaiting> {
  const answer: SeriesWaiting = { channel, series, waiting: [], next: null, episodesRead: 0, unread: [] };
  const mark = after?.lastIndexOf("#") ?? -1;
  const from = after === undefined ? null : { episode: after.slice(0, mark), stage: after.slice(mark + 1) };
  // The cursor is a name, not a place: an episode made or removed meanwhile moves no other.
  const episodes = listedEpisodes(root, channel, series)
    .filter((name) => from === null || name > from.episode || (name === from.episode && from.stage !== ""));

  let last = from?.episode ?? "";
  for (const episode of episodes) {
    if (answer.episodesRead >= SERIES_WAITING_LIMITS.episodes) {
      answer.next = `${last}#`;
      return answer;
    }
    if (answer.episodesRead > 0) await breath();
    answer.episodesRead += 1;
    last = episode;
    const ref = { channel, series, episode };
    const unit = `${channel}/${series}/${episode}`;
    try {
      let stages = await waitingIn(root, ref, unit, service, people, principal);
      // The stages of the cursor's episode given already: those up to the one it names, while it waits still.
      if (from?.stage && episode === from.episode) {
        const given = stages.all.indexOf(from.stage);
        stages = { ...stages, waiting: stages.waiting.filter(({ stage }) => stages.all.indexOf(stage.stageId) > given) };
      }
      for (const each of stages.waiting) {
        if (answer.waiting.length === limit) {
          const { ref: { episode: name }, stage } = answer.waiting.at(-1)!;
          answer.next = `${name}#${stage.stageId}`;
          return answer;
        }
        answer.waiting.push(each);
      }
    } catch (error) {
      answer.unread.push({ unit, reason: withoutLibraryPlace(error instanceof Error ? error.message : String(error), root) || "it could not be read" });
    }
  }
  return answer;
}

const recordOf = (record: UnitReviewRecord | undefined) =>
  record ? { at: record.at, origin: record.origin, note: record.note ?? null, ...(record.who ? { who: record.who } : {}) } : null;

/** The stages of an episode that wait for a person, and the names of all its stages in their pipeline's order. */
async function waitingIn(
  root: string, ref: { channel: string; series: string; episode: string }, unit: string,
  service: Pick<ExecutionService, "status">, people: Judge, principal: "operator" | "agent",
): Promise<{ all: string[]; waiting: WaitingStage[] }> {
  let pipeline: string;
  try {
    pipeline = pipelineOf(root, ref);
  } catch {
    // As the listing and the status route read a declaration that cannot be read.
    pipeline = defaultPipeline(root, ref);
  }
  const status = await service.status(ref, pipeline, { principal });
  if (!status.ok) throw new Error(status.error.message);
  const all = status.value.stages.map((stage) => stage.stageId);
  const waits = status.value.stages.flatMap((stage) => {
    const kind = waitingKind(stage, status.value.stages);
    return kind ? [{ stage, kind }] : [];
  });
  if (waits.length === 0) return { all, waiting: [] };
  const source = status.value.source ?? "journal";
  // Of an episode whose stages follow its files, the journal says something of
  // those a person decides on alone (its spec, ADR-0099): they have a `review`.
  const events = source === "journal" || waits.some(({ stage }) => stage.review) ? await readEvents(root, ref) : [];
  const records = reviewRecordsOf(events, people);
  const rejections = standingRejectionsOf(events, people);
  const made = source === "files" ? await sheetMade(episodePath(root, ref.channel, ref.series, ref.episode)) : null;
  return {
    all,
    waiting: waits.map(({ stage, kind }): WaitingStage => ({
      unit, ref: { ...ref }, kind, source,
      since: stage.review ? reviewWaitsSince(stage.review) : source === "files" ? made : waitsSince(kind, stage, events),
      stage,
      request: kind === "review" ? recordOf(records.filter((r) => r.stageId === stage.stageId && r.decision === "requested").at(-1)) : null,
      // A rejection of such a stage is of the bytes it was made on: once they changed, it stands on nothing.
      rejection: kind === "review" && (!stage.review || stage.review.state === "rejected") ? recordOf(rejections.get(stage.stageId)) : null,
    })),
  };
}
