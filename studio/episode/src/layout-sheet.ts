// ---------------------------------------------------------------------------
// An episode's layout sheet (avg-3th.1)
// ---------------------------------------------------------------------------
// Small stills of the timeline a render would use, at the instants
// sheetInstants decides, and one labelled grid of them, kept in
// artifacts/layout-sheet/ with the sheet.json that says what they show. Its
// inputsHash covers everything that decides the pictures — the timeline
// (assets, timing and kit versions by hash), the kits' code, the rest of the
// composer's drawing code, the instants' rules and the scale — so layoutSheetStatus can tell a current sheet from
// a stale one without rendering anything.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { drawingCodeHash, renderLayoutSheet, timelineKits, type LockedKit } from "@av/remotion-composer";
import { markCache } from "@studio/contracts/src/cache-mark.mjs";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { placeOutputs, whereUnitIs, withStaging, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { SHEET_REVIEW_PATH } from "@studio/contracts/src/sheet-reviews.mjs";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import { decideEditTimeline, SeriesRulesError, type TimelineDecision } from "./episode-render.js";
import { EDIT_TIMELINE_PATH, type BuildOptions } from "./edit-timeline-builder.js";
import { requireNotSentBack } from "@studio/contracts/src/spec-hold.mjs";
import { isSpecDriven, libraryKitsOf, loadEpisode, sharedRootsOf } from "./series-compile.js";
import { sheetInstants, type SheetRules } from "./sheet-instants.js";
import { renderCacheOf, requireSameCache } from "./render-cache.js";
import { readHeldSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export const LAYOUT_SHEET_DIR = "artifacts/layout-sheet";
export const LAYOUT_SHEET_REPORT = `${LAYOUT_SHEET_DIR}/sheet.json`;
/** Of the timeline's resolution. */
export const SHEET_SCALE = 0.25;

/** Where a sheet's instants come from: the pinned release's rules, or the defaults alone. */
export interface SheetRulesSource {
  /** "<template id>@<version>", or "default". */
  source: string;
  instants: SheetRules["instants"];
}

/** sheet.json. Paths are relative to artifacts/layout-sheet/. */
export interface LayoutSheetReport {
  createdAt: string;
  timeline: { path: string; hash: string };
  /** Why a render would rebuild the stored timeline first; absent when it renders it as it stands. */
  rebuilt?: string;
  rules: SheetRulesSource;
  scale: number;
  kits: LockedKit[];
  /** The composer's drawing code and its Remotion and React versions (drawingCodeHash). */
  renderer: string;
  inputsHash: string;
  frames: { index: number; frame: number; seconds: number; label: string; path: string; hash: string }[];
  sheet: { path: string; hash: string; columns: number; rows: number; width: number; height: number };
  warnings: string[];
}

export interface LayoutSheet {
  report: LayoutSheetReport;
  /** Absolute paths. */
  reportPath: string;
  sheetPath: string;
  /** The sheet on disk already pictured this timeline: kept as it was, with its review. */
  reused?: boolean;
}

export type LayoutSheetStatus =
  | { state: "missing"; reason: string }
  | { state: "stale"; reasons: string[] }
  | { state: "current"; inputsHash: string; sheetHash: string };

const sha256 = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** sha256 of the canonical JSON of what decides a sheet's pictures. */
export function sheetInputsHash(parts: { timeline: string; kits: LockedKit[]; renderer: string; rules: SheetRulesSource; scale: number }): string {
  return sha256(canonicalJson(parts));
}

/** The rules a spec-driven episode's pinned release declares; the defaults for every other episode. */
function rulesFor(episodeDir: string, options: BuildOptions): SheetRulesSource {
  if (!isSpecDriven(episodeDir)) return { source: "default", instants: [] };
  const loaded = loadEpisode(episodeDir, options);
  // decideEditTimeline compiled this episode a moment ago; a failure here is a race.
  if (!loaded.ok) throw new Error(`the episode could not be loaded: ${loaded.problems.map((p) => p.message).join("; ")}`);
  const { template } = loaded.input;
  return { source: `${template.id}@${template.version}`, instants: template.sheet?.instants ?? [] };
}

/** What the sheet of this decision would be made from; throws what decideEditTimeline throws. */
function inputsOf(episodeDir: string, options: BuildOptions, decision: TimelineDecision) {
  const kits = timelineKits(decision.timeline as never, libraryKitsOf(episodeDir, options));
  if (kits === null) throw new Error("a kit of this timeline is not one this studio has");
  const rules = rulesFor(episodeDir, options);
  const renderer = drawingCodeHash();
  const timeline = `sha256:${decision.hash}`;
  return { timeline, kits, renderer, rules, scale: SHEET_SCALE, inputsHash: sheetInputsHash({ timeline, kits, renderer, rules, scale: SHEET_SCALE }) };
}

/**
 * Render the layout sheet of the timeline a render would use, and put it in
 * artifacts/layout-sheet/ in place of the one there, whose files are kept
 * (ADR-0088). Its review goes: a new sheet starts unreviewed, and one put
 * back is to be read again. It is the engine's record, not in the history. Refuses a timeline that breaks its
 * series' rules, writing nothing; a failure leaves the previous sheet as it
 * was. Writes nothing else: a rebuilt timeline is written by the render.
 */
export async function makeLayoutSheet(episodeDir: string, options: BuildOptions & { by?: ChangeBy }): Promise<LayoutSheet> {
  requireNotSentBack(episodeDir, options.episodeRef);
  const decision = decideEditTimeline(episodeDir, options);
  const errors = decision.validation?.findings.filter((f) => f.severity === "error") ?? [];
  if (errors.length > 0) {
    throw new SeriesRulesError(decision.validation!.validator, errors, `: the layout sheet shows only a timeline a render would accept`);
  }
  const inputs = inputsOf(episodeDir, options, decision);
  // A current sheet is kept, files and review: drawing it again would give the
  // same pictures under a new date, and send a person back to re-read them.
  const existing = readReport(episodeDir);
  if (existing.ok && existing.report.inputsHash === inputs.inputsHash) {
    const dir = join(episodeDir, LAYOUT_SHEET_DIR);
    return { report: existing.report, reportPath: join(dir, "sheet.json"), sheetPath: join(dir, existing.report.sheet.path), reused: true };
  }
  const { picks, warnings } = sheetInstants(decision.timeline as never, { instants: inputs.rules.instants });

  const final = join(episodeDir, LAYOUT_SHEET_DIR);
  const cacheDir = renderCacheOf(episodeDir);
  await markCache(whereUnitIs(episodeDir).root, episodeDir);
  return withStaging(episodeDir, async (staging) => {
    const temp = join(staging, "sheet");
    // Stills come from the render cache when what draws them is unchanged.
    const result = await renderLayoutSheet({
      timeline: decision.timeline, assetRoot: episodeDir, sharedRoots: sharedRootsOf(episodeDir), picks, outDir: temp, scale: SHEET_SCALE,
      kits: libraryKitsOf(episodeDir, options), cacheDir,
    });
    requireSameCache(episodeDir);
    const report: LayoutSheetReport = {
      createdAt: new Date().toISOString(),
      timeline: { path: EDIT_TIMELINE_PATH, hash: inputs.timeline },
      ...(decision.rebuilt ? { rebuilt: decision.rebuilt } : {}),
      rules: inputs.rules,
      scale: inputs.scale,
      kits: inputs.kits,
      renderer: inputs.renderer,
      inputsHash: inputs.inputsHash,
      frames: result.frames.map((f) => ({ ...f, path: relative(temp, f.path).split(sep).join("/") })),
      sheet: { ...result.sheet, path: relative(temp, result.sheet.path).split(sep).join("/") },
      warnings,
    };
    const files = [report.sheet.path, ...report.frames.map((frame) => frame.path)];
    const stills = join(final, "frames");
    const gone = (existsSync(stills) ? readdirSync(stills) : []).filter((name) => !files.includes(`frames/${name}`)).map((name) => join(stills, name));
    // The report last: until it is in place the files are not the ones it names, and there is no sheet to speak of.
    await placeOutputs(episodeDir, [
      ...files.map((name) => ({ path: join(final, name), temporary: join(temp, name) })), { path: join(final, "sheet.json"), content: `${JSON.stringify(report, null, 2)}\n` },
    ], options.by, { remove: gone });
    await inOneGo(whereUnitIs(episodeDir).root, () => takeAway(join(episodeDir, SHEET_REVIEW_PATH), { own: "sheet-review" }));
    return { report, reportPath: join(final, "sheet.json"), sheetPath: join(final, report.sheet.path) };
  });
}

const isObject = (value: unknown): value is Record<string, any> => typeof value === "object" && value !== null && !Array.isArray(value);
/** The names makeLayoutSheet writes: sheet.json can name nothing else. */
const SHEET_IMAGE = /^sheet\.jpg$/;
const STILL = /^frames\/\d{3}\.jpg$/;

/**
 * Read sheet.json and check the files it names are the ones rendered — the
 * grid and every still — or say why there is no sheet to speak of.
 */
function readReport(episodeDir: string): { ok: true; report: LayoutSheetReport } | { ok: false; reason: string } {
  const path = join(episodeDir, LAYOUT_SHEET_REPORT);
  if (!existsSync(path)) return { ok: false, reason: `${LAYOUT_SHEET_REPORT} does not exist` };
  let report: unknown;
  try {
    report = JSON.parse(readHeldTextSync("record", path));
  } catch {
    return { ok: false, reason: `${LAYOUT_SHEET_REPORT} is not JSON` };
  }
  if (!isObject(report) || !isObject(report.sheet) || !Array.isArray(report.frames) || !report.frames.every(isObject)) {
    return { ok: false, reason: `${LAYOUT_SHEET_REPORT} is not a layout sheet report` };
  }
  if (typeof report.sheet.path !== "string" || !SHEET_IMAGE.test(report.sheet.path)
    || !report.frames.every((f) => typeof f.path === "string" && STILL.test(f.path))) {
    return { ok: false, reason: `${LAYOUT_SHEET_REPORT} names files outside the sheet` };
  }
  const dir = join(episodeDir, LAYOUT_SHEET_DIR);
  const image = join(dir, report.sheet.path);
  if (!existsSync(image)) return { ok: false, reason: "the sheet image is missing" };
  if (sha256(readHeldSync("media", image)) !== report.sheet.hash) return { ok: false, reason: "the sheet image is not the one rendered" };
  for (const frame of report.frames) {
    const still = join(dir, frame.path);
    if (!existsSync(still)) return { ok: false, reason: `still ${frame.path} is missing` };
    if (sha256(readHeldSync("media", still)) !== frame.hash) return { ok: false, reason: `still ${frame.path} is not the one rendered` };
  }
  return { ok: true, report: report as unknown as LayoutSheetReport };
}

/**
 * Is the episode's layout sheet a picture of the timeline a render would use
 * now? Reads only.
 */
export function layoutSheetStatus(episodeDir: string, options: BuildOptions): LayoutSheetStatus {
  return layoutSheetStatusOf(episodeDir, options, () => decideEditTimeline(episodeDir, options));
}

/** layoutSheetStatus against a timeline decision already made (the render's). */
export function layoutSheetStatusOf(episodeDir: string, options: BuildOptions, decide: () => TimelineDecision): LayoutSheetStatus {
  const read = readReport(episodeDir);
  if (!read.ok) return { state: "missing", reason: read.reason };
  const { report } = read;
  let now;
  try {
    now = inputsOf(episodeDir, options, decide());
  } catch (error) {
    return { state: "stale", reasons: [`the timeline a render would use cannot be decided: ${(error as Error).message}`] };
  }
  if (report.inputsHash === now.inputsHash) return { state: "current", inputsHash: now.inputsHash, sheetHash: report.sheet.hash };
  const reasons: string[] = [];
  if (report.timeline?.hash !== now.timeline) reasons.push("the timeline changed");
  if (canonicalJson(report.kits ?? null) !== canonicalJson(now.kits)) reasons.push("the kits changed");
  if (report.renderer !== now.renderer) reasons.push("the composer changed");
  if (canonicalJson(report.rules ?? null) !== canonicalJson(now.rules)) reasons.push("the sheet's rules changed");
  if (report.scale !== now.scale) reasons.push("the scale changed");
  if (reasons.length === 0) reasons.push("its inputs hash does not match");
  return { state: "stale", reasons };
}
