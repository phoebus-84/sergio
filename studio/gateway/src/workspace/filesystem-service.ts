// ---------------------------------------------------------------------------
// Filesystem-backed workspace service
// ---------------------------------------------------------------------------
// Scans the library directory for channels, series, and episodes.
// ---------------------------------------------------------------------------

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { notInLibrary, type NotInLibrary, type WorkspaceService } from "./service.js";
// These live in the contracts module; service.ts imports them without
// re-exporting, so take them from the source rather than through it.
import type { ChannelSummary, SeriesSummary, EpisodeSummary, EpisodeDetail, EpisodeStatus, EpisodeRender, EpisodeScene } from "../contracts/types.js";
import { loadNarrationManifest } from "@studio/adapters";
import { referenceLook } from "@studio/contracts/src/research.mjs";
import {
  SERIES_CONTAINER,
  EPISODES_CONTAINER,
  seriesContainerPath,
  episodesContainerPath,
  episodePath,
  seriesPath,
} from "@studio/contracts/src/layout.mjs";
import { projectKind, unitLevel } from "@studio/contracts/src/layout.mjs";
import { libraryUrlPath } from "@studio/contracts/src/library-url.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { cutStatus, filmUnit, listScenes, listShots, readManifest, sceneUnit, shotUnit, type RenderState } from "@studio/film";
import { defaultPipeline, pipelineOf, unreadDeclaration } from "@studio/runtime";
import { requestLedger } from "@studio/contracts/src/turn-files.mjs";
import { withLedger } from "@studio/contracts/src/write-ledger.mjs";
import { materializeSceneSpine, readSceneSpine } from "./scene-spine.js";
import { listedEntry } from "./listed.js";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import type { JournalEventType } from "@studio/contracts/src/journal.mjs";
import { readHeldText } from "@studio/contracts/src/held-files.mjs";
import { whyNotRead } from "@studio/contracts/src/regular-file.mjs";

/** A file that an episode's status is judged by, there and not to be read. */
class NotJudged extends Error {}

/** The text of such a file. One that is not there is the system's own error. */
async function judgedBy(epPath: string, file: string): Promise<string> {
  const at = path.join(epPath, ...file.split("/"));
  try {
    return await readHeldText("record", at);
  } catch (error) {
    if (await fs.lstat(at).then(() => true, () => false)) throw new NotJudged(`${file} cannot be read: ${whyNotRead(error)}. A person mends it or takes it away`);
    throw error;
  }
}

/** A film unit's state, in the vocabulary the studio's library lists speak. */
const FILM_STATUS: Record<RenderState, EpisodeStatus> = {
  "no-cut": "idle",
  "invalid-cut": "blocked",
  blocked: "blocked",
  "not-rendered": "running",
  stale: "running",
  preview: "running",
  current: "completed",
};

/**
 * Content directories at a level.
 *
 * Dot-prefixed entries are metadata and underscore-prefixed entries are
 * reserved holding areas; neither is ever content. Nothing else needs
 * excluding, because layout 2 puts series inside `series/` and episodes inside
 * `episodes/`. The denylist of "names that are not a series" this replaces
 * meant adding a `characters/` folder to a channel invented a phantom series.
 */
/**
 * A channel's, a series' or an episode's title, from its channel.json,
 * series.json or episode.json: null when the file holds none (#207).
 */
async function jsonTitle(file: string): Promise<string | null> {
  try {
    return unitTitle(JSON.parse(await fs.readFile(file, "utf-8")));
  } catch {
    return null;
  }
}

function isContentDirectory(entry: import("node:fs").Dirent): boolean {
  return listedEntry(entry.name, entry.isDirectory());
}

export class FileSystemWorkspaceService implements WorkspaceService {
  private roots: string[];

  /** `warn` is told, once, of each file a unit's status is judged by that cannot be read. */
  constructor(roots: string[], private readonly warn: (message: string) => void = () => undefined) {
    this.roots = roots;
  }

  async listChannels(): Promise<ChannelSummary[]> {
    const channels: ChannelSummary[] = [];

    for (const root of this.roots) {
      try {
        const entries = await fs.readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (!isContentDirectory(entry)) continue;
          if (projectKind(root, entry.name) === "film") {
            const manifest = readManifest<{ title?: string }>(root, filmUnit(entry.name)).manifest;
            channels.push({
              slug: entry.name,
              title: unitTitle(manifest),
              seriesCount: listScenes(root, entry.name).scenes.length,
              kind: "film",
            });
            continue;
          }
          const seriesList = await this.countSeries(path.join(root, entry.name));

          channels.push({
            slug: entry.name,
            title: await jsonTitle(path.join(root, entry.name, "channel.json")),
            seriesCount: seriesList.length,
            kind: "channel",
          });
        }
      } catch { /* root not accessible */ }
    }

    return channels;
  }

  async listSeries(channel: string): Promise<SeriesSummary[]> {
    const series: SeriesSummary[] = [];

    for (const root of this.roots) {
      if (projectKind(root, channel) === "film") {
        // A film's scenes, in the order the film runs.
        for (const { scene, sequence, act } of listScenes(root, channel).scenes) {
          const manifest = readManifest<{ title?: string }>(root, sceneUnit(channel, scene)).manifest;
          series.push({
            slug: scene,
            title: unitTitle(manifest),
            episodeCount: listShots(root, channel, scene).order.length,
            sequence,
            act,
          });
        }
        continue;
      }
      // Layout 2: series live in <channel>/series/, never loose in the channel.
      const container = seriesContainerPath(root, channel);
      try {
        const entries = await fs.readdir(container, { withFileTypes: true });
        for (const entry of entries) {
          if (!isContentDirectory(entry)) continue;

          const seriesPath = path.join(container, entry.name);
          const epCount = await this.countEpisodes(seriesPath);

          series.push({
            slug: entry.name,
            title: await jsonTitle(path.join(seriesPath, "series.json")),
            episodeCount: epCount,
          });
        }
      } catch { /* channel not in this root */ }
    }

    return series;
  }

  async listEpisodes(channel: string, series: string): Promise<EpisodeSummary[]> {
    const episodes: EpisodeSummary[] = [];

    for (const root of this.roots) {
      if (projectKind(root, channel) === "film") {
        // A scene's shots, in the order they are cut; the film's reference pictures read once for all.
        const references = referenceLook(root, channel);
        for (const shot of listShots(root, channel, series).order) {
          const ref = shotUnit(channel, series, shot);
          const manifest = readManifest<{ title?: string }>(root, ref).manifest;
          const state = cutStatus(root, ref, references).state;
          const unread = this.unreadPipeline(root, ref);
          episodes.push({
            slug: shot,
            title: unitTitle(manifest),
            status: unread ? "blocked" : FILM_STATUS[state],
            currentDeliverable: state === "current",
            blocked: unread !== null || state === "blocked" || state === "invalid-cut",
            staleCount: state === "stale" ? 1 : 0,
            pipeline: this.resolvePipeline(root, channel, series, shot),
            updatedAt: new Date().toISOString(),
          });
        }
        continue;
      }
      const seriesPath = episodesContainerPath(root, channel, series);
      try {
        const entries = await fs.readdir(seriesPath, { withFileTypes: true });
        for (const entry of entries) {
          if (!isContentDirectory(entry)) continue;

          episodes.push(await this.episodeSummary(root, channel, series, entry.name));
        }
      } catch { /* series not found */ }
    }

    return episodes;
  }

  /** An episode of a channel's series as the listing gives it: what its making answers too (ADR-0098). */
  async episodeSummary(root: string, channel: string, series: string, episode: string): Promise<EpisodeSummary> {
    const epPath = episodePath(root, channel, series, episode);
    return {
      slug: episode,
      title: await jsonTitle(path.join(epPath, "episode.json")),
      status: (await this.standingOf(root, { channel, series, episode }, epPath)).status,
      pipeline: this.resolvePipeline(root, channel, series, episode),
      updatedAt: new Date().toISOString(),
    };
  }

  async getEpisode(channel: string, series: string, episode: string): Promise<EpisodeDetail | null> {
    for (const root of this.roots) {
      const epPath = episodePath(root, channel, series, episode);
      // Every asset URL below goes through this. Hand-built template literals
      // here once omitted the `series/` and `episodes/` containers, so the
      // studio requested layout-1 paths and got 404 on every image, narration
      // clip and render — which in the browser reads as "the asset was never
      // generated" rather than "the URL is wrong".
      const urlFor = (relative: string): string =>
        libraryUrlPath({ channel, series, episode }, relative) ?? "";
      try {
        await fs.access(epPath);
        const isFilm = unitLevel(root, { channel, series, episode }) !== "episode";
        const standing = isFilm ? null : await this.standingOf(root, { channel, series, episode }, epPath);
        const status = standing?.status ?? "idle";
        const pipeline = this.resolvePipeline(root, channel, series, episode);
        const base: EpisodeDetail = {
          slug: episode,
          title: await jsonTitle(path.join(epPath, "episode.json")),
          status,
          pipeline,
          updatedAt: new Date().toISOString(),
          ...(standing?.why ? { blocked: true, blockedReason: standing.why } : {}),
        };

        // A film's unit — a shot, a scene, the film — has a cut and renders, not
        // an episode's scene spine: its detail is its state and its render.
        if (isFilm) {
          const unit = { channel, series, episode };
          const film = cutStatus(root, unit);
          const why = this.unreadPipeline(root, unit) ?? (film.state === "blocked" || film.state === "invalid-cut" ? film.reason : null);
          const manifest = readManifest<{ title?: string }>(root, unit).manifest;
          const pick = film.final?.fresh ? film.final : film.preview?.fresh ? film.preview : film.final ?? film.preview;
          let render: EpisodeRender | null = null;
          if (pick) {
            const file = path.join(epPath, "output", pick.path);
            try {
              const stat = await fs.stat(file);
              render = {
                // A pointer whose path leaves output/ is not reported (see cutStatus): this is never null.
                url: libraryUrlPath({ kind: "film", channel, series, episode }, `output/${pick.path}`) ?? "",
                file: path.basename(file), size: stat.size, generatedAt: stat.mtime.toISOString(),
                renderId: pick.renderId, quality: pick.quality, fresh: pick.fresh,
              };
            } catch { /* the pointer outlived its file */ }
          }
          return {
            ...base,
            title: unitTitle(manifest),
            status: why === null ? FILM_STATUS[film.state] : "blocked",
            blocked: why !== null,
            ...(why === null ? {} : { blockedReason: why }),
            staleCount: film.state === "stale" ? 1 : 0,
            scenes: [],
            render,
            qaReport: null,
          };
        }

        // The scene list is derived from whatever production left on disk, not
        // read out of artifacts/episode.json. That file is authored empty and
        // nothing ever wrote scenes back into it, so requiring it meant a
        // finished episode displayed no scenes at all — the enrichment below
        // was correct, it simply had nothing to enrich.
        //
        // Materialising first gives the studio's own edits somewhere to land:
        // it saves a prompt by finding the scene by ID in that file, and an
        // empty file drops the write silently. It only ever fills a gap.
        try {
          // The engine's own file, derived as the episode is read: no one's work, whoever reads it (ADR-0090).
          const ledger = requestLedger(root);
          await withLedger(ledger, () => materializeSceneSpine(epPath));
          await ledger.settled(2_000);
        } catch { /* Advisory. A read-only library still displays correctly. */ }
        const rawScenes = await readSceneSpine(epPath);

        try {
          // ── Enrich each scene with narration, asset, captions, and transition data ──
          const canonicalNarration = await loadNarrationManifest(epPath);
          const narrationBySegment = new Map(
            canonicalNarration?.entries.map((entry) => [entry.segmentId, entry]) ?? [],
          );
          const scenes = await Promise.all(rawScenes.map(async (scene, i): Promise<EpisodeScene> => {
            const sid = scene.id || `s${i + 1}`;
            let narration: EpisodeScene["narration"];
            let asset: EpisodeScene["asset"];
            let captions: EpisodeScene["captions"];

            // Canonical manifest first; legacy sidecar remains read-only compatibility.
            const canonicalEntry = narrationBySegment.get(sid);
            if (canonicalEntry) {
              const wavPath = path.isAbsolute(canonicalEntry.wavPath)
                ? canonicalEntry.wavPath
                : path.join(epPath, canonicalEntry.wavPath);
              let wavStat: import("node:fs").Stats | null = null;
              try { wavStat = await fs.stat(wavPath); } catch {}
              narration = {
                segmentId: canonicalEntry.segmentId,
                file: path.basename(canonicalEntry.wavPath),
                url: urlFor(canonicalEntry.wavPath),
                durationSeconds: canonicalEntry.durationSeconds,
                pauseAfterMs: canonicalEntry.pauseAfterMs,
                acceptedAttemptId: canonicalEntry.acceptedAttemptId,
                source: "narration-manifest",
                status: wavStat ? "completed" : "missing",
                generatedAt: wavStat ? wavStat.mtime.toISOString() : null,
                size: wavStat ? wavStat.size : null,
              };
            } else {
              try {
                const narJsonPath = path.join(epPath, "artifacts", "narration", `${sid}.json`);
                const narRaw = await fs.readFile(narJsonPath, "utf-8");
                const narMeta = JSON.parse(narRaw);
                const wavPath = path.join(epPath, "artifacts", "narration", `${sid}.wav`);
                let wavStat: import("node:fs").Stats | null = null;
                try { wavStat = await fs.stat(wavPath); } catch {}
                narration = {
                  file: `${sid}.wav`,
                  url: urlFor(`artifacts/narration/${sid}.wav`),
                  durationSeconds: (narMeta.duration_sec as number) ?? scene.durationSeconds ?? 0,
                  voice: (narMeta.voice as string) || "default",
                  jobId: narMeta.job_id as string,
                  source: "legacy-sidecar",
                  deprecated: true,
                  status: wavStat ? "completed" : "missing",
                  generatedAt: wavStat ? wavStat.mtime.toISOString() : null,
                  size: wavStat ? wavStat.size : null,
                };
              } catch {
                narration = null;
              }
            }

            // Asset: check for image files in assets/images/ and video files in assets/tapes/
            try {
              const imageDirs = [
                path.join(epPath, "assets", "images"),
                path.join(epPath, "artifacts"), // backward compat
              ];
              const tapeDir = path.join(epPath, "assets", "tapes");
              const imageExts = ["jpg", "jpeg", "png", "webp"];
              const videoExts = ["mp4", "webm"];

              let foundAsset: EpisodeScene["asset"] = null;

              // Check video first (preferred for terminal demo scenes)
              for (const ext of videoExts) {
                const videoPath = path.join(tapeDir, `${sid}.${ext}`);
                try {
                  const stat = await fs.stat(videoPath);
                  foundAsset = {
                    file: `${sid}.${ext}`,
                    url: urlFor(`assets/tapes/${sid}.${ext}`),
                    size: stat.size,
                    generatedAt: stat.mtime.toISOString(),
                    kind: "video",
                  };
                  break;
                } catch {}
              }

              // Fall back to image
              if (!foundAsset) {
                for (const dir of imageDirs) {
                  for (const ext of imageExts) {
                    const imgPath = path.join(dir, `${sid}.${ext}`);
                    try {
                      const stat = await fs.stat(imgPath);
                      foundAsset = {
                        file: `${sid}.${ext}`,
                        url: urlFor(`${path.relative(epPath, path.dirname(imgPath))}/${sid}.${ext}`),
                        size: stat.size,
                        generatedAt: stat.mtime.toISOString(),
                        kind: "image",
                      };
                      break;
                    } catch {}
                  }
                  if (foundAsset) break;
                }
              }
              asset = foundAsset;
            } catch {
              asset = null;
            }

            // Captions: parse SRT for this scene's segments
            try {
              const srtPath = path.join(epPath, "artifacts", "captions.srt");
              const srtRaw = await fs.readFile(srtPath, "utf-8");
              const found = parseSrtForScene(
                srtRaw,
                (scene.startSeconds as number) || 0,
                (scene.durationSeconds as number) || 0,
              );
              captions = found.length > 0 ? { segments: found, count: found.length } : null;
            } catch {
              captions = null;
            }

            // Transition: from scene definition. Curated fields pass through untouched.
            return { ...scene, narration, asset, captions, transition: scene.transition ?? null };
          }));

          // ── Render deliverable ──
          //
          // `output/current.json` is the canonical pointer: the runtime's own
          // artifact discovery resolves `output.mp4`/`final-video.mp4` through
          // it (see studio/runtime/src/artifacts/discovery.ts). Episodes that
          // keep every release immutable in `output/<render-id>/…` therefore
          // have a finished film that this scan never saw — the studio showed
          // "no render" for a delivered episode. Honour the pointer first, and
          // fall back to the flat scan and the legacy `artifacts/final.mp4`.
          let render: EpisodeRender | null = null;
          try {
            const statRender = async (relative: string): Promise<{ p: string; url: string; mtime: number } | null> => {
              try {
                const p = path.join(epPath, relative);
                const stat = await fs.stat(p);
                if (!stat.isFile()) return null;
                return { p, url: urlFor(relative), mtime: stat.mtimeMs };
              } catch { return null; }
            };
            const candidates: Array<{ p: string; url: string; mtime: number }> = [];
            let pointerCandidate: { p: string; url: string; mtime: number } | null = null;
            try {
              const pointer = JSON.parse(
                await readHeldText("record", path.join(epPath, "output", "current.json")),
              ) as { path?: unknown };
              if (
                typeof pointer.path === "string" &&
                !path.isAbsolute(pointer.path) &&
                !pointer.path.includes("..")
              ) {
                pointerCandidate = await statRender(path.join("output", pointer.path));
              }
            } catch { /* no canonical pointer */ }
            try {
              const outDir = path.join(epPath, "output");
              for (const f of (await fs.readdir(outDir)).filter((f) => f.endsWith(".mp4"))) {
                const p = path.join(outDir, f);
                candidates.push({ p, url: urlFor(`output/${f}`), mtime: (await fs.stat(p)).mtimeMs });
              }
            } catch { /* no output dir */ }
            const legacyCandidate = await statRender(path.join("artifacts", "final.mp4"));
            if (legacyCandidate) candidates.push(legacyCandidate);
            const latest = pointerCandidate ?? candidates.sort((a, b) => b.mtime - a.mtime)[0];
            if (latest) {
              const stat = await fs.stat(latest.p);
              render = { url: latest.url, file: path.basename(latest.p), size: stat.size, generatedAt: stat.mtime.toISOString() };
            }
          } catch { /* discovery failed */ }

          // ── Animation beats fall back to the episode render as their asset ──
          // Rigged-vector episodes have one continuous animated clip rather than
          // per-scene images; each beat still previews the current render.
          if (render) {
            for (const scene of scenes) {
              if (!scene.asset && scene.kind === "animation") {
                scene.asset = { kind: "video", url: render.url, file: render.file, size: render.size, generatedAt: render.generatedAt };
              }
            }
          }

          // ── QA report (only if a real report file exists on disk) ──
          let qaReport: Record<string, unknown> | null = null;
          const reportPaths = [path.join(epPath, "artifacts", "qa-report.json")];
          if (render) {
            reportPaths.push(path.join(epPath, "output", `${path.basename(render.file, ".mp4")}.report.json`));
          }
          for (const rp of reportPaths) {
            try { qaReport = JSON.parse(await readHeldText("record", rp)) as Record<string, unknown>; break; } catch { /* try next */ }
          }

          return { ...base, scenes, render, qaReport, slug: episode, status, updatedAt: new Date().toISOString() };
        } catch {
          return base;
        }
      } catch { /* not found */ }
    }
    return null;
  }

  async missing(ref: { channel: string; series?: string; episode?: string }): Promise<NotInLibrary | null> {
    return missingIn(this.roots, ref);
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  /**
   * The pipeline an episode runs: the one the library declares for it, else
   * the default of what it is — one pipeline for an episode, one per level for
   * a film's units (ADR-0050). The same reading the CLI makes
   * (`pipelineOf`), so the studio and `vpr` cannot name two pipelines for one
   * unit. An answer must name one: where the declaration cannot be read it is
   * the default's name beside a unit that is `blocked` (`unreadPipeline`), and
   * nothing is judged or run by it.
   */
  private resolvePipeline(root: string, channel: string, series: string, episode: string): string {
    const ref = { channel, series, episode };
    try {
      return pipelineOf(root, ref);
    } catch {
      return defaultPipeline(root, ref);
    }
  }

  /** Why the pipeline a unit runs cannot be told, said in the log once; null when it can. */
  private unreadPipeline(root: string, ref: { channel: string; series: string; episode: string }): string | null {
    const unread = unreadDeclaration(root, ref);
    return unread && this.noted(unread.message);
  }

  private readonly said = new Set<string>();
  private noted(why: string): string {
    if (!this.said.has(why)) this.warn(why);
    this.said.add(why);
    return why;
  }

  /** An episode's status, and why it is blocked: a file it is judged by is there and cannot be read, which is never taken for none. */
  private async standingOf(root: string, ref: { channel: string; series: string; episode: string }, epPath: string): Promise<{ status: EpisodeStatus; why?: string }> {
    const unread = this.unreadPipeline(root, ref);
    if (unread !== null) return { status: "blocked", why: unread };
    try {
      return { status: await this.detectStatus(epPath) };
    } catch (error) {
      if (!(error instanceof NotJudged)) throw error;
      return { status: "blocked", why: this.noted(error.message) };
    }
  }

  private async countSeries(channelPath: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(path.join(channelPath, SERIES_CONTAINER), {
        withFileTypes: true,
      });
      return entries.filter(isContentDirectory).map((e) => e.name);
    } catch { return []; }
  }

  private async countEpisodes(seriesPath: string): Promise<number> {
    try {
      const entries = await fs.readdir(path.join(seriesPath, EPISODES_CONTAINER), {
        withFileTypes: true,
      });
      return entries.filter(isContentDirectory).length;
    } catch { return 0; }
  }

  /**
   * Derive an episode's status from what is on disk.
   *
   * Returns the canonical EpisodeStatus vocabulary. This previously returned
   * "in-progress" and "pending", neither of which is a member of that union,
   * so the gateway was emitting statuses the browser's own types said could
   * not occur. The mapping is: nothing started -> idle, work present but no
   * approved render -> running, approved QA or a finished mp4 -> completed.
   */
  private async detectStatus(epPath: string): Promise<EpisodeStatus> {
    try {
      const qa = JSON.parse(await judgedBy(epPath, "artifacts/qa-report.json")) as { approved?: unknown };
      if (qa.approved === true) return "completed";
    } catch (error) {
      if (error instanceof NotJudged) throw error;
      /* no approved QA report */
    }

    try {
      const pointer = JSON.parse(await judgedBy(epPath, "output/current.json")) as { path?: unknown };
      if (typeof pointer.path === "string" && !path.isAbsolute(pointer.path) && !pointer.path.includes("..")) {
        await fs.access(path.join(epPath, "output", pointer.path));
        return "running";
      }
    } catch (error) {
      if (error instanceof NotJudged) throw error;
      /* no canonical render */
    }

    try { await fs.access(path.join(epPath, "artifacts", "output.mp4")); return "completed"; } catch {}
    for (const marker of ["production-profile.json", "visual-beats.json", "script.md"]) {
      try { await fs.access(path.join(epPath, "artifacts", marker)); return "running"; } catch {}
    }
    return "idle";
  }

  /**
   * The episode's journal.
   *
   * This used to look in `reviews/` for loose `.json` files, at a hand-joined
   * pre-migration path, in the first root only — so it never opened
   * `journal/events.jsonl`, which is the file the schema describes, the route
   * advertises and the Pi tool asks for. Between that and the missing writer,
   * the journal was unreadable and unwritten at the same time, and each half
   * hid the other.
   */
  async findEvents(
    ref: { channel: string; series: string; episode: string },
    query: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> {
    // A caller may pass any string here; an unrecognised one is not a runtime
    // error — parseJournal simply matches nothing, same as before this typed
    // the parameter.
    const type = (typeof query.type === "string" ? query.type : undefined) as JournalEventType | undefined;
    const rawLimit = Number(query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? rawLimit : 50;

    for (const root of this.roots) {
      const journal = path.join(
        episodePath(root, ref.channel, ref.series, ref.episode),
        JOURNAL_RELATIVE_PATH,
      );
      try {
        const events = parseJournal(await fs.readFile(journal, "utf-8"), { type, limit });
        return events as unknown as Array<Record<string, unknown>>;
      } catch { /* not in this root */ }
    }
    return [];
  }
}

// ── SRT Parser ────────────────────────────────────────────────────────────

interface SrtSegment {
  index: number;
  start: string;
  end: string;
  text: string;
}

/** Parse an SRT file and filter segments for a specific scene prefix. */
function parseSrtForScene(
  srt: string,
  /** Where the scene begins on the episode timeline, in seconds. */
  sceneStart: number,
  /** How long it runs. Zero means the episode has no timing to match against. */
  sceneDuration: number,
): Array<{ time: string; text: string }> {
  const segments: SrtSegment[] = [];
  const blocks = srt.trim().split(/\n\n+/);

  for (const block of blocks) {
    const lines = block.trim().split("\n");
    if (lines.length < 3) continue;
    const index = parseInt(lines[0]!, 10);
    if (isNaN(index)) continue;
    const timeMatch = lines[1]?.match(/(\d{2}:\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[.,]\d{3})/);
    if (!timeMatch) continue;
    const text = lines.slice(2).join(" ").trim();
    segments.push({ index, start: timeMatch[1]!, end: timeMatch[2]!, text });
  }

  if (segments.length === 0) return [];

  // Cues are assigned to the scene whose window contains them. This used to
  // divide them by index across a hardcoded eight scenes —
  // `Math.ceil(segments.length / 8) // assume 8 scenes` — so an eleven-scene
  // episode gave its first eight scenes five cues each and scenes nine, ten and
  // eleven none at all, indexing past the end of the list. The cues carry real
  // timestamps and the scene carries a real window, so neither has to be
  // guessed at.
  const start = sceneStart;
  const end = sceneDuration > 0 ? sceneStart + sceneDuration : Infinity;
  const within = segments.filter((segment) => {
    const at = srtSecondsOf(segment.start);
    return at !== null && at >= start - CAPTION_EDGE_TOLERANCE_SECONDS && at < end;
  });

  // A scene with no window to match against — no timing anywhere in the
  // episode — still shows the whole transcript rather than nothing.
  const chosen = sceneDuration > 0 ? within : segments;
  return chosen.map((segment) => ({ time: segment.start, text: segment.text }));
}

/** A cue that begins a hair before its scene still belongs to it. */
const CAPTION_EDGE_TOLERANCE_SECONDS = 0.001;

/** `00:01:29,833` — SRT allows either a comma or a dot before the milliseconds. */
export function srtSecondsOf(stamp: string): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})[.,](\d{3})$/.exec(stamp.trim());
  if (!match) return null;
  return (
    Number(match[1]) * 3600
    + Number(match[2]) * 60
    + Number(match[3])
    + Number(match[4]) / 1000
  );
}

/**
 * The first level of a unit that is not in the library, as a refusal; null
 * when every level named is there. A channel is looked for in every root; a
 * shot named without its scene is the layout's refusal (UnitNameError, 400).
 */
export async function missingIn(
  roots: readonly string[],
  ref: { channel: string; series?: string; episode?: string },
): Promise<NotInLibrary | null> {
  const isFolder = (dir: string) => fs.stat(dir).then((stat) => stat.isDirectory(), () => false);
  const { channel, series, episode } = ref;
  // The roots in which the channel is, as a content folder: none, and it is not there.
  const found: string[] = [];
  if (!channel.startsWith(".") && !channel.startsWith("_")) {
    for (const root of roots) if (await isFolder(path.join(root, channel))) found.push(root);
  }
  if (found.length === 0) return notInLibrary("channel", "channel", ref);
  const kind = projectKind(found[0]!, channel);
  if (series === undefined) return null;
  const placed = async (place: (root: string) => string) => {
    for (const root of found) if (await isFolder(place(root))) return true;
    return false;
  };
  // A film's `_` is the film itself.
  if (!(await placed((root) => seriesPath(root, channel, series)))) return notInLibrary(kind, "series", ref);
  if (episode === undefined) return null;
  if (!(await placed((root) => episodePath(root, channel, series, episode)))) return notInLibrary(kind, "episode", ref);
  return null;
}
