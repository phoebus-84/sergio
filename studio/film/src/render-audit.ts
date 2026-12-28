// ---------------------------------------------------------------------------
// A render, audited before it becomes the unit's
// ---------------------------------------------------------------------------
// The renderer says what it made: so many frames at such a size, with sound
// or without. The audit reads the file and checks that it is so. It holds a
// render to what its cut promised — it decodes, its streams are the ones a
// render has, its size, its frame rate, its length — and a film, which alone
// is brought to a delivery loudness, to that level: the whole film, not a
// range of it, and not one too short to have a level. A render that fails is
// kept to be looked at and never becomes the unit's.
//
// What else can be measured in the file is reported and stops nothing: a true
// peak over its ceiling with the level on target, and the file's defects
// (black, a picture that does not change while the sound goes on, a hole in
// the sound, samples at full scale). A shot may be black, held or silent
// because its script says so, and the file cannot tell.
//
// The measures are @av/media-measure's, the same an episode's render is read
// with (ADR-0072).
// ---------------------------------------------------------------------------

import { auditDelivery, defectFindings, measureDefects, type DefectFinding, type DeliveryFinding } from "@av/media-measure";
import type { RenderCutResult } from "@av/video-composer";
import type { CutProblem } from "@studio/contracts/src/cut-timeline.mjs";
import type { CutLevel } from "./units.js";

/** The audit as a render's report keeps it. `reported` is what was found and did not keep the render from passing. */
export type RenderAuditReport =
  | { passed: true; checks: string[]; reported?: DeliveryFinding[] }
  | { passed: false; checks: string[]; findings: DeliveryFinding[]; reported?: DeliveryFinding[] }
  | { passed: false; error: string };

/** The file's defects as a render's report keeps them. */
export type RenderDefects =
  | { measured: true; findings: DefectFinding[] }
  | { measured: false; error: string };

export interface CutRenderAudit {
  audit: RenderAuditReport;
  defects: RenderDefects;
  /** What keeps the render from becoming the unit's. Empty when nothing does. */
  blocking: { code: string; message: string }[];
  /** What is said of the render and stops nothing. */
  warnings: CutProblem[];
}

/** Integrated loudness (EBU R 128) is read over blocks this long: a shorter file has none. */
export const LOUDNESS_BLOCK_SECONDS = 0.4;

/** A render says this many of its defects itself; the rest are in its report. */
export const DEFECTS_SAID = 8;

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const warning = (code: string, message: string): CutProblem => ({ code, path: "$", severity: "warning", message });

/** A true peak over its ceiling, with the level on target, is reported and blocks nothing. */
const onlyReported = (finding: DeliveryFinding): boolean => finding.code === "loudness-off" && finding.part === "true-peak";

/**
 * Audit the file a render made against what the renderer says it made.
 * Never throws: an audit that could not run is a render that did not pass.
 */
export async function auditCutRender(file: string, result: RenderCutResult, level: CutLevel, options: { range?: boolean; signal?: AbortSignal } = {}): Promise<CutRenderAudit> {
  // The render's own signal: a cancelled render ends the measures' FFmpeg too. The caller tells a cancel from a failed audit.
  const signal = options.signal ? { signal: options.signal } : {};
  // Only what is delivered, a film or an episode, is brought to a delivery loudness: a shot and a scene keep the levels they were mixed at, and may be silent.
  // A range is a look at part of the film, never its render: three frames of it, or a stretch where nothing sounds, are no fault.
  const promised = (level === "film" || level === "episode") && result.hasAudio && !options.range ? result.loudness?.target ?? null : null;
  // Under one block there is no integrated loudness to read: the file would be called silent, which it is not.
  const measurable = result.durationSeconds >= LOUDNESS_BLOCK_SECONDS;
  const target = measurable ? promised : null;
  // Measured beside the audit, which reads the same file.
  const measuring: Promise<RenderDefects> = measureDefects(file, signal).then(
    (found): RenderDefects => ({ measured: true, findings: defectFindings(found) }),
    (error: unknown): RenderDefects => ({ measured: false, error: said(error) }),
  );

  const warnings: CutProblem[] = [];
  if (promised && !measurable) {
    warnings.push(warning("loudness-not-held",
      `the ${level} lasts ${Number(result.durationSeconds.toFixed(3))} s, under the ${LOUDNESS_BLOCK_SECONDS} s a loudness is measured over: it is held to no level`));
  }
  let audit: RenderAuditReport;
  let blocking: CutRenderAudit["blocking"];
  try {
    const delivered = await auditDelivery(file, {
      width: result.width,
      height: result.height,
      fps: result.fps,
      frames: result.frames,
      audio: result.hasAudio ? {} : false,
      ...(target ? { loudness: { integrated: target.integrated, truePeak: target.truePeak } } : {}),
    }, signal);
    const held = delivered.findings.filter((f) => !onlyReported(f));
    const reported = delivered.findings.filter(onlyReported);
    audit = held.length === 0
      ? { passed: true, checks: delivered.checks, ...(reported.length > 0 ? { reported } : {}) }
      : { passed: false, checks: delivered.checks, findings: held, ...(reported.length > 0 ? { reported } : {}) };
    // The master is a gain and a limiter: where the limiter had to hold the peaks, it took the level down with them.
    const limited = result.loudness?.limited === true;
    blocking = held.map((f) => ({
      code: f.code,
      message: f.code === "loudness-off" && limited && f.part !== "silent"
        ? f.part === "integrated-and-true-peak"
          ? `${f.message}: the mix's peaks do not let it reach this level under this ceiling, so tame the peaks in the mix or lower the ${level}'s loudness`
          : `${f.message}: the limiter held the mix's peaks under the ceiling and the level came down with them, so tame the peaks in the mix or lower the ${level}'s loudness`
        : f.message,
    }));
    // The renderer measured the same sound and says it with why: once is enough.
    if (reported.length > 0 && target && !result.warnings.some((w) => w.code === "true-peak-over")) {
      warnings.push(warning("true-peak-over",
        `the true peak is ${delivered.loudness?.truePeak} dBTP, over the ceiling of ${target.truePeak} dBTP; the level, ${delivered.loudness?.integrated} LUFS, is on its target`));
    }
  } catch (error) {
    audit = { passed: false, error: said(error) };
    blocking = [{ code: "audit-unavailable", message: `the audit could not run: ${said(error)}` }];
  }

  const defects = await measuring;
  if (!defects.measured) {
    warnings.push(warning("defects-not-measured", `the render's defects could not be measured: ${defects.error}`));
  } else {
    for (const finding of defects.findings.slice(0, DEFECTS_SAID)) warnings.push(warning(`defect-${finding.code}`, finding.message));
    const more = defects.findings.length - DEFECTS_SAID;
    if (more > 0) warnings.push(warning("defects-more", `${more} more ${more === 1 ? "defect is" : "defects are"} in the render's report`));
  }
  return { audit, defects, blocking, warnings };
}
