// ---------------------------------------------------------------------------
// Paid calls go through the episode's spend ledger (avg-91o)
// ---------------------------------------------------------------------------
// `pva_generate_image` (fal) and `pva_generate_minimax_h3_video` used to call
// the provider directly: no reservation, no record, no cap. An episode that
// bought forty images reported $0, and nothing would have stopped the forty-
// first at any price.
//
// Every paid call now reserves its estimate in the journal before the request
// leaves and settles it after (`withSpend` in @studio/contracts). The estimate
// is what the rule in the provider's profile makes of the request (ADR-0089);
// a model with no profile has no price, which is refused under a budget
// (nothing to check against the cap) and recorded as unpriced without one.
//
// A call the operator's subscription covers (pictures through openai-codex,
// on a ChatGPT plan) charges nothing per call: `includedCall` records it at
// zero and holds it to no budget.
//
// This keeps the TOOLS honest. Pi's environment still holds FAL_KEY, so a
// `curl` from its shell reaches fal with no reservation — that is the
// same-user boundary avg-qr4.8 owns, and nothing here pretends otherwise.
// ---------------------------------------------------------------------------

import { load as loadYaml } from "js-yaml";
import { listProfiles, priceOf, type MeasuredInput, type PricedProfile } from "@av/fal-media";
import {
  SpendRefused, withSpend, budgetLedgerDir, releaseSpend, resolveBudgetEnvelope, settleSpend, toMicros,
  type Money, type SpendCall,
} from "@studio/contracts/src/budget.mjs";

import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { heard } from "./coded-refusal.js";
import { filesIn, madeFor, owe, withStagingTaken } from "./paid-work.js";
import { runActor, runStep } from "./run-context.js";

export type { SpendCall };

export interface PaidCallTarget {
  libraryRoot: string;
  channel: string;
  series: string;
  episode: string;
}

export interface PaidCall {
  capability: string;
  provider: string;
  /** A fal profile id or endpoint id. */
  model: string;
  /** What the call is for, in a few words: "image s3", "clip shot-2". */
  purpose: string;
  /** The model chosen for it, and why (ADR-0096): the line that closes the spend says it, failed or not. */
  binding?: ModelBinding | Readonly<Record<string, unknown>> | undefined;
  /** What the reservation is of, for who finds it later. */
  detail?: Record<string, unknown>;
  /** What it is expected to cost. Without one: what fal's default request of the model costs. */
  estimate?: Estimate;
}

/** What a call is expected to cost, as the ledger reserves it. */
export interface Estimate {
  estimate: Money;
  /** False when nobody knows: `estimate` is then zero, and stands for nothing. */
  priced: boolean;
  profile: string;
  /** Why the price is not known; or, of a known one, what about it is not certain. */
  note?: string;
}

/**
 * A call and its price, before anyone says what it is for. A paid tool and
 * pva_estimate_cost (cost-tools.ts) take it from the same function, so what
 * is estimated is what is reserved (ADR-0086). "included": the operator's
 * subscription covers it (`includedCall`), and the ledger reserves nothing.
 */
export interface PricedCall {
  capability: string;
  provider: string;
  model: string;
  estimate: Estimate | "included";
}

/** A PricedCall that is paid by the call. */
export type PaidPrice = PricedCall & { estimate: Estimate };

/** A known price in dollars, as a provider's profile gives it, on the call it is for. */
export function pricedInUsd(call: { capability: string; provider: string; model: string }, usd: number, profile = call.model): PaidPrice {
  return { ...call, estimate: { estimate: { currency: "USD", micros: toMicros(usd) }, priced: true, profile } };
}

/** How the ledger names a call the subscription covers. */
export const includedProfile = (model: string): string => `${model} (subscription)`;

/**
 * What a request to a fal model costs, from the price rule in its profile and
 * the parameters the request is sent with — or that nobody knows, and why.
 * `measured` is for a price that turns on what no parameter says.
 */
export function falEstimate(model: string | PricedProfile, parameters: Readonly<Record<string, unknown>> = {}, measured?: MeasuredInput): Estimate {
  const profile = typeof model === "string" ? listProfiles().find((p) => p.profileId === model || p.endpointId === model) : model;
  if (!profile) {
    return { estimate: { currency: "USD", micros: 0 }, priced: false, profile: model as string, note: "the studio has no profile of this model, which is where a price is written" };
  }
  const price = priceOf(profile, parameters, measured);
  const note = price.known ? price.note : price.reason;
  return {
    estimate: { currency: price.currency, micros: price.known ? toMicros(price.amount) : 0 },
    priced: price.known,
    profile: profile.profileId,
    ...(note ? { note } : {}),
  };
}

/** A call to a fal endpoint the studio has a profile of, and the price of the request it is sent. */
export function falCall(capability: string, profile: PricedProfile, parameters: Readonly<Record<string, unknown>>, measured?: MeasuredInput): PaidPrice {
  return { capability, provider: "fal", model: profile.profileId, estimate: falEstimate(profile, parameters, measured) };
}

/**
 * Reserve, perform, settle. `perform` marks `call.sending()` just before the
 * request leaves and `call.refused()` when the provider rejects it; it
 * returns the value and, when the provider says, what it charged; and in
 * `made`, where the value holds more than what was made, that part of it
 * (with `sent`, the request, when the provider repeats it).
 *
 * Throws `SpendRefused` without calling `perform` when the budget says no;
 * the tool turns that into its error, with the figures in the message.
 */
export async function paidCall<T>(
  target: PaidCallTarget,
  call: PaidCall,
  perform: (spend: SpendCall) => Promise<{ value: T; cost?: Money | null; providerRequestId?: string; made?: unknown; sent?: unknown }>,
): Promise<T> {
  return heard(() => paidOn(target, call, perform));
}

async function paidOn<T>(target: PaidCallTarget, call: PaidCall, perform: Parameters<typeof paidCall<T>>[2]): Promise<T> {
  const ref = { channel: target.channel, series: target.series, episode: target.episode };
  // The ledger is the episode's journal; in a film, the journal of the level that declares the budget.
  const { envelope, ledgerDir: dir } = await resolveBudgetEnvelope(target.libraryRoot, ref, (text) => loadYaml(text));
  const { estimate, priced, profile, note } = call.estimate ?? falEstimate(call.model);
  const unit = episodePath(target.libraryRoot, target.channel, target.series, target.episode);
  // A place to work in the unit first, proven: refused, nothing is reserved or asked. What is answered is then owed (paid-work.ts).
  return withStagingTaken([unit], () => withSpend(dir, {
    root: target.libraryRoot,
    episode: ref, actor: runActor(), correlationId: runStep(),
    capability: call.capability, provider: call.provider, profile, purpose: call.purpose,
    binding: call.binding, ...(call.detail ? { detail: call.detail } : {}), estimate, priced, envelope, ...(!priced && note ? { unpricedBecause: note } : {}),
  }, (spend) => answered(unit, call.purpose, spend, perform), {
    // The work happened and its output is on disk; the reservation stays
    // open, so the budget keeps counting it until someone looks.
    onLedgerError: (e) => console.warn(`spend ledger: ${e.message}`),
  }));
}

/** Perform a call, and owe what it answers; of one that broke off once it was sent, the request it is known by. */
async function answered<T, R extends { value: T; providerRequestId?: string; made?: unknown; sent?: unknown }>(unit: string, what: string, spend: SpendCall, perform: (spend: SpendCall) => Promise<R>): Promise<R> {
  let refused = false;
  const watched: SpendCall = { ...spend, sending: () => spend.sending(), refused: () => { refused = true; spend.refused(); } };
  try {
    const answer = await perform(watched);
    owe({ dir: unit, what, requestId: answer.providerRequestId, files: filesIn(answer.made ?? answer.value, what, answer.sent) });
    return answer;
  } catch (error) {
    const requestId = (error as { requestId?: unknown } | null)?.requestId;
    if (!refused && typeof requestId === "string") owe({ dir: unit, what, requestId, files: [] });
    throw error;
  }
}

/**
 * A call the operator's subscription covers: nothing is charged per call.
 *
 * It is on the ledger all the same, at zero and named as the subscription's,
 * so the episode's record says how its pictures were made and "free" is not
 * "unrecorded". It is never held to the budget — a budget caps money, and
 * this spends none — and a ledger that cannot be written does not stop it:
 * refusing free work over bookkeeping would cost the operator a picture to
 * protect nothing.
 *
 * A provider that bills per call is not this: that goes through `paidCall`.
 */
export async function includedCall<T>(
  target: PaidCallTarget,
  call: Omit<PaidCall, "estimate">,
  /** `reserveId`: the line it is recorded on; none when the ledger could not be written. */
  perform: (reserveId?: string) => Promise<T>,
): Promise<T> {
  const ref = { channel: target.channel, series: target.series, episode: target.episode };
  const warn = (e: Error): void => console.warn(`spend ledger: ${e.message}`);
  // Settings nobody can read stop what is paid, and not this: it is drawn, with no line on a ledger that cannot be told.
  const budget = await resolveBudgetEnvelope(target.libraryRoot, ref, (text) => loadYaml(text)).catch((error: Error) => void warn(error));
  const nothing: Money = { currency: budget?.envelope?.currency ?? "USD", micros: 0 };
  let reached = false;
  const unit = episodePath(target.libraryRoot, target.channel, target.series, target.episode);
  const drawn = (reserveId?: string) => madeFor(unit, call.purpose, () => perform(reserveId));
  return withStagingTaken([unit], async () => {
    if (!budget) return drawn();
    try {
      return await withSpend(budget.ledgerDir, {
        root: target.libraryRoot,
        episode: ref, actor: runActor(), correlationId: runStep(),
        capability: call.capability, provider: call.provider, profile: includedProfile(call.model), purpose: call.purpose, binding: call.binding,
        // No envelope: there is no price to hold against a limit.
        estimate: nothing, priced: true, envelope: null,
      }, async (spend) => {
        reached = true;
        // `sending()` is never marked: a failure here charged nothing, so the
        // reservation is released, not settled.
        return { value: await drawn(spend.reserveId), cost: nothing };
      }, { onLedgerError: warn });
    } catch (error) {
      if (!(error instanceof SpendRefused) || reached) throw error;
      warn(error);
      return drawn();
    }
  });
}

/** A provider's cost report as ledger money, or null when it sent none. */
export function providerCost(cost: { amount: number; currency: string } | null | undefined): Money | null {
  if (!cost || typeof cost.amount !== "number" || !Number.isFinite(cost.amount) || cost.amount < 0) return null;
  return { currency: cost.currency, micros: toMicros(cost.amount) };
}

/**
 * Settle a reservation that a call left open: its process ended while it
 * waited on a long job, so nothing closed it, and the budget went on counting
 * it. Whoever collects that job later closes it here, at what it cost.
 *
 * True when it was open and is now settled; false when it had been closed
 * already, which is the ordinary case and no error.
 */
export async function settleLeftOpen(
  target: PaidCallTarget,
  reserveId: string,
  cost: Money,
  basis: "provider" | "estimate",
  providerRequestId?: string,
  binding?: ModelBinding,
): Promise<boolean> {
  const ref = { channel: target.channel, series: target.series, episode: target.episode };
  const { ledgerDir } = await resolveBudgetEnvelope(target.libraryRoot, ref, (text) => loadYaml(text));
  const result = await settleSpend(ledgerDir, { root: target.libraryRoot, episode: ref, actor: runActor(), correlationId: runStep(), reserveId, cost, basis, binding, ...(providerRequestId ? { providerRequestId } : {}) });
  return result.ok;
}

/** Throw unless the settings a budget is read from can be read, as a paid call does: for work that goes on, on a reservation there is, and is about to be asked for. */
export async function budgetToBeRead({ libraryRoot, channel, series, episode }: PaidCallTarget): Promise<void> {
  await heard(() => resolveBudgetEnvelope(libraryRoot, { channel, series, episode }, (text) => loadYaml(text)));
}

/**
 * Close a reservation of a series' episode that is over: at `cost`, or, with
 * null, given back for `why`. Its ledger is its own journal, whatever its
 * settings say or whether they can be read. Null when it is closed, now or
 * before; else why it is not.
 */
export async function closeOver({ libraryRoot, ...episode }: PaidCallTarget, reserveId: string, cost: Money | null, why: string, extra: { providerRequestId?: string | undefined; binding?: ModelBinding | undefined; /** Of a cost, what its line says besides. */ detail?: Record<string, unknown> | undefined } = {}): Promise<string | null> {
  const dir = budgetLedgerDir(libraryRoot, episode);
  const line = { root: libraryRoot, episode, actor: runActor(), correlationId: runStep(), reserveId, binding: extra.binding };
  const closed = cost
    ? await settleSpend(dir, { ...line, cost, basis: "estimate", ...(extra.providerRequestId ? { providerRequestId: extra.providerRequestId } : {}), ...(extra.detail ? { detail: extra.detail } : {}) })
    : await releaseSpend(dir, { ...line, reason: why });
  return closed.ok || closed.code === "BUDGET_NOT_OPEN" ? null : closed.reason;
}
