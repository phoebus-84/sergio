import type { Phone } from "../types.js";
import { g2pEnglish } from "./en.js";
import { g2pItalian } from "./it.js";

/** The languages whose words are turned into sounds. Any other is followed by the voice's energy alone. */
export const SPOKEN = ["it", "en"] as const;

/** A word's sounds in a language (an ISO 639-1 code or a tag such as en-US), or null for a language without rules. */
export function g2p(word: string, language: string): Phone[] | null {
  switch (language.toLowerCase().split(/[-_]/)[0]) {
    case "it": return g2pItalian(word);
    case "en": return g2pEnglish(word);
    default: return null;
  }
}
