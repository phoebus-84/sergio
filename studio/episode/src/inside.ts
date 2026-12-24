// Where a maker of the episode writes, asked of the studio's one guard before
// anything is made there (ADR-0104). A refusal is a sentence: each maker says
// it in its own shape, as it says its other problems.

import { relative } from "node:path";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";

/** Why `target`, a file or folder of the workspace at `dir`, cannot be written there, links followed; null when it can. */
export function notWritable(dir: string, target: string): string | null {
  try {
    writePlaceSync(dir, dir, target);
    return null;
  } catch (error) {
    if (!(error instanceof PathRefused)) throw error;
    return `${relative(dir, target).split("\\").join("/")} is not written: a symbolic link, or its own path, leads out of the episode`;
  }
}
