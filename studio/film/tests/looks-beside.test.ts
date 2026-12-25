// What the making of a film asks of the other projects of its library: one look
// (contracts guarded-names.mjs). Counted, not timed.

import { afterAll, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";
import { A_LOOK, BESIDE, askedOfTheDisk, beside, forEach } from "../../contracts/scripts/lib/questions-asked.mjs";
import { createFilm } from "../src/index.js";

const asked = askedOfTheDisk();
const root = realpathSync(mkdtempSync(join(tmpdir(), "film-looks-")));
afterAll(() => {
  asked.end();
  rmSync(root, { recursive: true, force: true });
});

it.each(["agent", "human"] as const)("a film made, asked for by the %s", async (by) => {
  for (let i = 0; i < BESIDE; i += 1) mkdirSync(join(root, beside(i)), { recursive: true });
  const cost = forEach(await asked.of(() => askedThrough({ by, entry: "a test" }, () => inOneGo(root, () => createFilm(root, { slug: `tide-${by}`, title: "Tide" })))));
  expect(cost).toBeGreaterThan(0);
  expect(cost).toBeLessThanOrEqual(A_LOOK);
  expect(existsSync(join(root, `tide-${by}`, "film.yaml"))).toBe(true);
});
