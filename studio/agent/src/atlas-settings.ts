// What the operator states of their World Labs account: read by the tools that
// make a place, and by the list of models for its prices, which loads none of
// them for it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRICE_KEYS, type OperatorCredits, type PriceKey } from "@av/worldlabs-atlas";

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
}

/** library/.render/worldlabs-atlas.json, or what holds without it. Never throws: a broken file is said, not fatal. */
export function readAtlasSettings(libraryRoot: string): AtlasSettings {
  const settings: AtlasSettings = { plan: null, credits: {}, maxWaitMinutes: DEFAULT_MAX_WAIT_MINUTES, problems: [] };
  const file = join(libraryRoot, ATLAS_SETTINGS_RELATIVE);
  if (!existsSync(file)) return settings;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("it is not an object");
  } catch (e) {
    settings.problems.push(`${ATLAS_SETTINGS_RELATIVE} could not be read: ${e instanceof Error ? e.message : String(e)}`);
    return settings;
  }
  if (raw.plan === "paid" || raw.plan === "free") settings.plan = raw.plan;
  else if (raw.plan !== undefined) settings.problems.push(`plan is "paid" or "free", not ${JSON.stringify(raw.plan)}`);
  const credits: Partial<Record<PriceKey, number>> = {};
  for (const [key, value] of Object.entries((raw.credits ?? {}) as Record<string, unknown>)) {
    if (!PRICE_KEYS.includes(key as PriceKey)) settings.problems.push(`credits.${key} is not a price this studio knows: ${PRICE_KEYS.join(", ")}`);
    else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) settings.problems.push(`credits.${key} is a number of credits, not ${JSON.stringify(value)}`);
    else credits[key as PriceKey] = value;
  }
  settings.credits = credits;
  if (typeof raw.maxWaitMinutes === "number" && raw.maxWaitMinutes >= 1 && raw.maxWaitMinutes <= 180) settings.maxWaitMinutes = raw.maxWaitMinutes;
  else if (raw.maxWaitMinutes !== undefined) settings.problems.push("maxWaitMinutes is from 1 to 180");
  return settings;
}
