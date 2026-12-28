// ---------------------------------------------------------------------------
// Remotion renders on a rented machine, in batches (ADR-0060, phase 2b)
// ---------------------------------------------------------------------------
// pva_compose_video with a rented machine (in `host`, `hosts` or `assembleOn`,
// or the series', channel's or library's executors.render) and
// pva_compose_videos (several episodes at once) both come here:
//
//   1. every episode is checked first, as a render here would check it (the
//      series rules, the layout sheet's review): one that would be refused
//      never pays for a machine;
//   2. the installation's prepared image is looked up (ensureImage): a match
//      boots in about a minute; none, or a stale one, means the engine
//      installs (or updates) at start, 3–4 minutes more, said in the estimate;
//   3. the planner chooses how many machines to start together, within the
//      operator's cap (default 1), and the episodes are shared out by length;
//   4. each machine goes through runRented, the one budgeted door: the
//      estimate reserved in every episode's ledger by its seconds of video,
//      the machine started, readied (prepareRentedEngine: the disk warmed,
//      the tuning on its real CPUs, the engine installed when the image lacks
//      it), its episodes rendered one after the other (or `episodesAtOnce`
//      together) through renderEpisode exactly as here (the render shared on
//      the rented engine, assembled where `assembleOn` says), each video
//      brought back and audited, the machine ALWAYS deleted, and its real
//      cost settled per episode by share;
//   5. one episode failing leaves the others alone; a machine that fails
//      fails only its own episodes.
//
// Nothing about providers, types or prices is here: they are the machines
// file's; speeds are the installation's (.render/rented-speeds.json).
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  buildImage, ensureImage, findMachine, MachineError, planBatch, type EnsureResult, type ExecutorProfile, type Lease, type Machine, type Machines, type StopReport,
} from "@av/machines";
import {
  LIBRARY_LEDGER_REF, RENTED_MACHINE_CAPABILITY, resolveLibraryBudget, toMicros, withSpend,
} from "@studio/contracts/src/budget.mjs";
import { markCache, requireMarkable } from "@studio/contracts/src/cache-mark.mjs";
import {
  DEFAULT_REPO_ROOT, LOCAL as LOCAL_HOST, localGit, prepareRentedEngine, remotionRecipe, rentedTarget, sharedRenderer,
  type PreparedEngine, type SharedRendererOptions, type SharedRenderResult,
} from "@av/render-worker";
import { decideEditTimeline, EDIT_TIMELINE_PATH, renderCacheOf, renderEpisode, requireSheetReview, type EpisodeRender, type EpisodeRenderOptions } from "@studio/episode";
import type { SpecHold } from "@studio/runtime/spec-hold";
import { needsFfmpeg } from "./media-programs.js";
import { heldBySpec } from "./spec-hold.js";
import { studioEnvironment } from "./config.js";
import { rentDeps } from "./machines.js";
import { runActor, runBy, runStep } from "./run-context.js";
import {
  centsUp, estimateLine, estimateRented, holdToEstimate, imageStoragePrice, IMAGES_RELATIVE, inFlight, LEASES_RELATIVE, leaseOf, ledgerRelative, noteAsked, refuseWhileUnread, termsOf, suggestedCap, rentedCeiling, rentedClosing,
  leastCap, nothingMade, rentedTimeLimit, requireApproval, runRented, stopCommand, thisProcess, type InFlightRun, type LeaseSpend, type RentedEstimate, type RentedOutcome, type RentedUnit,
} from "./rented.js";

/** The executors key and the job type of a Remotion render, as settings and measurements name it. */
export const RENDER_JOB = "render";
/** The same job when the engine installs at start (no prepared image): measured apart, its start is minutes longer. */
export const RENDER_INSTALL_JOB = "render-install";

/**
 * A rented machine's first estimate, before this installation has measured
 * one (the operator's lab, 2026-11-29, AWS
 * c8a.24xlarge spot): from a prepared image the engine answered after 80 s,
 * from the base image setup.sh added 3–4 minutes; the 38 s reference short
 * then took ~125 s (media sent, drawn on a cold disk in 45 s, assembled,
 * brought back): about 3.3 s per second of video.
 */
export const ASSUMED_RENTED_RENDER = { imageStartSeconds: 120, installStartSeconds: 360, secondsPerVideoSecond: 3.3 };

/**
 * A machine more is started only when it cuts the batch's time by at least
 * this share: each one pays its own start, so one that barely helps (a few
 * short episodes, where the start is most of the time) is not started.
 */
export const MIN_GAIN_PER_MACHINE = 0.2;

export interface EpisodeJob {
  ref: RentedUnit;
  /** The episode's folder. */
  dir: string;
}

export interface ReadyEpisode extends EpisodeJob {
  /** Seconds of video: what the estimate counts and the batch is shared by. */
  seconds: number;
}

export interface RefusedEpisode extends EpisodeJob {
  error: string;
  code?: string;
}

const nameOf = (ref: RentedUnit) => `${ref.channel}/${ref.series}/${ref.episode}`;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const codeOf = (e: unknown) => (e as { code?: unknown })?.code;

/**
 * Each episode checked as a render would check it, reading only: the series
 * rules on the timeline it would render, and the layout sheet's review. A
 * refused episode is said with its reason and never starts a machine. Its
 * spec's decision is asked before, by renderOnRented.
 */
export function preflightEpisodes(jobs: EpisodeJob[], options: { profile?: string } = {}): { ready: ReadyEpisode[]; refused: RefusedEpisode[] } {
  const ready: ReadyEpisode[] = [];
  const refused: RefusedEpisode[] = [];
  for (const job of jobs) {
    const build = { episodeRef: job.ref, ...(options.profile ? { profile: options.profile } : {}) };
    try {
      const decision = decideEditTimeline(job.dir, build);
      const errors = decision.validation?.findings.filter((f) => f.severity === "error") ?? [];
      if (errors.length > 0) {
        refused.push({ ...job, code: "series-rules", error: `the series rules (${decision.validation!.validator}) refuse its timeline: ${errors.map((f) => f.message).join("; ")}` });
        continue;
      }
      requireSheetReview(job.dir, build, decision, null, "review");
      renderCacheOf(job.dir); // a link there is refused by the render: said before a machine is paid for
      const { durationInFrames, fps } = decision.timeline;
      ready.push({ ...job, seconds: Math.max(1, Math.ceil(durationInFrames / fps)) });
    } catch (e) {
      const code = codeOf(e);
      refused.push({ ...job, error: messageOf(e), ...(typeof code === "string" ? { code } : {}) });
    }
  }
  return { ready, refused };
}

/** The machine of the file, rented and with the remotion role; otherwise an error that says what is missing. */
export function rentedRemotionMachine(machines: Machines, name: string): Machine {
  const machine = findMachine(machines, name);
  if (!machine) throw new Error(`there is no machine "${name}" in the library's machines file`);
  if (!machine.provision) throw new Error(`${name} is not a rented machine`);
  if (!machine.roles.remotion) throw new Error(`${name} has no remotion role in the library's machines file`);
  return machine;
}

/** The rented machine a compose call names, if any: in host, hosts or assembleOn. One rented machine per call. */
export function rentedInCall(machines: Machines, call: { host?: string; hosts?: string[]; assembleOn?: string }): string | null {
  const names = [...new Set([call.host, ...(call.hosts ?? []), call.assembleOn].map((n) => n?.trim()).filter((n): n is string => Boolean(n) && n !== LOCAL_HOST && n !== "auto"))];
  const rented = names.filter((n) => findMachine(machines, n)?.provision);
  if (rented.length > 1) throw new Error(`one rented machine per render, not ${rented.join(" and ")}: several episodes over several machines are pva_compose_videos' maxMachines`);
  if (rented.length === 0) return null;
  const name = rented[0]!;
  rentedRemotionMachine(machines, name);
  if (call.assembleOn?.trim() === name && call.hosts?.length && !call.hosts.map((h) => h.trim()).includes(name)) {
    throw new Error(`${name} is rented: it assembles only a render it also draws (put it in hosts)`);
  }
  return name;
}

/** The installation's Remotion image for the machine: use it, or build it / install at start, with what each costs. */
export function remotionImageState(libraryRoot: string, machines: Machines, name: string): EnsureResult {
  const machine = rentedRemotionMachine(machines, name);
  return ensureImage({
    machines, machine: name, recipe: remotionRecipe(machine.roles.remotion?.repo ? { repo: machine.roles.remotion.repo } : {}),
    record: join(libraryRoot, IMAGES_RELATIVE), root: DEFAULT_REPO_ROOT,
    estimate: { pricePerGbMonth: imageStoragePrice(machine.provision!.provider) },
  });
}

/** The job a build of the Remotion image is, in the ledger and its estimate. */
export const REMOTION_IMAGE_JOB = "image:remotion";

/** A build's estimate as every rented run states it: the builder's time at the machine's cap, from what remotionImageState said. */
export function remotionImageEstimate(machine: Machine, state: Extract<EnsureResult, { action: "build" | "install-at-start" }>): RentedEstimate {
  const pricePerHour = machine.provision!.maxPerHour;
  const seconds = state.estimate.seconds;
  return {
    machine: machine.name, job: REMOTION_IMAGE_JOB, units: 1, startSeconds: 0, overheadSeconds: 0, workSeconds: seconds, seconds, pricePerHour,
    usd: (seconds * pricePerHour) / 3600, terms: termsOf(machine), basis: "assumed",
  };
}

/** What building the image left: the record, the builder's time and cost, the image it replaced. */
export interface BuiltImage {
  machine: string;
  image: string;
  place: string;
  fingerprint: string;
  commit?: string;
  sizeGb?: number;
  seconds: number;
  cost: number;
  /** What keeping the image costs each month (its snapshot), in dollars; recorded in the settlement's detail too. */
  monthly: number;
  /** What the build was allowed to cost (the approved cap, within the library's budget), and so the builder's time limit. */
  ceiling: { usd: number; seconds: number };
  replaced?: { image: string; deleted: boolean; problem?: string };
  ledger: "library";
}

/**
 * Builds (or refreshes) the installation's Remotion image on the rented
 * machine: only with the cap the operator approved (`approvedUsd`, after
 * remotionImageState gave the estimate), else RentedApprovalNeeded. The
 * approved cap, within the library's budget, is reserved and is the
 * builder's time limit at the machine's cap per hour, as for every rented
 * run. The builder's cost goes to the library's ledger (no episode pays for
 * the installation's image); the builder is always deleted. It is one of
 * the process's rented runs (inFlight): once the process is closing it
 * starts nothing, and stopRentedOnExit waits for it to settle; `signal`
 * aborted before the builder starts releases the reservation.
 */
export async function buildRemotionImage(
  libraryRoot: string, machines: Machines, name: string, estimate: RentedEstimate, approvedUsd: number | undefined,
  options: { signal?: AbortSignal; onLog?: (line: string) => void } = {},
): Promise<BuiltImage> {
  rentedRemotionMachine(machines, name);
  refuseWhileUnread(libraryRoot);
  requireApproval(libraryRoot, [estimate], approvedUsd, "building the Remotion image");
  options.signal?.throwIfAborted();
  return inFlight(name, (entry) => buildApproved(libraryRoot, machines, name, estimate, approvedUsd!, options, entry));
}

async function buildApproved(
  libraryRoot: string, machines: Machines, name: string, estimate: RentedEstimate, approvedUsd: number,
  options: { signal?: AbortSignal; onLog?: (line: string) => void }, entry: InFlightRun,
): Promise<BuiltImage> {
  const machine = rentedRemotionMachine(machines, name);
  holdToEstimate(machine, estimate);
  const role = machine.roles.remotion ?? {};
  const provider = machine.provision!.provider;
  const { envelope, ledgerDir } = await resolveLibraryBudget(libraryRoot, (t) => loadYaml(t));
  const ceiling = await rentedCeiling(libraryRoot, [{ envelope, ledgerDir, share: 1 }], leastCap(estimate), approvedUsd);
  const limitSeconds = rentedTimeLimit(estimate, ceiling.usd);
  const rent = await rentDeps();
  const head = await localGit(DEFAULT_REPO_ROOT)(["rev-parse", "--short", "HEAD"]);
  const commit = head.code === 0 ? head.stdout.trim() : undefined;
  const log = options.onLog ?? (() => undefined);
  const pricePerGbMonth = imageStoragePrice(provider);
  const round = (v: number) => Math.round(v * 100) / 100;
  /** The builder's real run, from the lease: what a failed build settles at instead of the estimate. */
  let stopped: (StopReport & { lease: Lease }) | null = null;
  type Built = { ok: true; value: BuiltImage } | { ok: false; error: unknown; report: StopReport & { lease: Lease } };
  log(`building the Remotion image on ${name}: about ${Math.round(estimate.seconds)} s, $${estimate.usd.toFixed(3)} at its cap of $${estimate.pricePerHour}/h; ` +
    `$${ceiling.usd.toFixed(3)} reserved (approved $${approvedUsd}${ceiling.budgetBound ? ", within the library's budget" : ""}), the builder stopped after ${limitSeconds} s if not done`);
  const outcome = await withSpend<Built>(ledgerDir, {
    root: libraryRoot,
    episode: LIBRARY_LEDGER_REF, actor: runActor(), correlationId: runStep(), capability: RENTED_MACHINE_CAPABILITY, provider, profile: name,
    purpose: `the Remotion image built on ${name}`, estimate: { currency: "USD", micros: toMicros(ceiling.usd) }, priced: true, envelope,
    detail: {
      kind: "rented-machine", provider, machine: name, job: REMOTION_IMAGE_JOB, units: 1, unit: "library", maxPerHour: machine.provision!.maxPerHour,
      estimateSeconds: Math.round(estimate.seconds), estimateUsd: estimate.usd, approvedUsd, ceilingUsd: ceiling.usd, limitSeconds,
    },
  }, async (spend) => {
    // the process began closing, or the operator interrupted, while this build reserved: released, nothing started
    const closing = rentedClosing();
    if (closing) throw new MachineError("interrupted", `${closing}: no rented machine starts now (${name}'s builder was not started)`);
    options.signal?.throwIfAborted();
    spend.sending();
    entry.reserved = [`library ${spend.reserveId}`];
    // Kept in the lease: a builder left running is settled there when it is stopped (sergio machines stop).
    const paidBy: LeaseSpend = { ledger: ledgerRelative(libraryRoot, ledgerDir), episode: { ...LIBRARY_LEDGER_REF }, reserveId: spend.reserveId, unit: "library" };
    let built;
    try {
      built = await buildImage({
      ...rent, machines, machine: name,
      recipe: deps.imageRecipe({ ...(role.repo ? { repo: role.repo } : {}), fixed: { ...(role.concurrency ? { concurrency: role.concurrency } : {}), ...(role.browsers ? { browsers: role.browsers } : {}) } }),
      record: join(libraryRoot, IMAGES_RELATIVE), root: DEFAULT_REPO_ROOT, stateDir: join(libraryRoot, LEASES_RELATIVE), owner: "image:remotion",
      ...(commit ? { commit } : {}), ...(options.signal ? { signal: options.signal } : {}),
      // a hung install or a wait for the image bills no longer than the approved cap buys (and on AWS the builder powers itself off)
      maxSeconds: limitSeconds,
      deps: { ...(rent.deps ?? {}), log: rent.deps?.log ?? log },
      meta: { spend: paidBy, process: thisProcess() },
      onLease: (lease) => void (entry.lease = lease),
      onStopped: (report) => void (stopped = report),
      });
    } catch (e) {
      // The builder ran and was deleted (an install failure, image-left): the ledger gets its real seconds, not the estimate.
      const left = stopped as (StopReport & { lease: Lease }) | null;
      if (!left) {
        // never made (refused, or interrupted before any lease): nothing billed, the reservation released
        if (nothingMade(e, entry.lease !== null)) spend.refused();
        // Not shown deleted: it may still be billing. The reservation stays open until it is stopped, which settles its real cost.
        if (e instanceof MachineError && e.code === "lease-left") {
          spend.keepOpen();
          const lease = leaseOf(libraryRoot, spend.reserveId);
          e.message = `${e.message}. The builder may still be running: its reservation of $${ceiling.usd.toFixed(2)} stays open in the library ledger until it is stopped ` +
            `(${stopCommand(lease?.id)}), which settles what it really cost`;
        }
        throw e;
      }
      return {
        value: { ok: false, error: e, report: left }, cost: { currency: "USD", micros: toMicros(left.cost) }, providerRequestId: left.lease.id,
        detail: { type: left.lease.type, ...(left.lease.region ? { region: left.lease.region } : {}), seconds: Math.round(left.seconds * 10) / 10, pricePerHour: left.lease.pricePerHour, cost: left.cost, lease: left.lease.id, ok: false, error: e instanceof Error ? e.message.slice(0, 300) : String(e) },
      };
    }
    if (built.status !== "built") {
      spend.refused();
      throw new Error(built.reason);
    }
    const value: BuiltImage = {
      machine: name, image: built.record.image, place: built.record.place, fingerprint: built.record.fingerprint,
      ...(built.record.commit ? { commit: built.record.commit } : {}), ...(built.record.sizeGb ? { sizeGb: built.record.sizeGb } : {}),
      seconds: Math.round(built.seconds), cost: built.cost,
      monthly: round((built.record.sizeGb ?? 0) * pricePerGbMonth), ceiling: { usd: ceiling.usd, seconds: limitSeconds },
      ...(built.replaced ? { replaced: { image: built.replaced.image, deleted: built.replaced.deleted, ...(built.replaced.problem ? { problem: built.replaced.problem } : {}) } } : {}),
      ledger: "library",
    };
    return {
      value: { ok: true, value }, cost: { currency: "USD", micros: toMicros(built.cost) }, providerRequestId: built.lease.id,
      detail: {
        type: built.lease.type, ...(built.lease.region ? { region: built.lease.region } : {}), seconds: Math.round(built.seconds * 10) / 10, pricePerHour: built.lease.pricePerHour, cost: built.cost, lease: built.lease.id, image: built.record.image,
        // not part of this settlement's cost: the snapshot bills every month until the image is replaced or deleted
        recurring: { period: "month", usd: value.monthly, ...(built.record.sizeGb ? { sizeGb: built.record.sizeGb } : {}), pricePerGbMonth },
      },
    };
  }, { onLedgerError: (e) => console.warn(`spend ledger: ${e.message}`) });
  if (!outcome.ok) {
    const said = `${name}'s builder was deleted after ${Math.round(outcome.report.seconds)} s; it cost $${outcome.report.cost.toFixed(2)}, recorded in the library ledger`;
    if (outcome.error instanceof Error) {
      outcome.error.message = `${outcome.error.message} (${said})`;
      throw outcome.error;
    }
    throw new Error(`${String(outcome.error)} (${said})`);
  }
  return outcome.value;
}

/** Whether a start boots an engine that is already there (a matching recorded image, or one the file names). */
export const startsPrepared = (image: EnsureResult) => image.action === "use";

/** A rented render of `seconds` of video on the machine, before anything starts. */
export function estimateRentedRender(libraryRoot: string, machine: Machine, seconds: number, prepared: boolean): RentedEstimate {
  return estimateRented(libraryRoot, machine, prepared ? RENDER_JOB : RENDER_INSTALL_JOB, seconds, {
    startSeconds: prepared ? ASSUMED_RENTED_RENDER.imageStartSeconds : ASSUMED_RENTED_RENDER.installStartSeconds,
    secondsPerUnit: ASSUMED_RENTED_RENDER.secondsPerVideoSecond,
  });
}

/** Episodes shared out over `k` machines by length, the longest first to the least loaded. Whole episodes, never split. */
export function shareEpisodes<E extends { seconds: number }>(episodes: E[], k: number): E[][] {
  const groups: { seconds: number; items: E[] }[] = Array.from({ length: Math.max(1, Math.min(k, episodes.length)) }, () => ({ seconds: 0, items: [] }));
  for (const e of [...episodes].sort((a, b) => b.seconds - a.seconds)) {
    const least = groups.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.items.push(e);
    least.seconds += e.seconds;
  }
  return groups.map((g) => g.items).filter((g) => g.length > 0);
}

export interface RenderPlanGroup {
  episodes: ReadyEpisode[];
  seconds: number;
  estimate: RentedEstimate;
}

export interface RenderPlan {
  machine: string;
  image: EnsureResult;
  prepared: boolean;
  /** One per machine started together. */
  groups: RenderPlanGroup[];
  /** Dollars at the cap, all machines. */
  usd: number;
  /** Seconds until the last machine is done. */
  seconds: number;
  /** What the planner weighed: machines started together, time and cost of each. */
  options: { machines: number; seconds: number; cost: number }[];
  /** The operator's cap on machines started together. */
  maxMachines: number;
}

/**
 * How a batch runs on the rented machine: how many started together (the
 * planner's options within `maxMachines`, a machine more only when it cuts
 * the time by a fifth), the episodes shared out by length, each machine's estimate.
 */
export function planRentedRender(libraryRoot: string, machines: Machines, name: string, ready: ReadyEpisode[], options: { maxMachines?: number } = {}): RenderPlan {
  const machine = rentedRemotionMachine(machines, name);
  const image = remotionImageState(libraryRoot, machines, name);
  const prepared = startsPrepared(image);
  const maxMachines = Math.max(1, Math.floor(options.maxMachines ?? 1));
  const total = ready.reduce((n, e) => n + e.seconds, 0);
  const one = estimateRentedRender(libraryRoot, machine, total, prepared);
  let k = 1;
  let weighed: RenderPlan["options"] = [];
  if (total > 0 && ready.length > 1 && maxMachines > 1) {
    const profile: ExecutorProfile = {
      executor: name, job: "remotion-video-second", kind: "rented", available: true,
      unitSeconds: total > 0 ? one.workSeconds / total : ASSUMED_RENTED_RENDER.secondsPerVideoSecond,
      startSeconds: one.startSeconds, pricePerHour: one.pricePerHour, maxMachines: Math.min(maxMachines, ready.length),
    };
    const plan = planBatch(profile.job, total, [profile]);
    weighed = plan.options.map((o) => ({ machines: o.machines, seconds: o.seconds, cost: o.cost })).sort((a, b) => a.machines - b.machines);
    // From one machine up: another is taken only when it cuts the time of the choice so far by a fifth.
    let chosen = weighed[0]!;
    for (const o of weighed.slice(1)) if (o.seconds <= chosen.seconds * (1 - MIN_GAIN_PER_MACHINE)) chosen = o;
    k = chosen.machines;
  }
  const groups = shareEpisodes(ready, k).map((episodes) => {
    const seconds = episodes.reduce((n, e) => n + e.seconds, 0);
    return { episodes, seconds, estimate: estimateRentedRender(libraryRoot, machine, seconds, prepared) };
  });
  return {
    machine: name, image, prepared, groups, maxMachines,
    usd: groups.reduce((n, g) => n + g.estimate.usd, 0),
    seconds: Math.max(0, ...groups.map((g) => g.estimate.seconds)),
    options: weighed.length > 0 ? weighed : [{ machines: 1, seconds: Math.round(one.seconds), cost: Number(one.usd.toFixed(6)) }],
  };
}

/** One line on how the machine's image stands, for the estimate. */
export function imageLine(image: EnsureResult, machine = "<machine>"): string {
  if (image.action === "use") return image.source === "recorded" ? `starts from this installation's image ${image.record.image} (${image.place})` : `starts from the image the machines file names`;
  const why = image.reason === "stale" ? "the recorded image was built from another setup.sh or engine.env" : "this installation has no Remotion image for it yet";
  const build = image.action === "build"
    ? `; building one takes about ${Math.round(image.estimate.seconds / 60)} min and $${image.estimate.cost.build.toFixed(2)} once, plus $${image.estimate.cost.monthly.toFixed(2)} a month: ` +
      `the operator's to decide (ask them to run \`sergio machines image ${machine}\`, then \`sergio machines build-image ${machine}\`)`
    : image.unsupported ? `; ${image.unsupported}` : "";
  return `${why}: the engine installs at start (about ${Math.round((image.alternative?.seconds ?? image.estimate.seconds) / 60)} min more)${build}`;
}

/** What a tool says about a plan before anything starts. */
export function planLines(plan: RenderPlan): string[] {
  return [
    `${plan.groups.length} rented ${plan.machine} started together (cap ${plan.maxMachines}); ${imageLine(plan.image, plan.machine)}`,
    ...plan.groups.map((g, i) => `  machine ${i + 1}: ${g.episodes.map((e) => `${e.ref.episode} (${e.seconds} s)`).join(", ")} — ${estimateLine(g.estimate, "s of video")}`),
    `about $${plan.usd.toFixed(3)} in all, about ${Math.round(plan.seconds)} s; the cap to approve: $${centsUp(plan.groups.reduce((n, g) => n + suggestedCap(g.estimate), 0)).toFixed(2)} in all; ` +
      "each episode pays its share by its seconds of video",
  ];
}

export type RentedSummary = Omit<RentedOutcome<unknown>, "result">;

export type EpisodeOutcome =
  | { ref: RentedUnit; ok: true; render: EpisodeRender; machine: number }
  | { ref: RentedUnit; ok: false; error: string; code?: string; machine?: number; refused?: true; /** The spec was sent back (ADR-0107): what that holds, and what frees it. */ hold?: SpecHold };

export interface RentedRenderResult {
  plan: RenderPlan;
  episodes: EpisodeOutcome[];
  /** Each machine started: how long it lived, what it cost (settled per episode), whether its engine installed at start. */
  machines: (RentedSummary & { episodes: string[]; installed?: string })[];
  /** Machines that failed (the error says whether they were started and what they cost). */
  failed: { episodes: string[]; error: string; code?: string }[];
  estimateOnly?: true;
}

/** What the work runs with; tests replace them. */
export interface RentedRenderDeps {
  prepare: typeof prepareRentedEngine;
  renderEpisode: (dir: string, options: EpisodeRenderOptions) => Promise<EpisodeRender>;
  renderer: typeof sharedRenderer;
  /** The Remotion image recipe a build installs with. */
  imageRecipe: typeof remotionRecipe;
}

const defaultDeps = (): RentedRenderDeps => ({ prepare: prepareRentedEngine, renderEpisode, renderer: sharedRenderer, imageRecipe: remotionRecipe });
let deps: RentedRenderDeps = defaultDeps();

/** Replaces what rented renders run with, for tests; no argument restores the real ones. */
export function setRentedRenderDeps(next?: Partial<RentedRenderDeps>): void {
  deps = next ? { ...defaultDeps(), ...next } : defaultDeps();
}

export interface RentedRenderRequest {
  libraryRoot: string;
  machine: string;
  episodes: EpisodeJob[];
  profile?: string;
  label?: string;
  /** The machines that draw; default only the rented one. Another machine may draw beside it (a single episode's shared render). */
  hosts?: string[];
  /** Where the video is assembled; default the rented machine. */
  assembleOn?: string;
  /** The operator's cap on machines started together; default 1. */
  maxMachines?: number;
  /** Episodes rendered at once on one machine; default the machine's remotion role's episodesAtOnce, else 1 (one after the other). */
  episodesAtOnce?: number;
  /** Plan and state the estimate, start nothing. */
  estimateOnly?: boolean;
  /**
   * The cap the operator approved for the whole batch, after being told the
   * estimate and the cap. Without it, or under the estimate, nothing starts
   * (RentedApprovalNeeded); each machine gets its share, by its estimate.
   */
  approvedUsd?: number;
  /** The render-worker settings for the other machines (render-hosts.json, the machines file, ssh). */
  remote: Omit<SharedRendererOptions, "hosts" | "assembleOn" | "key" | "engines" | "onLog" | "signal" | "speedsFile">;
  speedsFile?: string;
  /** The turn of these episodes' renders (in-turn.ts), all taken before a machine starts: a refusal costs nothing. */
  turn?: <R>(episodes: readonly EpisodeJob[], task: () => Promise<R>) => Promise<R>;
  owner?: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  onProgress?: (ref: RentedUnit, progress: number) => void;
}

/** Runs `items` with at most `width` at once; every outcome kept. */
async function pool<T, R>(items: T[], width: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await run(items[i]!) };
      } catch (e) {
        out[i] = { status: "rejected", reason: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, lane));
  return out;
}

/**
 * Renders the episodes on the rented machine (or several started together),
 * each through renderEpisode as here, the machines always deleted, each
 * episode's share of each machine's cost in its own ledger.
 */
export async function renderOnRented(request: RentedRenderRequest, machines: Machines): Promise<RentedRenderResult> {
  const log = request.onLog ?? (() => undefined);
  const machine = rentedRemotionMachine(machines, request.machine);
  const role = machine.roles.remotion ?? {};
  // An episode whose spec was sent back is refused before its timeline is even decided (ADR-0107). Asked here, before a
  // machine is paid for, and not again on it: a render under way ends.
  const buildable: EpisodeJob[] = [];
  const refusedOutcomes: Extract<EpisodeOutcome, { ok: false }>[] = [];
  for (const job of request.episodes) {
    const hold = await heldBySpec(request.libraryRoot, job.ref);
    if (hold) refusedOutcomes.push({ ref: job.ref, ok: false, error: hold.message, code: hold.code, refused: true, hold });
    else buildable.push(job);
  }
  const { ready, refused } = preflightEpisodes(buildable, request.profile ? { profile: request.profile } : {});
  // What an earlier version kept of a render is taken away before a machine is paid for, not on it. An estimate takes nothing, and is refused for the same folders.
  for (const job of [...ready]) {
    try {
      await (request.estimateOnly ? requireMarkable(job.dir) : markCache(request.libraryRoot, job.dir));
    } catch (e) {
      const code = codeOf(e);
      ready.splice(ready.indexOf(job), 1);
      refused.push({ ref: job.ref, dir: job.dir, error: messageOf(e), ...(typeof code === "string" ? { code } : {}) });
    }
  }
  refusedOutcomes.push(...refused.map((r) => ({ ref: r.ref, ok: false as const, error: r.error, ...(r.code ? { code: r.code } : {}), refused: true as const })));
  for (const r of refusedOutcomes) log(`${nameOf(r.ref)} is not rendered: ${r.error}`);
  const plan = planRentedRender(request.libraryRoot, machines, request.machine, ready, request.maxMachines !== undefined ? { maxMachines: request.maxMachines } : {});
  if (ready.length === 0) return { plan, episodes: refusedOutcomes, machines: [], failed: [] };
  for (const line of planLines(plan)) log(line);
  // The cap it says is of the machine as it is now: the render is held to it.
  if (request.estimateOnly) noteAsked(request.libraryRoot, plan.groups.map((g) => g.estimate));
  if (request.estimateOnly) return { plan, episodes: refusedOutcomes, machines: [], failed: [], estimateOnly: true };
  // What comes back is audited here, once the machines are paid for.
  await needsFfmpeg("a render is checked", { probe: true });
  // Nothing starts without the operator's cap for the whole batch.
  requireApproval(request.libraryRoot, plan.groups.map((g) => g.estimate), request.approvedUsd, ready.length > 1 ? `rendering ${ready.length} episodes` : "this render");
  const approved = request.approvedUsd!;

  const hosts = request.hosts?.length ? request.hosts : [request.machine];
  const assembleOn = request.assembleOn ?? request.machine;
  const atOnce = Math.max(1, Math.floor(request.episodesAtOnce ?? role.episodesAtOnce ?? 1));
  const turn = request.turn ?? (async <R>(_episodes: readonly EpisodeJob[], task: () => Promise<R>) => task());
  const outcomes = new Map<string, EpisodeOutcome>();
  const started: RentedRenderResult["machines"] = [];
  const failed: RentedRenderResult["failed"] = [];

  await turn(ready, () => Promise.all(plan.groups.map(async (group, index) => {
    const names = group.episodes.map((e) => nameOf(e.ref));
    try {
      const outcome = await runRented({
        libraryRoot: request.libraryRoot, machine: request.machine, job: group.estimate.job, units: group.seconds, unitName: "s of video",
        split: group.episodes.map((e) => ({ unit: e.ref, weight: e.seconds })), estimate: group.estimate,
        // each machine its share of the approved cap, by its estimate: at least its estimate when the whole is
        approvedUsd: plan.usd > 0 ? (approved * group.estimate.usd) / plan.usd : approved,
        recipe: "remotion", ...("fingerprint" in plan.image ? { fingerprint: plan.image.fingerprint } : {}),
        owner: request.owner ?? `render:${names.length === 1 ? names[0] : `${names.length} episodes`}`,
        ...(request.signal ? { signal: request.signal } : {}), onLog: log,
        work: async (session) => {
          const target = rentedTarget(machine.name, { destination: session.destination, port: session.address.port, lease: session.lease }, role);
          log(`${machine.name} is up (${session.lease.type}${session.lease.region ? `, ${session.lease.region}` : ""}, $${session.lease.pricePerHour}/h, ${session.lease.image ? `image ${session.lease.image.source}` : "base image"})`);
          const prepared: PreparedEngine = await deps.prepare({
            exec: session.exec, target, ...(session.lease.image ? { image: session.lease.image } : {}),
            fixed: { ...(role.concurrency ? { concurrency: role.concurrency } : {}), ...(role.browsers ? { browsers: role.browsers } : {}) },
            onLog: log, signal: session.signal,
          });
          session.ready();
          const engines = { [machine.name]: { target, exec: session.exec } };
          const settings = await studioEnvironment();
          const settled = await pool(group.episodes, atOnce, (episode) => deps.renderEpisode(episode.dir, {
            episodeRef: episode.ref, by: runBy(), specAsked: true, env: settings,
            ...(request.profile ? { profile: request.profile } : {}),
            ...(request.label ? { label: request.label } : {}),
            render: deps.renderer({
              ...request.remote, key: nameOf(episode.ref), hosts, assembleOn, engines,
              ...(request.speedsFile ? { speedsFile: request.speedsFile } : {}),
              onLog: (line) => log(`${episode.ref.episode}: ${line}`), signal: session.signal,
            }),
            onProgress: (p) => request.onProgress?.(episode.ref, p),
          }));
          const warm = await prepared.warm;
          if (!warm.skipped) log(`${machine.name}: disk warm-up ${warm.ok ? "done" : "failed (only slower)"} in ${Math.round(warm.seconds)} s`);
          return { settled, installed: prepared.installed };
        },
      });
      const { result, ...summary } = outcome;
      started.push({ ...summary, episodes: names, ...(result.installed ? { installed: result.installed } : {}) });
      result.settled.forEach((s, i) => {
        const ref = group.episodes[i]!.ref;
        outcomes.set(nameOf(ref), s.status === "fulfilled"
          ? { ref, ok: true, render: s.value, machine: index + 1 }
          : { ref, ok: false, error: messageOf(s.reason), ...(typeof codeOf(s.reason) === "string" ? { code: codeOf(s.reason) as string } : {}), machine: index + 1 });
      });
    } catch (e) {
      const code = codeOf(e);
      failed.push({ episodes: names, error: messageOf(e), ...(typeof code === "string" ? { code } : {}) });
      for (const episode of group.episodes) {
        outcomes.set(nameOf(episode.ref), { ref: episode.ref, ok: false, error: messageOf(e), ...(typeof code === "string" ? { code } : {}), machine: index + 1 });
      }
    }
  })));

  const ordered = request.episodes.map((e) => outcomes.get(nameOf(e.ref)) ?? refusedOutcomes.find((r) => nameOf(r.ref) === nameOf(e.ref))!).filter(Boolean);
  return { plan, episodes: ordered, machines: started, failed };
}

/** What a tool says about one episode's render, as pva_compose_video says it. */
export function renderedLines(render: EpisodeRender): string[] {
  const mb = (render.result.sizeBytes / 1024 / 1024).toFixed(1);
  const engine = (render.result as Partial<SharedRenderResult>).engine;
  const where = engine?.shares
    ? `shared: ${engine.shares.some((s) => s.runs.length > 0)
      ? engine.shares.filter((s) => s.runs.length > 0).map((s) => `${s.host} ${s.runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(",")} s in ${s.seconds.toFixed(0)} s`).join(", ")
      : "every second from the cache, none drawn"}; joined on ${engine.assembler}, ${engine.sentFiles} file(s) sent`
    : `${render.concurrency} Chrome tab(s)`;
  return [
    `✅ output/${render.renderId}.mp4 — ${render.result.durationSeconds.toFixed(1)}s, ${mb}MB, ${render.result.profile}, ${where}`,
    ...(engine?.warnings ?? []).map((w) => `⚠️ shared render: ${w}`),
    render.rebuilt ? `timeline rebuilt: ${render.rebuilt}` : `rendered ${EDIT_TIMELINE_PATH} as it stands`,
    ...(render.compiledBy
      ? [`compiled by ${render.compiledBy.compiler} from episode-spec.json revision ${render.compiledBy.revision}${render.compiledBy.editedByHand ? ", then edited by hand" : ""}`]
      : []),
    ...(render.backup ? [`previous timeline kept as ${render.backup}`] : []),
    ...render.warnings.map((w) => `⚠️ ${w}`),
  ];
}

/** One line per machine started: what it was, how long, what it cost, how it was shared. */
export function machineLines(result: RentedRenderResult): string[] {
  return result.machines.map((m) => `rented ${m.machine} (${m.provider} ${m.type}${m.region ? `, ${m.region}` : ""}, $${m.pricePerHour}/h): up ${Math.round(m.seconds)} s` +
    `${m.startSeconds !== undefined ? `, ready after ${Math.round(m.startSeconds)} s` : ""}${m.installed ? ` (${m.installed})` : ""}, cost $${m.cost.toFixed(4)} ` +
    `shared by ${m.episodes.length} episode(s) in their ledgers; deleted`);
}
