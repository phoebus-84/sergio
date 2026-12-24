/** A style is written in the level it is applied to, wherever a link leads (ADR-0104). */

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyStyle, listStyles, readTargetStyle, saveStyleAsTemplate, syncStylePin, writeStyleBrief, writeStyleParams } from "../src/index.js";

let scratch: string, root: string, outside: string;
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "style-place-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(outside, { recursive: true });
  write("tide/film.yaml", "apiVersion: studio.video/v1alpha1\nkind: Film\nslug: tide\ntitle: Tide\n");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));
const TIDE = { project: "tide" };
const UNIT = { channel: "tide", series: "_", episode: "_" };

it("is not applied, changed, kept as a template or pinned where a link leads out", async () => {
  const style = listStyles(root).find((one) => one.problems.length === 0)!.id;
  symlinkSync(join(outside, "style"), join(root, "tide/style"), "dir");
  await expect(applyStyle(root, TIDE, { style })).rejects.toMatchObject({ code: "bad-input", message: expect.stringMatching(/symbolic link/) });
  expect(readdirSync(outside)).toEqual([]);

  // Applied for real, then moved out and linked back: read as before, and not written.
  rmSync(join(root, "tide/style"));
  await applyStyle(root, TIDE, { style });
  renameSync(join(root, "tide/style"), join(outside, "style"));
  symlinkSync(join(outside, "style"), join(root, "tide/style"), "dir");
  const { folder } = readTargetStyle(root, TIDE)!;
  const param = folder.template!.parameters[0]!;
  const before = readFileSync(join(outside, "style/STYLE.md"), "utf-8");
  expect(() => writeStyleParams(root, TIDE, param, folder.params[param]!)).toThrow(/symbolic link/);
  expect(() => writeStyleBrief(root, TIDE, "Said anew.")).toThrow(/symbolic link/);
  expect(readFileSync(join(outside, "style/STYLE.md"), "utf-8")).toBe(before);

  symlinkSync(join(outside, "styles"), join(root, "tide/styles"), "dir");
  expect(() => saveStyleAsTemplate(root, TIDE, { id: "mine", scope: "project" })).toThrow(/symbolic link/);
  expect(existsSync(join(outside, "styles"))).toBe(false);

  rmSync(join(root, "tide/source"), { recursive: true, force: true });
  symlinkSync(join(outside, "source"), join(root, "tide/source"), "dir");
  await expect(syncStylePin(root, UNIT)).rejects.toThrow(/symbolic link/);
  expect(readdirSync(outside)).toEqual(["style"]);
});
