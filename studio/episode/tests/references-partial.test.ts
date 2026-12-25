import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";

/**
 * proposeReference when freezing fails half-way (a full disk, a permission):
 * nothing is left behind, so the same id can be proposed again.
 */

let failProposal = false;
/** Done once the proposal's last place was asked for; and the folders made for one. */
let onceAsked: (() => void) | undefined;
let folders = 0;
vi.mock("@studio/contracts/src/guarded-write.mjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@studio/contracts/src/guarded-write.mjs")>();
  return {
    ...actual,
    makeFolder: (...args: Parameters<typeof actual.makeFolder>) => {
      actual.makeFolder(...args);
      folders += 1;
    },
    placeAsked: (...args: Parameters<typeof actual.placeAsked>) => {
      const at = actual.placeAsked(...args);
      if (String(args[0]).endsWith("proposal.json")) onceAsked?.();
      return at;
    },
    putFile: (...args: Parameters<typeof actual.putFile>) => {
      if (failProposal && String(args[0]).endsWith("proposal.json")) {
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      }
      return actual.putFile(...args);
    },
  };
});

const { proposeReference } = await import("../src/references.js");
const { writeEditTimeline } = await import("../src/episode-render.js");
const { specEpisode } = await import("../src/testing.js");

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
const at = (relative: string) => join(dir(), relative);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "propose-reference-partial-"));
  specEpisode(dir(), REF);
  writeEditTimeline(dir(), { episodeRef: REF });
  mkdirSync(at("output"), { recursive: true });
  writeFileSync(at("output/render-1-abcd1234.mp4"), "fake mp4");
  const hash = `sha256:${createHash("sha256").update(readFileSync(at("artifacts/edit-timeline.json"))).digest("hex")}`;
  writeFileSync(at("output/render-1-abcd1234.report.json"), JSON.stringify({ timeline: { path: "artifacts/edit-timeline.json", hash } }));
  writeFileSync(at("output/current.json"), JSON.stringify({ renderId: "render-1-abcd1234", path: "render-1-abcd1234.mp4" }));
});
afterEach(() => {
  failProposal = false;
  onceAsked = undefined;
  rmSync(root, { recursive: true, force: true });
});

const propose = () => inOneGo(root, () => proposeReference(dir(), { episodeRef: REF, referenceId: "morning-v1" }));

it("leaves nothing behind when freezing fails, so the id can be proposed again", async () => {
  failProposal = true;
  await expect(propose()).rejects.toThrow(/no space left/);
  expect(existsSync(at("reviews/references/morning-v1"))).toBe(false);
  failProposal = false;
  const again = await propose();
  expect(again.ok).toBe(true);
});

it("asks for every place before it makes the folder, and makes it by what was asked: refused, or moved past in between, there is none", async () => {
  const asAgent = () => askedThrough({ by: "agent", entry: "a test" }, propose);
  // One of its files would be a person's settings.
  const settings = join(root, REF.channel, "series/kept/settings.yaml");
  mkdirSync(join(settings, ".."), { recursive: true });
  symlinkSync(at("reviews/references/morning-v1/proposal.json"), settings);
  folders = 0;
  await expect(asAgent()).rejects.toMatchObject({ code: "operator" });
  expect([folders, existsSync(at("reviews/references"))]).toEqual([0, false]);
  rmSync(settings);
  // Another process tells of a move between the asking and the folder.
  let told = 0;
  onceAsked = () => {
    if ((told += 1) > 2) return;
    mkdirSync(join(root, ".locks"), { recursive: true });
    appendFileSync(join(root, ".locks/moves"), ".");
  };
  expect(await asAgent()).toMatchObject({ ok: true });
  expect([told, folders]).toEqual([3, 1]);
});
