// ---------------------------------------------------------------------------
// The lines of a .uiignore, and what they say of a path
// ---------------------------------------------------------------------------
// The syntax is .gitignore's: `*` and `?` within a name, `[a-z]`, `**` for any
// number of folders, a `/` at the start or in the middle that ties a line to the
// folder of its file, a `/` at the end for folders alone, `!` to bring back.
// Letters are the same in either case.
//
// Anybody may write such a file, so what a line costs is bounded by its length:
// a name is gone through once for each star at the most, never by every way the
// stars could share it. No line is turned into a regular expression.
// ---------------------------------------------------------------------------

/** The longest line that is applied, in bytes. */
export const MOST_RULE = 1024;

/** One sign of a line: a letter, any one letter (`?`), any of some (`[a-z]`), or as many as there are (`*`). */
type Sign = string | typeof ANY | typeof STAR | readonly (readonly [string, string])[];
const ANY = 1, STAR = 2;
/** One name of a line: as it is, by its signs, or `**`. */
type Name = string | readonly Sign[] | typeof FOLDERS;
const FOLDERS = null;

interface Rule {
  /** It brings back what an earlier one leaves out. */
  isBack: boolean;
  forFolders: boolean;
  /** The names from the folder of its file on; else the one name it says wherever it is. */
  isTied: boolean;
  names: readonly Name[];
}

/**
 * What the lines of somebody's files cost together in one listing, counted as
 * they are asked: a letter of a name held against a sign is a step. Past
 * MOST_STEPS no more of them are applied. Ten thousand
 * files held against a hundred lines with a star in each are some thirty million.
 */
export interface Cost { steps: number }
export const MOST_STEPS = 400_000_000;

/** A letter as it is compared: in one case, and by itself where its other case is no single letter. */
const sameCase = (letter: string): string => {
  const upper = letter.toUpperCase();
  return upper.length === 1 && (letter < "\x80" || upper >= "\x80") ? upper : letter;
};
const inOneCase = (text: string): string => (/^[\0-\x7f]*$/.test(text) ? text.toUpperCase() : Array.from({ length: text.length }, (_, i) => sameCase(text[i]!)).join(""));

/** Whether a letter, in one case, is one of `[…]`. */
const isOneOf = (letter: string, ranges: readonly (readonly [string, string])[], cost: Cost): boolean => {
  cost.steps += ranges.length;
  const small = letter.toLowerCase();
  return ranges.some(([from, to]) => (letter >= from && letter <= to) || (small >= from && small <= to));
};

/** The signs of one name; null when nothing has such a name. */
function signsOf(text: string): string | Sign[] | null {
  const signs: Sign[] = [];
  let isPlain = true;
  for (let i = 0; i < text.length; i += 1) {
    const letter = text[i]!;
    if (letter === "\\") signs.push(sameCase(text[i += 1] ?? "\\"));
    else if (letter === "?") signs.push(ANY);
    else if (letter === "*") {
      if (signs.at(-1) !== STAR) signs.push(STAR);
    }
    else if (letter === "[") {
      const inside: string[] = [];
      const ranges: [string, string][] = [];
      for (i += 1; i < text.length && text[i] !== "]"; i += 1) inside.push(text[i] === "\\" ? `\\${text[i += 1] ?? ""}` : text[i]!);
      if (i >= text.length) return null; // never closed
      const plain = (one: string): string => one.slice(-1);
      for (let at = 0; at < inside.length; at += 1) {
        const isRange = inside[at + 1] === "-" && at + 2 < inside.length;
        ranges.push([plain(inside[at]!), plain(inside[isRange ? at += 2 : at]!)]);
      }
      if (!ranges.some(([from, to]) => from <= to)) return null;
      signs.push(ranges);
    } else signs.push(sameCase(letter));
    isPlain &&= typeof signs.at(-1) === "string";
  }
  return isPlain ? signs.join("") : signs;
}

/** What a line says; null when it is empty, a comment, too long, or nothing can have such a name. */
function ruleOf(line: string): Rule | null {
  if (Buffer.byteLength(line) > MOST_RULE || line.startsWith("#") || line.trim() === "") return null;
  const isBack = line.startsWith("!");
  let text = isBack ? line.slice(1) : line;
  // Spaces at the end are nothing, but for one after a backslash.
  const end = text.trimEnd();
  const slashes = end.length - end.replace(/\\+$/, "").length;
  if (end.length < text.length) text = slashes % 2 === 1 ? `${end} ` : end;
  else if (slashes % 2 === 1) return null;
  const forFolders = text.endsWith("/");
  if (forFolders) text = text.slice(0, -1);
  const isTied = text.includes("/");
  const parts = (text.startsWith("/") ? text.slice(1) : text).split("/");
  const names: Name[] = [];
  for (const part of parts) {
    if (part === "") return null;
    if (part === "**" && isTied) {
      if (names.at(-1) !== FOLDERS) names.push(FOLDERS);
      continue;
    }
    const signs = signsOf(part);
    if (signs === null) return null;
    names.push(signs);
  }
  return { isBack, forFolders, isTied, names };
}

/** Whether a name is what the signs say: where they stop short of it, the last star takes one letter more. */
function isNamed(name: string, signs: string | readonly Sign[], cost: Cost): boolean {
  if (typeof signs === "string") return name === signs;
  let at = 0, sign = 0, star = -1, taken = 0;
  while (at < name.length) {
    cost.steps += 1;
    const one = signs[sign];
    if (one === STAR) {
      star = sign;
      taken = at;
      sign += 1;
    } else if (one !== undefined && (one === ANY || (typeof one === "string" ? one === name[at] : isOneOf(name[at]!, one, cost)))) {
      at += 1;
      sign += 1;
    } else if (star >= 0) {
      sign = star + 1;
      at = taken += 1;
    } else return false;
  }
  while (signs[sign] === STAR) sign += 1;
  return sign === signs.length;
}

/** Whether the names of a path, in one case, are those of a rule: as above, with `**` for the star. */
function says(rule: Rule, names: readonly string[], isFolder: boolean, cost: Cost): boolean {
  cost.steps += 1;
  if (rule.forFolders && !isFolder) return false;
  const wanted = rule.names;
  if (!rule.isTied) return isNamed(names.at(-1)!, wanted[0]!, cost);
  let at = 0, want = 0, any = -1, taken = 0;
  while (at < names.length) {
    cost.steps += 1;
    const one = wanted[want];
    if (one === FOLDERS) {
      // At the end it is everything inside, and not the folder itself.
      if (want === wanted.length - 1) return true;
      any = want;
      taken = at;
      want += 1;
    } else if (one !== undefined && isNamed(names[at]!, one, cost)) {
      at += 1;
      want += 1;
    } else if (any >= 0) {
      want = any + 1;
      at = taken += 1;
    } else return false;
  }
  return want === wanted.length || (rule.forFolders && want === wanted.length - 1 && wanted[want] === FOLDERS);
}

export type Verdict = "left out" | "brought back" | null;

/** The rules of one file, of paths from its folder on. */
export class IgnoreRules {
  private readonly rules: Rule[];
  private readonly folders = new Map<string, Verdict>();

  constructor(lines: readonly string[]) {
    this.rules = lines.map(ruleOf).filter((rule) => rule !== null);
  }

  get isEmpty(): boolean {
    return this.rules.length === 0;
  }

  /**
   * What the last rule that says anything of `rel` says. Nothing in a folder
   * that is left out is brought back. `rest` is waited for now and then, by
   * what was counted, for whoever else asks something meanwhile.
   */
  async of(rel: string, isFolder: boolean, cost: Cost, rest: () => Promise<void> | null): Promise<Verdict> {
    if (this.rules.length === 0 || cost.steps > MOST_STEPS) return null;
    const folder = rel.lastIndexOf("/");
    if (folder >= 0 && await this.ofFolder(rel.slice(0, folder), cost, rest) === "left out") return "left out";
    return this.last(rel.split("/").map(inOneCase), isFolder, cost, rest);
  }

  /** The same of a folder that holds what is asked, kept: one that is left out is so for all below it. */
  private async ofFolder(rel: string, cost: Cost, rest: () => Promise<void> | null): Promise<Verdict> {
    // From the nearest that is known on.
    let known = rel.length;
    while (known > 0 && !this.folders.has(rel.slice(0, known))) known = rel.lastIndexOf("/", known - 1);
    let verdict = known > 0 ? this.folders.get(rel.slice(0, known))! : null;
    while (known < rel.length) {
      const next = rel.indexOf("/", known + 1);
      known = next < 0 ? rel.length : next;
      const folder = rel.slice(0, known);
      if (verdict !== "left out") verdict = await this.last(folder.split("/").map(inOneCase), true, cost, rest);
      this.folders.set(folder, verdict);
    }
    return verdict;
  }

  private async last(names: readonly string[], isFolder: boolean, cost: Cost, rest: () => Promise<void> | null): Promise<Verdict> {
    for (let i = this.rules.length - 1; i >= 0; i -= 1) {
      const rule = this.rules[i]!;
      if (cost.steps > MOST_STEPS) return null;
      if (says(rule, names, isFolder, cost)) return rule.isBack ? "brought back" : "left out";
      const resting = rest();
      if (resting) await resting;
    }
    return null;
  }
}
