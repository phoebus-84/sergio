// A name that is no unit's in a channel is none to a paid call either
// (ADR-0115): refused where the unit is resolved, before anything is reserved
// or asked, whatever settings are found under it.

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { includedCall, paidCall } from "../src/spend.js";
import { guardEpisodePath, sanitizeSlug, trustGuard } from "../src/trust-guards.js";
import { workspaceOf } from "../src/workspace-target.js";

let root: string;
const saved = process.env.AVG_LIBRARY_ROOT;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-unit-names-"));
  process.env.AVG_LIBRARY_ROOT = root;
  put("harbour/settings.yaml", "budget: { currency: USD, limitMicros: 5000000 }\n");
  for (const at of ["series/_", "series/_/episodes/_", "series/boats/episodes/_"]) put(`harbour/${at}/settings.yaml`, "budget: { currency: USD, limitMicros: 5000000000 }\n");
  put("tide/film.yaml", "slug: tide\n");
});
afterEach(() => {
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = saved;
  rmSync(root, { recursive: true, force: true });
});

const NONE = [["_", "_"], ["_", "one"], ["boats", "_"]] as const;
const call = { capability: "image.generate", provider: "fal", model: "x", purpose: "a picture", estimate: { estimate: { currency: "USD", micros: 50_000_000 }, priced: true, profile: "x" } } as never;

it("nothing is asked, reserved or written for one", async () => {
  let asked = 0;
  for (const [series, episode] of NONE) {
    const target = { libraryRoot: root, channel: "harbour", series, episode };
    for (const pay of [paidCall, includedCall]) {
      await expect(pay(target, call, (async () => { asked += 1; return { value: 1 }; }) as never), `${series}/${episode}`).rejects.toBeInstanceOf(UnitNameError);
    }
    await expect(guardEpisodePath(root, "harbour", series, episode, "assets")).rejects.toBeInstanceOf(UnitNameError);
    expect(() => workspaceOf(root, { channel: "harbour", series, episode })).toThrow(UnitNameError);
    expect(await trustGuard("read", { channel: "harbour", series, episode })).toMatchObject({ allowed: false, code: "INVALID_SLUG" });
    expect(existsSync(join(root, "harbour/series", series, "episodes", episode, "journal"))).toBe(false);
  }
  expect(asked).toBe(0);
});

it("in a film `_` is its own level, as before", async () => {
  expect(workspaceOf(root, { channel: "tide", series: "_", episode: "_" }).dir).toBe(join(root, "tide"));
  expect(await trustGuard("read", { channel: "tide", series: "shore", episode: "_" })).toEqual({ allowed: true });
});

it("a slug names a unit, by the one rule of what a unit may be called", () => {
  for (const slug of ["harbour/boats/one", "tide/_/_"]) expect(sanitizeSlug(slug).allowed, slug).toBe(true);
  for (const slug of ["_/boats/one", "harbour/_x/one", "harbour/boats/.x", "harbour/boats/..", "harbour/boats/\uff3f"]) expect(sanitizeSlug(slug).allowed, slug).toBe(false);
});
