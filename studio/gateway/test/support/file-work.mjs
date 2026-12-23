// What a scripted agent does to files by itself, as an agent's own tools and a
// shell do: plain file operations, telling nobody. Each is an array of whole
// paths and words: ["write", path, text], ["rm", path], ["mv", from, to].

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Do each, in order. */
export function workOn(operations) {
  for (const [what, path, other] of operations) {
    if (what === "write") {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, other);
    } else if (what === "rm") rmSync(path, { recursive: true });
    else if (what === "mv") {
      mkdirSync(dirname(other), { recursive: true });
      renameSync(path, other);
    } else throw new Error(`unknown file work: ${what}`);
  }
}
