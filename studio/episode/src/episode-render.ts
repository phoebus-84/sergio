// ---------------------------------------------------------------------------
// Rendering an episode through its edit timeline (avg-tk7.6, ADR-0036)
// ---------------------------------------------------------------------------
// `artifacts/edit-timeline.json` is the reviewable account of a render. It is
// rebuilt from the episode's material when that material changed, and is
// otherwise rendered exactly as it stands — a hand edit, on the web or on
// disk, is never overwritten. Renders are immutable: output/<render-id>.mp4
// with the timeline it rendered (<render-id>.timeline.json, avg-jao.5) and a
// report beside it, and output/current.json moved last — only once the file
// passed its audit (avg-3th.3).
// ---------------------------------------------------------------------------

import { defaultRenderConcurrency, renderBrowsers, renderSegmentFrames } from "./render-concurrency.js";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defectFindings, measureDefects, type DefectFinding } from "@av/media-measure";
import { auditExpectation, auditRender, EditTimelineSchema, renderTimeline, type AuditFinding, type AuditResult, type RenderResult, type RenderTimelineOptions } from "@av/remotion-composer";
import { markCache } from "@studio/contracts/src/cache-mark.mjs";
import { orRescue, newStepId, placeOutputs, whereUnitIs, withStaging, type ChangeBy, type Output } from "@studio/contracts/src/unit-outputs.mjs";
import { validateEditTimeline } from "@studio/contracts/src/edit-timeline.mjs";
import { outputProfile } from "@studio/contracts/src/output-profiles.mjs";
import { placeAsked, putCopy, putFile } from "@studio/contracts/src/guarded-write.mjs";
import {
  buildEditTimeline,
  DEFAULT_PROFILE,
  EDIT_TIMELINE_PATH,
  type BuildOptions,
  type BuildProblem,
  type EditTimelineDoc,
} from "./edit-timeline-builder.js";
import { checkEpisode, compileEpisode, isSpecDriven, libraryKitsOf, sharedRootsOf, type SeriesFinding } from "./series-compile.js";
import { requireSheetReview } from "./sheet-review.js";
import { requireNotSentBack } from "@studio/contracts/src/spec-hold.mjs";
import { provenanceBeforeRender } from "./render-provenance.js";
import { referencesInTimeline } from "./reference-pictures.js";
import { notWritable } from "./inside.js";
import { renderCacheOf, requireSameCache } from "./render-cache.js";
import { readHeldSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

const LABEL = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const describe = (problems: BuildProblem[]) => problems.map((p) => `${p.code}${p.path ? ` at ${p.path}` : ""}: ${p.message}`).join("; ");

/** The timeline cannot be built or used; `problems` say why. */
export class TimelineBuildError extends Error {
  constructor(readonly problems: BuildProblem[], lead = "the edit timeline cannot be built") {
    super(`${lead}: ${describe(problems)}`);
    this.name = "TimelineBuildError";
  }
}

/** The series rules a spec-driven timeline was checked against, and what they found. */
export interface Validation {
  /** "<id>@<version>", or null when the template names no validator. */
  validator: string | null;
  findings: SeriesFinding[];
}

/**
 * The timeline breaks its series' rules (avg-jao.3). `problems` are the
 * error findings; nothing was written or rendered.
 */
export class SeriesRulesError extends TimelineBuildError {
  readonly code = "series-rules";
  constructor(readonly validator: string | null, errors: SeriesFinding[], hint = "") {
    super(errors, `the series rules (${validator}) refuse this timeline${hint}`);
    this.name = "SeriesRulesError";
  }
}

/** The name of the check a render passes before it becomes current: what it is refused by. */
export const RENDER_AUDIT = "render-audit";

/**
 * The rendered file is not what its timeline promised (avg-3th.3). The video,
 * its timeline and its report stay in output/ to be looked at; current.json
 * was not moved.
 */
export class RenderAuditError extends Error {
  readonly code = RENDER_AUDIT;
  readonly problems: { code: string; message: string; path: string }[];
  constructor(readonly renderId: string, readonly findings: (AuditFinding | { code: "audit-unavailable"; message: string })[]) {
    super(`the render ${renderId} failed its audit (${findings.length} finding${findings.length === 1 ? "" : "s"}), so it did not become current`);
    this.name = "RenderAuditError";
    this.problems = findings.map((f) => ({ code: f.code, message: f.message, path: `output/${renderId}.mp4` }));
  }
}

const errorsOf = (validation: Validation | null) => validation?.findings.filter((f) => f.severity === "error") ?? [];

/** What to do about a refusal: the edit, the spec and takes, or the studio itself. */
function hintFor(errors: SeriesFinding[], storedAsItStands: boolean): string {
  if (errors.some((f) => f.code === "unknown-validator")) {
    return ": the template names a validator this studio does not have — update the studio, or pin a release it knows";
  }
  return storedAsItStands
    ? `: fix the edit in ${EDIT_TIMELINE_PATH}, or delete it to recompile from the spec`
    : ": change the spec or the takes";
}

const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const serialize = (timeline: unknown) => `${JSON.stringify(timeline, null, 2)}\n`;

/**
 * Write a new timeline. A different one already there — possibly a person's
 * edit — is kept first as artifacts/edit-timeline.<hash8>.bak.json, whose path
 * is returned so the caller can say where it went.
 */
function replaceTimeline(episodeDir: string, text: string): string | null {
  const path = join(episodeDir, EDIT_TIMELINE_PATH);
  const refused = notWritable(episodeDir, path);
  if (refused) throw new TimelineBuildError([{ code: "outside", path: EDIT_TIMELINE_PATH, message: refused }]);
  let backup: string | null = null;
  // Asked for before the one there is kept: refused, neither is written.
  placeAsked(path);
  if (existsSync(path)) {
    const previous = readHeldSync("cut", path);
    if (!previous.equals(Buffer.from(text, "utf-8"))) {
      backup = EDIT_TIMELINE_PATH.replace(/\.json$/, `.${sha256(previous).slice(0, 8)}.bak.json`);
      putCopy(path, join(episodeDir, backup));
    }
  }
  putFile(path, text);
  return backup;
}

/** How a spec-driven timeline was made; absent for the legacy builder's. */
export interface CompiledBy {
  /** "<id>@<version>" of the series compiler. */
  compiler: string;
  template: { id: string; version: string; hash: string };
  revision: number;
  /** The timeline rendered differs from what the compiler makes of the same inputs: a person edited it. */
  editedByHand: boolean;
}

type Produced =
  | { ok: true; timeline: EditTimelineDoc; warnings: string[]; compiledBy: CompiledBy | null }
  | { ok: false; problems: BuildProblem[] };

/**
 * The episode's timeline as its material says it should be: compiled from
 * episode-spec.json by the release's compiler when there is a spec, built by
 * buildEditTimeline otherwise. A spec that does not compile is never
 * replaced by the legacy builder's guess.
 */
function produceTimeline(episodeDir: string, options: BuildOptions): Produced {
  if (!isSpecDriven(episodeDir)) {
    const built = buildEditTimeline(episodeDir, options);
    return built.ok ? { ...built, compiledBy: null } : built;
  }
  const compiled = compileEpisode(episodeDir, { episodeRef: options.episodeRef });
  if (!compiled.ok) return compiled;
  const fixed = compiled.timeline.profile.id;
  if (options.profile !== undefined && options.profile !== fixed) {
    return {
      ok: false,
      problems: [{
        code: "profile-fixed-by-template",
        path: "episode-spec.json#$.template",
        message: `this episode's template ${compiled.template.id}@${compiled.template.version} renders ${fixed}, not ${options.profile}`,
      }],
    };
  }
  const { compiler, template, revision } = compiled;
  return {
    ok: true,
    timeline: compiled.timeline as unknown as EditTimelineDoc,
    warnings: compiled.warnings,
    compiledBy: { compiler, template, revision, editedByHand: false },
  };
}

export interface WrittenTimeline {
  timeline: EditTimelineDoc;
  /** Set when a series compiler made it from episode-spec.json. */
  compiledBy: CompiledBy | null;
  /** The series rules it was checked against; null for an episode without a spec. */
  validation: Validation | null;
  /** sha256 hex of the file as written. */
  hash: string;
  warnings: string[];
  /** Where a different previous timeline was kept, if one was replaced. */
  backup: string | null;
}

/** Check a spec-driven episode's timeline against its series rules; null for the others. */
function validate(episodeDir: string, options: BuildOptions, timeline: EditTimelineDoc): Validation | null {
  if (!isSpecDriven(episodeDir)) return null;
  const checked = checkEpisode(episodeDir, { episodeRef: options.episodeRef, timeline: timeline as never });
  if (!checked.ok) throw new TimelineBuildError(checked.problems);
  return { validator: checked.validator, findings: checked.findings };
}

/** Refuse a timeline that shows a picture kept as a reference only (ADR-0095). */
function refuseReferences(episodeDir: string, timeline: EditTimelineDoc): void {
  const problems = referencesInTimeline(episodeDir, sharedRootsOf(episodeDir), timeline);
  if (problems.length > 0) throw new TimelineBuildError(problems, "the edit timeline cannot be used");
}

/**
 * Build the timeline and write it to artifacts/edit-timeline.json — unless
 * it breaks its series' rules, in which case nothing is written.
 */
export function writeEditTimeline(episodeDir: string, options: BuildOptions): WrittenTimeline {
  requireNotSentBack(episodeDir, options.episodeRef);
  const built = produceTimeline(episodeDir, options);
  if (!built.ok) throw new TimelineBuildError(built.problems);
  refuseReferences(episodeDir, built.timeline);
  const validation = validate(episodeDir, options, built.timeline);
  const errors = errorsOf(validation);
  if (errors.length > 0) throw new SeriesRulesError(validation!.validator, errors, hintFor(errors, false));
  const text = serialize(built.timeline);
  const backup = replaceTimeline(episodeDir, text);
  return { timeline: built.timeline, compiledBy: built.compiledBy, validation, hash: sha256(text), warnings: built.warnings, backup };
}

/** Which timeline a render would use, and why — decided without writing anything. */
export interface TimelineDecision {
  timeline: EditTimelineDoc;
  /** The timeline as it would be on disk. */
  text: string;
  /** sha256 hex of `text`. */
  hash: string;
  /** Why a fresh timeline replaces the stored one, or null when the stored one is used as it stands. */
  rebuilt: string | null;
  compiledBy: CompiledBy | null;
  validation: Validation | null;
  warnings: string[];
}

/**
 * The timeline to render: the one on disk when it still describes the
 * episode's material and the profile asked for, otherwise a fresh one.
 * Reads only. For a spec-driven episode the decision carries the series
 * rules' findings on that timeline. One that shows a picture kept as a
 * reference only is refused, stored or fresh (ADR-0095).
 */
export function decideEditTimeline(episodeDir: string, options: BuildOptions): TimelineDecision {
  const decision = timelineOf(episodeDir, options);
  refuseReferences(episodeDir, decision.timeline);
  return decision;
}

function timelineOf(episodeDir: string, options: BuildOptions): TimelineDecision {
  const path = join(episodeDir, EDIT_TIMELINE_PATH);
  let stored: { text: string; doc: any } | null = null;
  if (existsSync(path)) {
    const text = readHeldTextSync("cut", path);
    try {
      stored = { text, doc: JSON.parse(text) };
    } catch (error) {
      // Possibly a person's edit, half done: never rebuild over it.
      throw new TimelineBuildError(
        [{ code: "bad-timeline", path: EDIT_TIMELINE_PATH, message: `not JSON (${(error as Error).message}); fix it, or delete it to rebuild` }],
        `${EDIT_TIMELINE_PATH} is not JSON`,
      );
    }
  }

  const storedProfile: string | undefined = stored?.doc?.profile?.id;
  const profileChange = options.profile !== undefined && options.profile !== storedProfile;
  // A spec-driven episode's profile is its template's. Otherwise a stored
  // profile outside the catalog (a hand edit) cannot be rebuilt; comparing
  // inputs does not need it.
  const specDriven = isSpecDriven(episodeDir);
  const profile = specDriven
    ? options.profile
    : options.profile ?? (storedProfile && outputProfile(storedProfile) ? storedProfile : DEFAULT_PROFILE);
  const fresh = produceTimeline(episodeDir, { ...options, profile });
  const storedProblems = stored ? validateEditTimeline(stored.doc) : [];

  if (!fresh.ok) {
    // A spec that no longer compiles is an edit to finish, not a reason to
    // render the timeline it replaced.
    if (stored && !specDriven && !profileChange && storedProblems.length === 0) {
      return {
        timeline: stored.doc,
        text: stored.text,
        hash: sha256(stored.text),
        warnings: [`the episode could not be rebuilt (${describe(fresh.problems)}); rendering it as it stands`],
        compiledBy: null,
        validation: null,
        rebuilt: null,
      };
    }
    throw new TimelineBuildError(fresh.problems);
  }

  let reason: string | null = null;
  if (!stored) reason = "there was no timeline yet";
  else if (profileChange) reason = `the profile changed from ${storedProfile ?? "none"} to ${options.profile}`;
  else {
    const before: Record<string, string> = stored.doc?.metadata?.inputs ?? {};
    const after = fresh.timeline.metadata.inputs;
    const changes = [
      ...Object.keys(after).filter((p) => p in before && before[p] !== after[p]).map((p) => `${p} changed`),
      ...Object.keys(after).filter((p) => !(p in before)).map((p) => `${p} added`),
      ...Object.keys(before).filter((p) => !(p in after)).map((p) => `${p} removed`),
    ];
    if (changes.length > 0) reason = changes.join(", ");
  }

  if (reason === null && stored) {
    if (storedProblems.length > 0) {
      throw new TimelineBuildError(storedProblems, `${EDIT_TIMELINE_PATH} as it stands is not valid; fix the edit, or delete the file to rebuild`);
    }
    const compiledBy = fresh.compiledBy && { ...fresh.compiledBy, editedByHand: stored.text !== serialize(fresh.timeline) };
    return {
      timeline: stored.doc,
      text: stored.text,
      hash: sha256(stored.text),
      rebuilt: null,
      compiledBy,
      validation: validate(episodeDir, options, stored.doc),
      warnings: fresh.warnings,
    };
  }
  const text = serialize(fresh.timeline);
  return {
    timeline: fresh.timeline,
    text,
    hash: sha256(text),
    rebuilt: reason,
    compiledBy: fresh.compiledBy,
    validation: validate(episodeDir, options, fresh.timeline),
    warnings: fresh.warnings,
  };
}

export interface CurrentTimeline extends WrittenTimeline {
  /** Why it was rebuilt, or null when the timeline on disk was used as it is. */
  rebuilt: string | null;
}

/**
 * What a render puts in place of the timeline its decision rebuilt: the new
 * one, and a different previous one beside it as a backup. None when the
 * timeline on disk is no longer the one the decision was made on (`before`):
 * a person may have edited it while the episode rendered.
 */
function rebuiltTimeline(episodeDir: string, decision: TimelineDecision, before: Buffer | null): { files: Output[]; backup: string | null; warning: string | null } {
  if (decision.rebuilt === null) return { files: [], backup: null, warning: null };
  const path = join(episodeDir, EDIT_TIMELINE_PATH);
  const now = existsSync(path) ? readHeldSync("cut", path) : null;
  if (now === null ? before !== null : before === null || !now.equals(before)) {
    return { files: [], backup: null, warning: `${EDIT_TIMELINE_PATH} changed while this rendered and was left as it is: the timeline rendered is in the render's own snapshot` };
  }
  const backup = now && !now.equals(Buffer.from(decision.text, "utf-8")) ? EDIT_TIMELINE_PATH.replace(/\.json$/, `.${sha256(now).slice(0, 8)}.bak.json`) : null;
  return { files: [...(backup ? [{ path: backup, content: now! }] : []), { path: EDIT_TIMELINE_PATH, content: decision.text, expected: now ? sha256(now).slice(0, 16) : null }], backup, warning: null };
}

/** Write what a decision rebuilt (keeping a different previous timeline as a backup). */
function applyDecision(episodeDir: string, decision: TimelineDecision): CurrentTimeline {
  const backup = decision.rebuilt !== null ? replaceTimeline(episodeDir, decision.text) : null;
  const { timeline, hash, rebuilt, compiledBy, validation, warnings } = decision;
  return { timeline, hash, rebuilt, compiledBy, validation, warnings, backup };
}

/** The timeline to render, rebuilt and written when its material changed (see decideEditTimeline). */
export function currentEditTimeline(episodeDir: string, options: BuildOptions): CurrentTimeline {
  requireNotSentBack(episodeDir, options.episodeRef);
  return applyDecision(episodeDir, decideEditTimeline(episodeDir, options));
}

export interface EpisodeRenderOptions extends BuildOptions {
  /** Lowercase kebab-case; the render id starts with it. */
  label?: string;
  /**
   * The operator key, when this process holds it: the sheet review's
   * signature is then verified. Without it (Pi) the review is held to its
   * binding alone (avg-3th.2).
   */
  operatorKey?: string | null;
  /**
   * What stands for a person's reading of the sheet. "review" (the default):
   * artifacts/layout-sheet/review.json, signed by `vpr sheet approve`.
   * "pipeline-gate": the series-production pipeline's human gate on its
   * `sheet` stage, signed and bound to layout-sheet.json's hash — only the
   * execution service, which runs `render` after that gate, may claim it. The
   * sheet must be current either way.
   */
  sheetApproval?: "review" | "pipeline-gate";
  onProgress?: (progress: number) => void;
  /** Where the render's settings are read (AVG_RENDER_CONCURRENCY and its like); the process's environment by default. */
  env?: Record<string, string | undefined>;
  /**
   * The caller asked whether a person sent the spec back (ADR-0107) when the
   * work this render is part of started: on a rented machine, before it did.
   */
  specAsked?: true;
  /**
   * What renders the timeline: renderTimeline on this machine (the default),
   * or another one that gives the same file — an engine over SSH
   * (@av/render-worker). Everything else stays here: the checks before, the
   * output's name, the audit, current.json.
   */
  render?: (options: RenderTimelineOptions) => Promise<RenderResult>;
  /**
   * Cancels the render once the file is made: the defects' FFmpeg is ended,
   * the file is removed and nothing moves. Neither renderTimeline nor
   * @av/remotion-composer's audit takes a signal yet: they run to their end.
   */
  signal?: AbortSignal;
  /** Who asked, and the run it is part of: the agent, a run of its own, by default. */
  by?: ChangeBy;
}

/**
 * What measuring the rendered file found beyond what the audit holds it to:
 * black, a picture that does not change while the sound goes on, a hole in
 * the sound, samples at full scale, each with its time. Reported, never a
 * reason to refuse a render: a held still or a second of black may be what
 * the script asked for, and the file cannot say.
 */
export type RenderDefects =
  | { measured: true; findings: DefectFinding[] }
  | { measured: false; error: string };

export interface EpisodeRender {
  renderId: string;
  outputPath: string;
  reportPath: string;
  rebuilt: string | null;
  backup: string | null;
  warnings: string[];
  compiledBy: CompiledBy | null;
  validation: Validation | null;
  result: RenderResult;
  /** What the audit checked; it passed, or the render would have thrown RenderAuditError. */
  audit: AuditResult;
  /** The file's defects, as the report has them. */
  defects: RenderDefects;
  /** How many Chrome tabs rendered it, chosen for this machine as it was then. */
  concurrency: number;
}

/**
 * Refuse a timeline that is not to be drawn, the episode's or a section's
 * (sections.ts): one that breaks its series' rules, whose sheet a person did
 * not approve, or whose archive media are not those of their records. Answers
 * what the operator's mode has reported instead.
 */
export function requireRenderable(episodeDir: string, options: BuildOptions & Pick<EpisodeRenderOptions, "operatorKey" | "sheetApproval">, decision: TimelineDecision): string[] {
  const errors = errorsOf(decision.validation);
  if (errors.length > 0) {
    throw new SeriesRulesError(decision.validation!.validator, errors, hintFor(errors, decision.rebuilt === null));
  }
  // A spec-driven episode renders only the timeline whose sheet a person approved.
  requireSheetReview(episodeDir, options, decision, options.operatorKey ?? null, options.sheetApproval ?? "review");
  // Archive media that no longer match their records: refused, or reported, by the operator's mode.
  return provenanceBeforeRender(episodeDir);
}

/**
 * Render the episode's current timeline to output/<render-id>.mp4.
 *
 * The video is made in a hidden folder of the episode and put in output/ once
 * it was read back, with its report and the timeline rebuilt for it, what they
 * replace kept (ADR-0088); output/current.json moves last. A failure leaves
 * the episode as it was. The caller serialises renders of one episode (current.json).
 */
export async function renderEpisode(episodeDir: string, options: EpisodeRenderOptions): Promise<EpisodeRender> {
  const label = options.label ?? "render";
  if (!LABEL.test(label)) throw new Error(`label "${label}" must be lowercase kebab-case`);
  // Asked as the render starts, and never after: one under way ends (ADR-0107).
  if (!options.specAsked) requireNotSentBack(episodeDir, options.episodeRef);
  const stored = join(episodeDir, EDIT_TIMELINE_PATH);
  const before = existsSync(stored) ? readHeldSync("record", stored) : null;
  const decision = decideEditTimeline(episodeDir, options);
  const by = { ...options.by, correlationId: options.by?.correlationId ?? newStepId() };
  // Refused before anything is written: not even a rebuilt timeline.
  const provenance = requireRenderable(episodeDir, options, decision);
  const cacheDir = renderCacheOf(episodeDir);
  await markCache(whereUnitIs(episodeDir).root, episodeDir);
  const current = { ...decision, warnings: [...decision.warnings, ...provenance] };

  const outputDir = join(episodeDir, "output");
  const renderId = `${label}-${Date.now()}-${current.hash.slice(0, 8)}`;
  const outputPath = join(outputDir, `${renderId}.mp4`);
  const reportPath = join(outputDir, `${renderId}.report.json`);
  const snapshot = `${renderId}.timeline.json`;
  // What the file must be, read before minutes of render: a timeline the audit cannot read is refused here.
  const parsed = EditTimelineSchema.parse(current.timeline);
  const expectation = auditExpectation(parsed);

  const env = options.env ?? process.env;
  // As many Chrome tabs as this machine's memory and cores allow now: a starved render crashes its browser (avg-dcf.8).
  const concurrency = defaultRenderConcurrency(env);
  // Shorter cached segments let more browsers draw at once (AVG_RENDER_SEGMENT_SECONDS).
  const segmentFrames = renderSegmentFrames({ fps: parsed.fps, env });
  return withStaging(episodeDir, async (staging) => {
    const madePath = join(staging, `${renderId}.mp4`);
    let result: RenderResult = await (options.render ?? renderTimeline)({
        timeline: current.timeline,
        assetRoot: episodeDir,
        sharedRoots: sharedRootsOf(episodeDir),
        kits: libraryKitsOf(episodeDir, options),
        cacheDir,
        concurrency,
        browsers: renderBrowsers({ concurrency, env }),
        ...(segmentFrames !== undefined ? { segmentFrames } : {}),
        outputPath: madePath,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
    result = { ...result, path: outputPath };
    // Drawn, on a machine that may be paid for: whatever fails from here to its placing, it is kept and said (ADR-0088).
    return orRescue(episodeDir, [{ path: outputPath, temporary: madePath }], by, async () => {
      requireSameCache(episodeDir);
      // Measured beside the audit, which reads the same file: what it finds is reported, and so is not finding out.
      const measuring: Promise<RenderDefects> = measureDefects(madePath, options.signal ? { signal: options.signal } : {}).then(
        (found): RenderDefects => ({ measured: true, findings: defectFindings(found) }),
        (error: unknown): RenderDefects => ({ measured: false, error: error instanceof Error ? error.message : String(error) }),
      );
      // An audit that cannot run (FFmpeg missing or failing) is recorded like a failed one: the render stays, never current.
      let audit: AuditResult | null = null;
      let auditError: string | null = null;
      try {
        audit = await auditRender(madePath, expectation);
      } catch (error) {
        auditError = error instanceof Error ? error.message : String(error);
      }
      const defects = await measuring;
      // Cancelled while it was read back: the episode is as it was. One drawn here is not kept; one drawn elsewhere, on a machine that may be paid for, is.
      if (options.signal?.aborted) {
        if (!options.render) rmSync(madePath, { force: true });
        throw new Error(`the render ${renderId} was cancelled`);
      }
      const timeline = rebuiltTimeline(episodeDir, decision, before);
      if (timeline.warning) current.warnings.push(timeline.warning);

      // The exact text rendered: a later version is compared with it section by section.
      const report = serialize({
        renderId,
        createdAt: new Date().toISOString(),
        timeline: { path: EDIT_TIMELINE_PATH, hash: `sha256:${current.hash}`, snapshot },
        ...(current.compiledBy ? { compiledBy: current.compiledBy } : {}),
        ...(current.validation ? { validation: current.validation } : {}),
        ...(current.rebuilt ? { rebuilt: current.rebuilt } : {}),
        ...(current.warnings.length > 0 ? { warnings: current.warnings } : {}),
        render: { ...result, path: `${renderId}.mp4` },
        audit: audit === null ? { passed: false, error: auditError } : audit.passed ? { passed: true, checks: audit.checks } : { passed: false, checks: audit.checks, findings: audit.findings },
        defects,
      });
      await placeOutputs(episodeDir, [
        ...timeline.files, { path: outputPath, temporary: madePath }, { path: join(outputDir, snapshot), content: decision.text }, { path: reportPath, content: report },
      ], by, { rescue: true });
      if (audit === null) throw new RenderAuditError(renderId, [{ code: "audit-unavailable", message: `the audit could not run: ${auditError}` }]);
      if (!audit.passed) throw new RenderAuditError(renderId, audit.findings);
      await placeOutputs(episodeDir, [{ path: join(outputDir, "current.json"), content: serialize({ renderId, path: `${renderId}.mp4` }) }], by);

      return {
        renderId,
        outputPath,
        reportPath,
        rebuilt: current.rebuilt,
        backup: timeline.backup,
        warnings: current.warnings,
        compiledBy: current.compiledBy,
        validation: current.validation,
        result,
        audit,
        defects,
        concurrency,
      };
    });
  });
}
