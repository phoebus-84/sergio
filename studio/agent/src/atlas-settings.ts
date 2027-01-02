// What the operator states of their World Labs account: read by the tools that
// make a place, and by the list of models for its prices, which loads none of
// them for it.

import { join } from "node:path";
import { PRICE_KEYS, type OperatorCredits, type PriceKey } from "@av/worldlabs-atlas";
import { HeldUnread, askHeldTextSync } from "@studio/contracts/src/held-files.mjs";

/** The operator's account, as far as it is not a secret: beside the other providers' files. */
export const ATLAS_SETTINGS_RELATIVE = join(".render", "worldlabs-atlas.json");
const DEFAULT_MAX_WAIT_MINUTES = 45;

export interface AtlasSettings {
  /** The plan the key belongs to, as the operator states it: the API does not say. */
  plan: "paid" | "free" | null;
  /** Prices from the account's rate card, in credits. */
  credits: OperatorCredits;
  maxWaitMinutes: number;
  /** What in the file could not be used. */
  problems: string[];
  /** Why no paid step begins by this file: it is there and cannot be read, or a price in it is none, so what a person meant to be set aside is not known (ADR-0115). */
  unusable?: string;
}

/**
 * library/.render/worldlabs-atlas.json, or what holds without it. It is a
 * person's file: its prices raise the published ones and never lower them, and
 * 0 is a price not known (@av/worldlabs-atlas pricing.ts). Never throws: a
 * broken file is said (`problems`), and stops what is paid (`unusable`).
 */
export function readAtlasSettings(libraryRoot: string): AtlasSettings {
  const settings: AtlasSettings = { plan: null, credits: {}, maxWaitMinutes: DEFAULT_MAX_WAIT_MINUTES, problems: [] };
  const file = join(libraryRoot, ATLAS_SETTINGS_RELATIVE);
  const broken = (why: string) => {
    settings.problems.push(why);
    settings.unusable ??= why.startsWith(ATLAS_SETTINGS_RELATIVE) ? why : `${ATLAS_SETTINGS_RELATIVE}: ${why}`;
  };
  let raw: Record<string, unknown>;
  try {
    const text = askHeldTextSync("settings", file, ATLAS_SETTINGS_RELATIVE);
    // Only a file that is not there says nothing.
    if (text === null) return settings;
    raw = JSON.parse(text) as Record<string, unknown>;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("it is not an object");
  } catch (e) {
    broken(e instanceof HeldUnread ? e.message : `${ATLAS_SETTINGS_RELATIVE} could not be read: ${e instanceof Error ? e.message : String(e)}`);
    return settings;
  }
  if (raw.plan === "paid" || raw.plan === "free") settings.plan = raw.plan;
  else if (raw.plan !== undefined) settings.problems.push(`plan is "paid" or "free", not ${JSON.stringify(raw.plan)}`);
  const credits: Partial<Record<PriceKey, number>> = {};
  const given = raw.credits ?? {};
  if (typeof given !== "object" || Array.isArray(given)) broken(`credits is prices by name, not ${JSON.stringify(given)}`);
  else for (const [key, value] of Object.entries(given as Record<string, unknown>)) {
    if (!PRICE_KEYS.includes(key as PriceKey)) settings.problems.push(`credits.${key} is not a price this studio knows: ${PRICE_KEYS.join(", ")}`);
    else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) broken(`credits.${key} is a number of credits, not ${JSON.stringify(value)}`);
    else if (value === 0) settings.problems.push(`credits.${key} is 0, which is read as a price not known: take it out, or write the rate card's`);
    else credits[key as PriceKey] = value;
  }
  settings.credits = credits;
  if (typeof raw.maxWaitMinutes === "number" && raw.maxWaitMinutes >= 1 && raw.maxWaitMinutes <= 180) settings.maxWaitMinutes = raw.maxWaitMinutes;
  else if (raw.maxWaitMinutes !== undefined) settings.problems.push("maxWaitMinutes is from 1 to 180");
  return settings;
}
