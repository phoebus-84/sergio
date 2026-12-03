import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { Phone } from "../types.js";

/**
 * English from CMUdict (126,052 words, the first way each is said, stress taken
 * out; its licence is in data/CMUDICT-NOTICE). A word it does not have is said
 * by a few rules of spelling: rough, and counted, so a caller can say so.
 */
const ARPABET: Record<string, string[]> = {
  AA: ["a"], AE: ["æ"], AH: ["ə"], AO: ["o"], AW: ["a", "w"], AY: ["a", "j"], EH: ["e"], ER: ["ɝ"],
  EY: ["e", "j"], IH: ["i"], IY: ["i"], OW: ["o", "w"], OY: ["o", "j"], UH: ["u"], UW: ["u"],
  B: ["b"], CH: ["tʃ"], D: ["d"], DH: ["ð"], F: ["f"], G: ["g"], HH: ["h"], JH: ["dʒ"], K: ["k"], L: ["l"],
  M: ["m"], N: ["n"], NG: ["ŋ"], P: ["p"], R: ["r"], S: ["s"], SH: ["ʃ"], T: ["t"], TH: ["θ"], V: ["v"],
  W: ["w"], Y: ["j"], Z: ["z"], ZH: ["ʒ"],
};
const VOWELS = new Set(["a", "e", "i", "o", "u", "æ", "ə", "ɝ"]);

let dictionary: Map<string, string[]> | undefined;

function words(): Map<string, string[]> {
  if (dictionary) return dictionary;
  const text = gunzipSync(readFileSync(new URL("../../data/cmudict.txt.gz", import.meta.url))).toString("utf8");
  dictionary = new Map();
  for (const line of text.split("\n")) {
    const space = line.indexOf(" ");
    if (space > 0) dictionary.set(line.slice(0, space), line.slice(space + 1).split(" "));
  }
  return dictionary;
}

const clean = (word: string) => word.toLowerCase().replace(/[^a-z']/g, "").replace(/^'+|'+$/g, "");

/** Whether CMUdict has the word. */
export function knownEnglish(word: string): boolean {
  return words().has(clean(word));
}

export function g2pEnglish(word: string): Phone[] {
  const w = clean(word);
  const found = words().get(w);
  const sounds = found ? found.flatMap((code) => ARPABET[code] ?? []) : byRule(w.replace(/'/g, ""));
  return sounds.map((p) => ({ p, long: false, vowel: VOWELS.has(p) }));
}

/** Spelling to sound, for a word the dictionary does not have. */
function byRule(w: string): string[] {
  const out: string[] = [];
  const isVowel = (c: string | undefined) => c !== undefined && "aeiouy".includes(c);
  for (let i = 0; i < w.length; i++) {
    const c = w[i]!, next = w[i + 1];
    if (c === next && !isVowel(c)) continue; // a doubled consonant is said once
    const two = c + (next ?? "");
    if (two === "th") { out.push("θ"); i++; continue; }
    if (two === "sh") { out.push("ʃ"); i++; continue; }
    if (two === "ch") { out.push("tʃ"); i++; continue; }
    if (two === "ph") { out.push("f"); i++; continue; }
    if (two === "wh") { out.push("w"); i++; continue; }
    if (two === "ck") { out.push("k"); i++; continue; }
    if (two === "qu") { out.push("k", "w"); i++; continue; }
    if (two === "ng") { out.push("ŋ"); i++; continue; }
    switch (c) {
      case "c": out.push(next !== undefined && "eiy".includes(next) ? "s" : "k"); break;
      case "n": out.push(next === "k" || next === "g" ? "ŋ" : "n"); break;
      case "x": out.push("k", "s"); break;
      case "y": out.push(i === 0 ? "j" : "i"); break;
      case "e":
        // A final e after a consonant is not said.
        if (i === w.length - 1 && i > 1 && !isVowel(w[i - 1])) break;
        out.push("e");
        break;
      default: out.push(c);
    }
  }
  return out;
}
