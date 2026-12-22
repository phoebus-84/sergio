// ─── What a request costs ─────────────────────────────────────────────
// One function reads the price rule of a profile (ADR-0089). A reservation,
// an estimate and a tool's message all ask it, so they cannot disagree, and a
// new model's price is data in its profile.

import type { EndpointProfile, PriceDeclaration, PriceRule, RuleAmount } from "./types.js";
import { FalValidationError } from "./errors.js";

/** What a request costs, or that it is not known, and why. */
export type PriceAnswer =
  | {
      readonly known: true;
      readonly amount: number;
      readonly currency: string;
      /** What is not certain about the amount, as a sentence. */
      readonly note?: string;
    }
  | { readonly known: false; readonly currency: string; readonly reason: string };

/** What the caller measured, for a price that turns on something no parameter says (the length of an audio). */
export interface MeasuredInput {
  readonly seconds?: number;
}

/** The part of a profile a price is read from. */
export type PricedProfile = Pick<EndpointProfile, "profileId" | "parameterSchema"> & { readonly pricing: PriceDeclaration };

/** Why a price is not known; never leaves this file. */
class NotKnown extends Error {}

const PIXELS_PER_MEGAPIXEL = 1_000_000;

/** To the millionth, which is what a ledger counts in: 0.1 + 0.2 is 0.3. */
const toTheMillionth = (amount: number): number => Math.round(amount * 1e6) / 1e6;

/** What these parameters cost on this endpoint. Checks nothing else about them. */
export function priceOf(
  profile: PricedProfile,
  parameters: Readonly<Record<string, unknown>> = {},
  measured: MeasuredInput = {},
): PriceAnswer {
  const { rule, currency, unverified } = profile.pricing;
  const valueOf = (name: string): unknown =>
    parameters[name] ?? profile.parameterSchema.find((field) => field.name === name)?.defaultValue;
  try {
    const { amount, notes } = apply(rule, valueOf, measured);
    const note = [...notes, ...(unverified ? [unverified] : [])].join(". ");
    return { known: true, amount: toTheMillionth(amount), currency, ...(note ? { note } : {}) };
  } catch (e) {
    if (!(e instanceof NotKnown)) throw e;
    return { known: false, currency, reason: `${profile.profileId} ${e.message}` };
  }
}

/** The amount alone, for a request whose price has to be known: throws, saying why, when it is not. */
export function requirePrice(profile: PricedProfile, parameters: Readonly<Record<string, unknown>> = {}, measured: MeasuredInput = {}): number {
  const price = priceOf(profile, parameters, measured);
  if (!price.known) throw new FalValidationError(price.reason, { profileId: profile.profileId });
  return price.amount;
}

/** What the default request of an endpoint costs, at the least a caller can measure. */
export function defaultPrice(profile: PricedProfile): number | null {
  const { rule } = profile.pricing;
  const price = priceOf(profile, {}, rule.per === "second" && "least" in rule.seconds ? { seconds: rule.seconds.least } : {});
  return price.known ? price.amount : null;
}

/** What a finished call is counted at when fal did not say what it charged: its price, else the default request's, else nothing. */
export function countedPrice(profile: EndpointProfile, parameters: Readonly<Record<string, unknown>>): number {
  const price = priceOf(profile, parameters);
  return price.known ? price.amount : profile.pricing.estimatedUnitCost ?? 0;
}

type ValueOf = (parameter: string) => unknown;

function apply(rule: PriceRule, valueOf: ValueOf, measured: MeasuredInput): { amount: number; notes: string[] } {
  switch (rule.per) {
    case "request": {
      const extras = (rule.extras ?? [])
        .filter(({ when }) => Object.entries(when).every(([name, value]) => valueOf(name) === value))
        .reduce((sum, { add }) => sum + add, 0);
      return { amount: (amountOf(rule.amount, valueOf) + extras) * outputs(rule.times, valueOf), notes: [] };
    }
    case "second": {
      const seconds = "parameter" in rule.seconds ? valueOf(rule.seconds.parameter) : measured.seconds;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new NotKnown(`is priced by the second, and ${"parameter" in rule.seconds ? rule.seconds.parameter : `the length of ${rule.seconds.measured}`} is ${String(seconds)}`);
      }
      const multiplier = rule.longer && seconds > rule.longer.overSeconds ? rule.longer.multiplier : 1;
      return { amount: amountOf(rule.amount, valueOf) * seconds * multiplier, notes: [] };
    }
    case "megapixel": {
      const [width, height] = entry(rule.size.pixels, rule.size.parameter, valueOf);
      const megapixels = Math.ceil((width * height) / PIXELS_PER_MEGAPIXEL);
      return {
        amount: rule.amount * megapixels * outputs(rule.times, valueOf),
        notes: [`${width}×${height} is counted as ${megapixels} ${megapixels === 1 ? "megapixel" : "megapixels"}, rounded up`],
      };
    }
    case "token":
      if (rule.reserve === undefined) throw new NotKnown("is paid by the token: what a call costs is not known before it is made");
      return { amount: rule.reserve, notes: ["it is paid by the token, so this is what is held for it, not what it will cost"] };
  }
}

const amountOf = (amount: RuleAmount, valueOf: ValueOf): number =>
  typeof amount === "number" ? amount : entry(amount.amounts, amount.parameter, valueOf);

/** The row of a table that a parameter's value names. */
function entry<T>(table: Readonly<Record<string, T>>, parameter: string, valueOf: ValueOf): T {
  const value = String(valueOf(parameter));
  if (!Object.hasOwn(table, value)) throw new NotKnown(`has no price for ${parameter} ${value}: it has one for ${Object.keys(table).join(", ")}`);
  return table[value]!;
}

function outputs(times: string | undefined, valueOf: ValueOf): number {
  if (times === undefined) return 1;
  const count = valueOf(times);
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new NotKnown(`is priced by the output, and ${times} is ${String(count)}`);
  return count;
}
