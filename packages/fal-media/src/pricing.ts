// ─── What a request costs ─────────────────────────────────────────────
// One function reads the price rule of a profile (ADR-0089). A reservation,
// an estimate and a tool's message all ask it, so they cannot disagree, and a
// new model's price is data in its profile. A rule that could price a call at
// nothing, or at a number nobody meant, is refused where it is written.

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

const above0 = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value > 0;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isDay = (value: unknown): boolean =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

/** What is wrong with a rule, as "field what it must be", or null. */
function ruleProblem(rule: unknown): string | null {
  if (!isObject(rule)) return "rule must be an object";
  const amount = (at: string, value: unknown) => (above0(value) ? null : `${at} must be a finite number above zero, not ${String(value)}`);
  const name = (at: string, value: unknown) => (typeof value === "string" && value ? null : `${at} must name a parameter`);
  const table = (at: string, value: unknown, row: (at: string, value: unknown) => string | null) =>
    !isObject(value) || Object.keys(value).length === 0 ? `${at} must have at least one entry`
      : Object.entries(value).map(([key, entry]) => row(`${at}.${key}`, entry)).find((p) => p !== null) ?? null;
  const pixels = (at: string, value: unknown) =>
    Array.isArray(value) && value.length === 2 && value.every((side) => Number.isInteger(side) && side > 0) ? null : `${at} must be a width and a height in pixels above zero`;
  const ruleAmount = (value: unknown) =>
    isObject(value) ? name("rule.amount.parameter", value["parameter"]) ?? table("rule.amount.amounts", value["amounts"], amount) : amount("rule.amount", value);
  const times = rule["times"] === undefined ? null : name("rule.times", rule["times"]);

  switch (rule["per"]) {
    case "request": {
      const extras = rule["extras"] ?? [];
      if (!Array.isArray(extras)) return "rule.extras must be a list";
      return ruleAmount(rule["amount"]) ?? times ?? extras.map((extra: unknown, i) => {
        const { when, add } = isObject(extra) ? extra : {};
        return table(`rule.extras.${i}.when`, when, () => null) ?? amount(`rule.extras.${i}.add`, add);
      }).find((p) => p !== null) ?? null;
    }
    case "second": {
      const { seconds, longer, beyond } = rule;
      if (!isObject(seconds)) return "rule.seconds must say where the seconds come from";
      return ruleAmount(rule["amount"])
        ?? ("measured" in seconds ? name("rule.seconds.measured", seconds["measured"]) ?? amount("rule.seconds.least", seconds["least"]) : name("rule.seconds.parameter", seconds["parameter"]))
        ?? (longer === undefined ? null : !isObject(longer) ? "rule.longer must be an object"
          : amount("rule.longer.overSeconds", longer["overSeconds"]) ?? amount("rule.longer.multiplier", longer["multiplier"]))
        ?? (beyond === undefined ? null : !isObject(beyond) ? "rule.beyond must be an object"
          : name("rule.beyond.parameter", beyond["parameter"])
            ?? (Number.isInteger(beyond["free"]) && (beyond["free"] as number) >= 0 ? null : "rule.beyond.free must be a whole number from 0")
            ?? amount("rule.beyond.add", beyond["add"]));
    }
    case "megapixel": {
      const { size } = rule;
      if (!isObject(size)) return "rule.size must name a parameter and its sizes";
      return amount("rule.amount", rule["amount"]) ?? times ?? name("rule.size.parameter", size["parameter"]) ?? table("rule.size.pixels", size["pixels"], pixels);
    }
    case "token":
      return rule["reserve"] === undefined ? null : amount("rule.reserve", rule["reserve"]);
    default:
      return `rule.per must be request, second, megapixel or token, not ${String(rule["per"])}`;
  }
}

/** Refuses a price a profile must not be defined with, naming the profile and the field. */
export function checkPricing(profileId: string, pricing: PriceDeclaration): void {
  const { rule, currency, source, unverified } = (isObject(pricing) ? pricing : {}) as Partial<PriceDeclaration>;
  const problem = ruleProblem(rule)
    ?? (typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? null : "currency must be a three-letter code")
    ?? (source?.readOn === null || isDay(source?.readOn) ? null : "source.readOn must be the day the price was read (YYYY-MM-DD), or null for one nobody has read")
    ?? (typeof source?.from === "string" && source.from ? null : "source.from must say where the price was read")
    ?? (source!.readOn === null && !unverified ? "unverified must say that nobody has read this price, as source.readOn is null" : null);
  if (problem) throw new FalValidationError(`${profileId}: pricing.${problem}`, { profileId });
}

const PIXELS_PER_MEGAPIXEL = 1_000_000;

/** To the millionth, which is what a ledger counts in: 0.1 + 0.2 is 0.3. */
const toTheMillionth = (amount: number): number => Math.round(amount * 1e6) / 1e6;

/**
 * What these parameters cost on this endpoint. Checks nothing else about them.
 * Every fal call is paid, so it never answers zero: a rule it cannot use is a
 * price that is not known.
 */
export function priceOf(
  profile: PricedProfile,
  parameters: Readonly<Record<string, unknown>> = {},
  measured: MeasuredInput = {},
): PriceAnswer {
  const { rule, currency, unverified } = profile.pricing;
  const valueOf = (name: string): unknown =>
    parameters[name] ?? profile.parameterSchema.find((field) => field.name === name)?.defaultValue;
  try {
    const problem = ruleProblem(rule);
    if (problem) throw new NotKnown(`has a price that cannot be used: ${problem}`);
    const { amount, notes } = apply(rule, valueOf, measured);
    if (!above0(toTheMillionth(amount))) throw new NotKnown(`has a price that comes to ${amount}, which is no price`);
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
      return { amount: amountOf(rule.amount, valueOf) * seconds * multiplier + added(rule.beyond, valueOf), notes: [] };
    }
    case "megapixel": {
      const [width, height] = entry(rule.size.pixels, rule.size.parameter, valueOf);
      const megapixels = Math.ceil((width * height) / PIXELS_PER_MEGAPIXEL);
      return {
        amount: rule.amount * megapixels * outputs(rule.times, valueOf),
        notes: [`${width}×${height} is counted as ${megapixels} ${megapixels === 1 ? "megapixel" : "megapixels"}, rounded up as fal bills them`],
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

function added(beyond: Extract<PriceRule, { per: "second" }>["beyond"], valueOf: ValueOf): number {
  if (!beyond) return 0;
  const items = valueOf(beyond.parameter) ?? [];
  if (!Array.isArray(items)) throw new NotKnown(`is priced by how many ${beyond.parameter} there are, and that is not a list`);
  return Math.max(0, items.length - beyond.free) * beyond.add;
}

function outputs(times: string | undefined, valueOf: ValueOf): number {
  if (times === undefined) return 1;
  const count = valueOf(times);
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new NotKnown(`is priced by the output, and ${times} is ${String(count)}`);
  return count;
}

/** An amount as a person reads it. */
export const dollars = (amount: number, currency: string): string => (currency === "USD" ? `$${toTheMillionth(amount)}` : `${toTheMillionth(amount)} ${currency}`);

/** The rule as a person reads it, for a tool's description: every amount in it is the profile's, and written nowhere else. */
export function describePrice(profile: PricedProfile): string {
  const { rule, currency, unverified } = profile.pricing;
  const money = (amount: number) => dollars(amount, currency);
  const amounts = (amount: RuleAmount, each: string) => (typeof amount === "number" ? `${money(amount)} ${each}`
    : `${Object.entries(amount.amounts).map(([value, one]) => `${money(one)} at ${amount.parameter} ${value}`).join(", ")}, ${each}`);
  const said = (() => {
    switch (rule.per) {
      case "request": return [amounts(rule.amount, rule.times ? "each" : "a call"),
        ...(rule.extras ?? []).map(({ when, add }) => `+${money(add)} with ${Object.entries(when).map(([name, value]) => `${name} ${String(value)}`).join(" and ")}`)];
      case "second": return [amounts(rule.amount, "a second"),
        ...(rule.longer ? [`${rule.longer.multiplier} times as much over ${rule.longer.overSeconds} s`] : []),
        ...(rule.beyond ? [`+${money(rule.beyond.add)} for each of ${rule.beyond.parameter} past ${rule.beyond.free}`] : [])];
      case "megapixel": return [`${money(rule.amount)} a megapixel`];
      case "token": return [rule.reserve === undefined ? "a price known only after the call" : `up to ${money(rule.reserve)} held, and what it used charged`];
    }
  })();
  return [said.join("; "), ...(unverified ? [unverified] : [])].join(". ");
}
