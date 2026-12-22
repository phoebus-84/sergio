// The second channel: the item's own words. Whole words, case and accents
// ignored; one or two letters say nothing and are left out, digits are kept.

export function wordsOf(text: string): string[] {
  const words = text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length > 2 || /\d/.test(word) || /[^\u0000-\u024f]/.test(word)))];
}

/**
 * How much of the query each text says, 0 to 1. A word few texts hold counts
 * for more than one most of them do.
 */
export function wordScores(query: string, texts: readonly string[]): number[] {
  const wanted = wordsOf(query);
  if (wanted.length === 0) return texts.map(() => 0);
  const held = texts.map((text) => new Set(text ? wordsOf(text) : []));
  const weights = wanted.map((word) => Math.log(1 + texts.length / (1 + held.filter((words) => words.has(word)).length)));
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  return held.map((words) => wanted.reduce((sum, word, k) => sum + (words.has(word) ? weights[k]! : 0), 0) / whole);
}
