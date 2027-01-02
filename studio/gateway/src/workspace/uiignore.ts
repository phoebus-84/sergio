// ---------------------------------------------------------------------------
// What the studio leaves out of a file listing: .uiignore
// ---------------------------------------------------------------------------
// A channel is a repository with code in it (ADR-0041 to ADR-0045), so its
// tree holds files nobody opens in the studio: lock files, node_modules/,
// caches, backups. The listing leaves them out unless asked to show
// everything, and says how many it left out.
//
// The rules have .gitignore's syntax and are read in layers, each able to add
// patterns or bring a file back with `!pattern`:
//   1. DEFAULT_UIIGNORE, below;
//   2. a `.uiignore` in the channel's folder;
//   3. a `.uiignore` in the series' folder, and in any folder below, each
//      applying to its own folder and what is inside it.
// A later layer wins, as a deeper .gitignore does. A folder left out is not
// opened, so nothing inside it can come back (as with git).
//
// Only the listing reads this. Nothing is hidden from the agent, the runtime
// or a file route: a path still opens when asked for by name.
//
// A .uiignore is read up to MOST_FILE and a line of one up to MOST_RULE
// (ignore-rules.ts), and those in force together up to MOST_IN_FORCE and MOST_LAYERS: one that is
// longer, or is no regular file, is not applied, and the rest is. Nor is any but
// the defaults once they cost a listing more than MOST_STEPS. Whoever else
// asks the gateway something is answered while the rules are gone through.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { mostOf, readHeldText } from "@studio/contracts/src/held-files.mjs";
import { IgnoreRules, type Cost } from "./ignore-rules.js";

export const UIIGNORE_FILE = ".uiignore";
/** How long the files in force in a folder may be together, in bytes: those of the folders above it come first. */
const MOST_IN_FORCE = 2 * mostOf("ignore");
/** How many of them may be: each is asked of each file below it. */
export const MOST_LAYERS = 32;
/** How many steps are made before the clock is looked at, and how long they may go on with nobody else answered. */
const STEPS = 50_000, HELD_MS = 10;

/** What every listing leaves out unless a .uiignore brings it back. */
export const DEFAULT_UIIGNORE: readonly string[] = [
  "# Version control, and what tools make for themselves",
  ".git/",
  "node_modules/",
  ".cache/",
  "*.tmp",
  "# The pieces a cut's renderer keeps between renders, and a unit's locks",
  ".cut/",
  ".locks/",
  "*.partial.mp4",
  "*.bak.json",
  "*.tsbuildinfo",
  "Thumbs.db",
  "# Lock files: written by tools, for tools",
  "*.lock",
  "*.lockb",
  "*.lock.json",
  "*.lock.jsonl",
  "package-lock.json",
  "pnpm-lock.yaml",
];

interface Layer {
  /** Absolute folder the patterns are relative to. */
  base: string;
  rules: IgnoreRules;
}

/** Forward-slashed path of `abs` relative to `base`, or null when outside it. */
function relativeTo(base: string, abs: string): string | null {
  if (!abs.startsWith(base + path.sep)) return null;
  const rel = abs.slice(base.length + path.sep.length);
  return path.sep === "/" ? rel : rel.split(path.sep).join("/");
}

/** The rules of the .uiignore in `dir`, with its length; null when none is there that is read. */
async function readLayer(dir: string): Promise<(Layer & { bytes: number }) | null> {
  try {
    const text = await readHeldText("ignore", path.join(dir, UIIGNORE_FILE));
    const rules = new IgnoreRules(text.replace(/^\uFEFF/, "").split(/\r?\n/));
    return rules.isEmpty ? null : { base: dir, rules, bytes: Buffer.byteLength(text) };
  } catch {
    return null;
  }
}

/** Gives way to whoever waits for the gateway, once the steps counted took long enough. */
class Pace {
  readonly cost: Cost = { steps: 0 };
  private since = performance.now();
  private looked = 0;
  readonly rest = (): Promise<void> | null => {
    if (this.cost.steps - this.looked < STEPS) return null;
    this.looked = this.cost.steps;
    if (performance.now() - this.since < HELD_MS) return null;
    return new Promise((done) => setImmediate(() => {
      this.since = performance.now();
      done();
    }));
  };
}

export class UiIgnore {
  private constructor(
    private readonly layers: readonly Layer[],
    /** Set when a folder above this one is itself left out. */
    readonly inherited: boolean,
    private readonly bytes = 0,
    private readonly pace = new Pace(),
  ) {}

  /**
   * The rules in force inside `dir`: the defaults, then every .uiignore from
   * the channel's folder down to `dir`. `dir` must be the channel's folder or
   * inside it.
   */
  static async forDirectory(channelDir: string, dir: string): Promise<UiIgnore> {
    let rules = new UiIgnore([{ base: channelDir, rules: new IgnoreRules(DEFAULT_UIIGNORE) }], false);
    rules = await rules.enter(channelDir);
    const rel = relativeTo(channelDir, dir);
    if (rel === null) return rules;
    let current = channelDir;
    for (const segment of rel.split("/")) {
      current = path.join(current, segment);
      rules = await rules.enter(current, await rules.isIgnored(current, true));
    }
    return rules;
  }

  /** The rules inside a subfolder: these plus its own .uiignore. */
  async enter(dir: string, ignoredHere = false): Promise<UiIgnore> {
    const layer = await readLayer(dir);
    const inherited = this.inherited || ignoredHere;
    return layer && this.bytes + layer.bytes <= MOST_IN_FORCE && this.layers.length <= MOST_LAYERS
      ? new UiIgnore([...this.layers, layer], inherited, this.bytes + layer.bytes, this.pace)
      : new UiIgnore(this.layers, inherited, this.bytes, this.pace);
  }

  /** Whether the listing leaves `abs` out. */
  async isIgnored(abs: string, isDirectory: boolean): Promise<boolean> {
    if (this.inherited) return true;
    let ignored = false;
    for (const layer of this.layers) {
      // To ask one costs the length of the path, whatever it says of it.
      if (layer !== this.layers[0]) this.pace.cost.steps += abs.length;
      const rel = relativeTo(layer.base, abs);
      if (rel === null) continue;
      const verdict = layer === this.layers[0]
        ? await layer.rules.of(rel, isDirectory, { steps: 0 }, () => null)
        : await layer.rules.of(rel, isDirectory, this.pace.cost, this.pace.rest);
      if (verdict !== null) ignored = verdict === "left out";
    }
    return ignored;
  }
}
