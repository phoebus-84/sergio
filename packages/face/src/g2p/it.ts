import type { Phone } from "../types.js";

/**
 * Italian by rule: its spelling is close to its sound. Enough to give every word
 * the shapes a mouth makes, not a phonetic transcription: stress, open and closed
 * e and o, and voiced s and z are not told apart, since a mouth does not show them.
 */
const VOWELS = new Set(["a", "e", "i", "o", "u"]);
const PLAIN: Record<string, string> = { à: "a", á: "a", è: "e", é: "e", ì: "i", í: "i", ò: "o", ó: "o", ù: "u", ú: "u" };
const SOFT = new Set(["e", "i"]);

export function g2pItalian(word: string): Phone[] {
  const letters = [...word.toLowerCase().normalize("NFC")]
    .map((c) => PLAIN[c] ?? c)
    .filter((c) => /[a-z]/.test(c));
  const out: Phone[] = [];
  const vowel = (c: string | undefined) => c !== undefined && VOWELS.has(c);
  const add = (p: string, long = false) => out.push({ p, long, vowel: VOWELS.has(p) });
  // A glide is a vowel letter said as a consonant: at the start of a word or after a consonant, before a vowel.
  const glides = (next: string | undefined) => vowel(next) && !(out.at(-1)?.vowel ?? false);

  for (let i = 0; i < letters.length; i++) {
    const c = letters[i]!;
    // A doubled consonant is one longer sound.
    const doubled = !vowel(c) && c !== "h" && letters[i + 1] === c;
    if (doubled) i++;
    const next = letters[i + 1], after = letters[i + 2];
    // ci, gi, sci before another vowel: the i only softens what comes before it.
    const softOnly = next === "i" && vowel(after);
    switch (c) {
      case "h":
        break;
      case "c":
        if (next === "q") break; // cq: the q's k is said long
        if (next === "h") { add("k", doubled); i++; }
        else if (next !== undefined && SOFT.has(next)) { add("tʃ", doubled); if (softOnly) i++; }
        else add("k", doubled);
        break;
      case "g":
        if (next === "h") { add("g", doubled); i++; }
        else if (next === "n") { add("ɲ", true); i++; }
        else if (next === "l" && after === "i") { add("ʎ", true); i += vowel(letters[i + 3]) ? 2 : 1; }
        else if (next !== undefined && SOFT.has(next)) { add("dʒ", doubled); if (softOnly) i++; }
        else add("g", doubled);
        break;
      case "s":
        if (next === "c" && after !== undefined && SOFT.has(after)) {
          add("ʃ", true);
          i++;
          if (after === "i" && vowel(letters[i + 2])) i++;
        } else add("s", doubled);
        break;
      case "q":
        add("k", doubled || letters[i - 1] === "c");
        if (next === "u") { add("w"); i++; }
        break;
      case "z": add("ts", doubled); break;
      case "x": add("k"); add("s"); break;
      case "j": add("j"); break;
      case "y": add("i"); break;
      case "i": add(glides(next) ? "j" : "i"); break;
      case "u": add(glides(next) ? "w" : "u"); break;
      default: add(c, doubled);
    }
  }
  return out;
}
