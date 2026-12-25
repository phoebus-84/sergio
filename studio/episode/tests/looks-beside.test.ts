// What a fetch asks of the other projects of its library: a look, and one more
// where a tool has taken its own (contracts guarded-names.mjs). Counted, not timed.

import { afterAll, expect, it } from "vitest";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { A_LOOK, BESIDE, askedOfTheDisk, beside, forEach } from "../../contracts/scripts/lib/questions-asked.mjs";
import { dir, fetched, library } from "./writers.js";

const asked = askedOfTheDisk();
afterAll(() => asked.end());

it.each<[string, number, (root: string) => Promise<unknown>]>([
  ["by nobody that is known", 1, (root) => fetched(root)],
  ["by a tool of the agent's", 2, (root) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => fetched(root)))],
])("a file fetched %s", async (_who, looks, fetch) => {
  const root = library();
  for (let i = 0; i < BESIDE; i += 1) mkdirSync(join(root, beside(i)));
  mkdirSync(dir(root), { recursive: true });
  const cost = forEach(await asked.of(() => fetch(root)));
  expect(cost).toBeGreaterThan(0);
  expect(cost).toBeLessThanOrEqual(looks * A_LOOK);
  expect(existsSync(join(dir(root), "assets/images/wave.png"))).toBe(true);
});
