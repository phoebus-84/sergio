import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, realpath, readFile, stat } from "node:fs/promises";
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ffmpegOf } from "@av/media-input/programs";
import { runBlender, probe } from "@av/blender";
import { searchAssets, assetFiles, downloadAsset } from "@av/blender/poly-haven";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { reportMaking } from "@studio/contracts/src/write-ledger.mjs";
import { resolveConfig } from "./config.js";
import { guardEpisodePath, PATH_LINK_ESCAPE } from "./trust-guards.js";
import { blenderApprovalAnswer, blenderKey, MACHINE_PARAM, placeBlender, placeLines, renderFrames, runBlenderBatch, type BlenderJobSpec } from "./blender-place.js";
import { APPROVED_USD_PARAM } from "./rented.js";
import { guardWorkspacePath, WORKSPACE_PARAMS, workspaceOf, type WorkspaceParams } from "./workspace-target.js";
import { jsonText, putInUnit, stagedFiles, withStaging, type Output } from "./unit-writes.js";
import { readHeldText, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

const identity = {
  channel: Type.String(), series: Type.String(), episode: Type.String(),
};
type Episode = { channel: string; series: string; episode: string };
const settings = Type.Object({
  engine: Type.Optional(StringEnum(["eevee", "cycles"] as const)),
  width: Type.Optional(Type.Integer({ minimum: 16, maximum: 7680 })),
  height: Type.Optional(Type.Integer({ minimum: 16, maximum: 4320 })),
  fps: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })),
  frameStart: Type.Optional(Type.Integer({ minimum: 1 })),
  frameEnd: Type.Optional(Type.Integer({ minimum: 1 })),
  samples: Type.Optional(Type.Integer({ minimum: 1, maximum: 4096 })),
  seed: Type.Optional(Type.Integer({ minimum: 0 })),
  device: Type.Optional(StringEnum(["cpu", "cuda", "optix", "hip", "metal", "oneapi"] as const)),
});

/** Lexical AND realpath containment, including symlinks in existing parents. */
export async function blenderEpisodePath(root: string, ref: Episode, input: string): Promise<string> {
  const path = input.replace(/^@/, "");
  if (isAbsolute(path)) throw new Error("Use an episode-relative path");
  const guard = await guardEpisodePath(root, ref.channel, ref.series, ref.episode, path);
  // A link out of the episode is said below in this adapter's own, narrower words (a dangling link is refused here even inside).
  if (!guard.allowed && guard.code !== PATH_LINK_ESCAPE) throw new Error(guard.reason);
  const episode = episodePath(root, ref.channel, ref.series, ref.episode);
  const actualRoot = await realpath(root);
  const actualEpisode = await realpath(episode);
  const inside = (base: string, target: string) => target === base || target.startsWith(base + sep);
  if (!inside(actualRoot, actualEpisode)) throw new Error("Episode symlink escapes library");
  const target = resolve(episode, path);
  let parent = target;
  while (true) {
    try {
      const actual = await realpath(parent);
      if (!inside(actualEpisode, actual)) throw new Error("Path symlink escapes episode");
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      // A dangling symlink must not pass as a new directory.
      const { lstat } = await import("node:fs/promises");
      try { if ((await lstat(parent)).isSymbolicLink()) throw new Error("Dangling symlink"); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      if (parent === episode) throw err;
      parent = dirname(parent);
    }
  }
  if (!guard.allowed) throw new Error(guard.reason);
  return guard.resolved!;
}
async function requireComposition(capability: string): Promise<void> {
  const manifest = JSON.parse(await readFile(new URL("../../../composed.json", import.meta.url), "utf8"));
  if (manifest.capabilities?.[capability]?.provider !== "blender") {
    throw new Error(`${capability} is not bound to blender; run compose with the blender, studio or full profile`);
  }
  // Stored readiness is not authoritative: runBlender probes the live binary.
}
export async function blenderCapabilityStatus(): Promise<Record<string, { available: boolean; detail: string }>> {
  const health = probe();
  let noEncoding: string | null = null;
  try {
    const ffmpeg = spawnSync(ffmpegOf(), ["-version"], { timeout: 5000, stdio: "ignore" });
    if (ffmpeg.error || ffmpeg.status !== 0) noEncoding = "FFmpeg unavailable for animation encoding";
  } catch (error) {
    noEncoding = (error as Error).message;
  }
  const result: Record<string, { available: boolean; detail: string }> = {};
  for (const capability of ["scene.create", "scene.render"]) {
    try {
      await requireComposition(capability);
      result[capability] = capability === "scene.render" && noEncoding
        ? { available: false, detail: `${health.detail}; ${noEncoding}` }
        : health;
    } catch (err) {
      result[capability] = { available: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
  return result;
}
/** A new folder for a download, in an episode or in a channel's source; an error saying what to give when the names are of neither. */
async function downloadDir(params: WorkspaceParams): Promise<string> {
  const { libraryRoot } = await resolveConfig();
  const unit = workspaceOf(libraryRoot, params);
  const made = `assets/blender/downloads/${randomUUID()}`;
  if (unit.kind === "episode") return blenderEpisodePath(libraryRoot, unit, made);
  const guard = await guardWorkspacePath(libraryRoot, unit, made);
  if (!guard.allowed) throw new Error(guard.reason);
  return guard.resolved!;
}
async function attempt(ref: Episode, scene: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(scene)) throw new Error("Invalid sceneId");
  const { libraryRoot } = await resolveConfig();
  const outputDir = await blenderEpisodePath(libraryRoot, ref, `assets/blender/${scene}/${randomUUID()}`);
  return { libraryRoot, outputDir };
}
/** What names `from`, in a value and all it holds, names `to`. */
function movedTo<T>(value: T, from: string, to: string): T {
  if (typeof value === "string") return value.split(from).join(to) as T;
  if (Array.isArray(value)) return value.map((item) => movedTo(item, from, to)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, movedTo(item, from, to)])) as T;
  return value;
}

/** An attempt's files as they go in the unit: its records say where they are there, not where they were made. */
async function attemptFiles(made: string, final: string): Promise<Output[]> {
  return Promise.all((await stagedFiles(made, final)).map(async (file) => {
    if (!["manifest.json", "request.json"].includes(basename(file.path))) return file;
    return { path: file.path, content: jsonText(movedTo(JSON.parse(await readHeldText("record", file.temporary)), made, final)) };
  }));
}

/** Whether every frame of an attempt was drawn: what failed since is the joining, minutes against hours. */
function allDrawn(made: string, frames: number): boolean {
  try {
    return readdirSync(join(made, "frames")).filter((name) => /^\d{6}\.png$/.test(name) && statSync(join(made, "frames", name)).size > 0).length >= frames;
  } catch {
    return false;
  }
}

/** A failed attempt's error with the end of what Blender or FFmpeg said: the attempt goes, with its logs, unless its frames are all drawn (`keptAt`). */
function failedAttempt(error: Error, made: string, keptAt?: string): Error {
  const said = ["encode.log", "blender.log"].map((name) => {
    try { return readHeldTextSync("record", join(made, name)).trim().split("\n").slice(-8).join("\n"); } catch { return ""; }
  }).find(Boolean);
  const why = error.message.replace(/; attempt: .*$/s, "").replace(/; see \S+$/, "");
  const left = keptAt ? `every frame was drawn and is kept in ${keptAt}/frames: join them into the video rather than render again` : "nothing was kept";
  return new Error(`${why}: ${left}${said ? `. The last it said:\n${said}` : ""}`, { cause: error });
}

const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value, null, 2) }];

export function registerBlenderTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "pva_blender_probe", label: "Blender readiness",
    description: "Probe local Blender version. Requires Blender 4.2–4.x or 5.2.x; reports failure without substituting another renderer.",
    parameters: Type.Object({}),
    async execute() { const result = probe(); return { content: text(result), details: result }; },
  });
  pi.registerTool({
    name: "pva_blender_create_scene", label: "Create Blender scene",
    description: "Build an editable .blend with reviewed Blender Python (bpy, keyframes, Geometry Nodes, appended assets). Full local code execution, NOT sandboxed. Writes a new immutable attempt, never a current deliverable. Load blender-scene skill first.",
    parameters: Type.Object({ ...identity,
      sceneId: Type.String(), scriptPath: Type.String({ description: "Reviewed .py path relative to episode" }),
      blendPath: Type.Optional(Type.String({ description: "Optional saved scene to revise, relative to episode" })),
      trustedInput: Type.Boolean({ description: "Must be true only after reviewing the input; not a substitute for required human approval" }),
      settings: Type.Optional(settings),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 86400000 })),
    }),
    async execute(_id, params, signal, onUpdate) {
      await requireComposition("scene.create");
      const { libraryRoot, outputDir } = await attempt(params, params.sceneId);
      const scriptPath = await blenderEpisodePath(libraryRoot, params, params.scriptPath);
      const blendPath = params.blendPath ? await blenderEpisodePath(libraryRoot, params, params.blendPath) : undefined;
      onUpdate?.({ content: text({ status: "building", outputDir }), details: {} });
      const result = await runBlender({ mode: "create", outputDir, scriptPath, blendPath,
        trustedInput: params.trustedInput, settings: params.settings }, { signal, timeoutMs: params.timeoutMs });
      return { content: text(result), details: result };
    },
  });
  pi.registerTool({
    name: "pva_blender_render", label: "Render Blender scene",
    description: "Render a saved .blend to one PNG preview or PNG sequence + silent H.264 MP4 using Eevee or Cycles. Accepts artist-edited scenes. New attempt, cancellable, no automatic promotion. Composite audio/captions with video composer. Defaults are cheap preview settings; final settings must be explicit. " +
      "Runs where `machine` says, else the series', channel's or library's executors.blender, else the machines file's prefer.blender, else here; the files the .blend names travel with it when they are in the channel or film, named relative to the .blend. " +
      "`batch` renders several scenes of the episode in one call: on a rented machine one machine serves them all (started, the operator's approved cap reserved in the budget first, Eevee scenes side by side on its GPU, deleted after, its cost recorded); here or on a fixed workstation one after the other. " +
      "A rented machine starts only with approvedUsd: without it the answer is the estimate and the cap to ask the operator for.",
    parameters: Type.Object({ ...identity,
      sceneId: Type.Optional(Type.String({ description: "The scene to render (one); or give batch" })),
      blendPath: Type.Optional(Type.String({ description: "Saved .blend path relative to episode (one); or give batch" })),
      mode: StringEnum(["preview", "animation"] as const), trustedInput: Type.Boolean(),
      settings: Type.Optional(settings),
      batch: Type.Optional(Type.Array(Type.Object({
        sceneId: Type.String(), blendPath: Type.String({ description: "Saved .blend path relative to episode" }),
        mode: Type.Optional(StringEnum(["preview", "animation"] as const)),
        settings: Type.Optional(settings),
      }), { minItems: 1, maxItems: 64, description: "Several scenes in one call, each with its own blend and, over the call's, its own mode and settings. Instead of sceneId and blendPath" })),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 86400000 })),
      machine: MACHINE_PARAM,
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_id, params, signal, onUpdate) {
      await requireComposition("scene.render");
      if (params.batch && (params.sceneId || params.blendPath)) throw new Error("Give sceneId and blendPath for one scene, or batch for several, not both");
      const items = params.batch ?? (params.sceneId && params.blendPath ? [{ sceneId: params.sceneId, blendPath: params.blendPath }] : null);
      if (!items) throw new Error("sceneId and blendPath are required (or batch)");
      const { libraryRoot } = await resolveConfig();
      const asked = items.map((item) => {
        const mode = ("mode" in item && item.mode) || params.mode;
        const merged = { ...(params.settings ?? {}), ...(("settings" in item && item.settings) || {}) };
        return { item, mode, merged, frames: renderFrames(mode, merged), engine: merged.engine ?? "eevee" };
      });
      // A rented machine starts only with the operator's cap: without it, the estimate and the cap to ask for, before any attempt is made.
      const where = await placeBlender(libraryRoot, params.machine, signal, { channel: params.channel, series: params.series });
      const waiting = blenderApprovalAnswer(where, libraryRoot, asked, params.approvedUsd);
      if (waiting) return waiting;
      const episodeDir = episodePath(libraryRoot, params.channel, params.series, params.episode);
      // Blender and FFmpeg write in a hidden folder of the unit; what a scene gave is put in its attempt's folder once it is whole.
      return withStaging(episodeDir, async (staging) => {
        const prepared: { sceneId: string; outputDir: string; finalDir: string; spec: BlenderJobSpec<Awaited<ReturnType<typeof runBlender>>> }[] = [];
        for (const { item, mode, merged, frames, engine } of asked) {
          const { outputDir: finalDir } = await attempt(params, item.sceneId);
          const outputDir = join(staging, basename(finalDir));
          const blendPath = await blenderEpisodePath(libraryRoot, params, item.blendPath);
          if (!(await stat(blendPath)).isFile()) throw new Error(`Save ${item.blendPath} before rendering`);
          const request = { mode, outputDir, blendPath, trustedInput: params.trustedInput, ...(Object.keys(merged).length > 0 ? { settings: merged } : {}) };
          prepared.push({
            sceneId: item.sceneId, outputDir, finalDir,
            spec: {
              kind: "render", request, local: () => runBlender(request, { signal, timeoutMs: params.timeoutMs }),
              key: blenderKey(params.channel, params.series, params.episode), allowedRoots: [resolve(libraryRoot, params.channel)],
              frames, engine, timeoutMs: params.timeoutMs,
            },
          });
        }
        const say = (status: Record<string, unknown>) => onUpdate?.({ content: text(status), details: {} });
        say({ status: "rendering", scenes: prepared.map((p) => p.sceneId), machine: where.kind === "local" ? "local" : where.machine.name, ...(where.kind === "rented" ? { rented: true } : {}) });
        const batch = await runBlenderBatch(where, prepared.map((p) => p.spec), {
          libraryRoot, unit: { channel: params.channel, series: params.series, episode: params.episode },
          ...(signal ? { signal } : {}), onLog: (line) => say({ status: "rendering", log: line }),
          ...(params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
        });
        const files: Output[] = [];
        for (const [i, r] of batch.results.entries()) {
          const { outputDir, finalDir } = prepared[i]!;
          if (r.ok) {
            files.push(...await attemptFiles(outputDir, finalDir));
            r.value = movedTo(r.value, outputDir, finalDir);
          } else if (asked[i]!.mode === "animation" && allDrawn(outputDir, asked[i]!.frames)) {
            files.push(...await attemptFiles(outputDir, finalDir));
            r.error = failedAttempt(r.error, outputDir, relative(episodeDir, finalDir));
          } else r.error = failedAttempt(r.error, outputDir);
        }
        if (files.length > 0) await putInUnit(libraryRoot, episodeDir, files);
        const ranOn = (machine?: Parameters<typeof placeLines>[1]) => placeLines(where, machine, batch.rented)[0]?.trim() ?? "this machine";
        const rented = batch.rented ? {
          machine: batch.rented.machine, provider: batch.rented.provider, type: batch.rented.type, region: batch.rented.region,
          seconds: Math.round(batch.rented.seconds), startSeconds: batch.rented.startSeconds !== undefined ? Math.round(batch.rented.startSeconds) : undefined,
          pricePerHour: batch.rented.pricePerHour, cost: batch.rented.cost, estimate: { seconds: Math.round(batch.rented.estimate.seconds), usd: batch.rented.estimate.usd, basis: batch.rented.estimate.basis },
          ledger: batch.rented.ledger, deleted: true,
        } : undefined;
        if (!params.batch) {
          const only = batch.results[0]!;
          if (!only.ok) throw only.error;
          const result = only.value;
          return {
            content: text({ ...result, episodeRelativeMedia: result.mediaPath ? relative(episodeDir, result.mediaPath) : undefined, ranOn: ranOn(result.machine), ...(rented ? { rented } : {}) }),
            details: { ...result, ...(rented ? { rented } : {}) },
          };
        }
        const results = batch.results.map((r, i) => r.ok
          ? { sceneId: prepared[i]!.sceneId, ok: true, outputDir: r.value.outputDir, mediaPath: r.value.mediaPath, frameCount: r.value.frameCount, episodeRelativeMedia: r.value.mediaPath ? relative(episodeDir, r.value.mediaPath) : undefined }
          : { sceneId: prepared[i]!.sceneId, ok: false, error: r.error.message });
        const failed = results.filter((r) => !r.ok).length;
        const summary = { rendered: results.length - failed, failed, ranOn: ranOn(), ...(rented ? { rented } : {}), results };
        return { content: text(summary), details: summary, ...(failed === results.length ? { isError: true as unknown as boolean } : {}) };
      });
    },
  });
  pi.registerTool({
    name: "pva_poly_haven", label: "Poly Haven assets",
    description: "Search CC0 Poly Haven assets, list explicit file/resolution keys, or download one selected file with checksum/provenance and byte budget. Models may need separate dependencies; does not install add-ons or run downloaded code. Output is limited to 100 file entries. A download goes in an episode (series and episode) or in a channel's source (source).",
    parameters: Type.Object({ ...WORKSPACE_PARAMS,
      action: StringEnum(["search", "files", "download"] as const),
      assetType: Type.Optional(StringEnum(["hdris", "textures", "models"] as const)),
      query: Type.Optional(Type.String()), assetId: Type.Optional(Type.String()),
      fileKey: Type.Optional(Type.String()),
      maxBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 2147483648 })),
    }),
    async execute(_id, params, signal) {
      await requireComposition("scene.create");
      const networkSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000);
      if (params.action === "search") {
        const result = await searchAssets(params.assetType ?? "hdris", params.query ?? "", networkSignal);
        return { content: text(result), details: {} };
      }
      if (!params.assetId) throw new Error("assetId required");
      if (params.action === "files") {
        const files = await assetFiles(params.assetId, networkSignal);
        return { content: text({ files: files.slice(0, 100), total: files.length }), details: {} };
      }
      if (!params.fileKey) throw new Error("fileKey required; list files first");
      const outputDir = await downloadDir(params);
      await mkdir(dirname(outputDir), { recursive: true });
      const { assetId, fileKey } = params;
      const result = await reportMaking(outputDir, () => downloadAsset(assetId, fileKey, outputDir, { maxBytes: params.maxBytes, signal: networkSignal }), {
        made: (asset) => [asset.path, join(outputDir, "asset.json")],
      });
      return { content: text(result), details: result };
    },
  });
}
