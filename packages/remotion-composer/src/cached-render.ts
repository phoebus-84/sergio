import {execFile} from 'node:child_process';
import {copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {availableParallelism} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {engineBrowser, openBrowser, renderMedia} from './browser.js';
import {timed} from './timings.js';
import type {VideoConfig} from 'remotion';
import {shapesSegments} from './identity.js';
import {cachedVideo, cacheKey, planAudio, planVideo, segmentLength, sha256Cached, VideoCache, type CacheReport} from './render-cache.js';
import type {TimelineProps} from './Timeline.js';
import type {KitVersion} from './kits/types.js';
import type {VisualItem} from './schema.js';
import {mixSounds, type PlacedSound} from './sound-mix.js';
import {normalizeLoudness, type LoudnessResult, type LoudnessTarget} from './loudness.js';

const exec = promisify(execFile);
const ffmpeg = () => process.env.FFMPEG_PATH || 'ffmpeg';
// The OpenGL backend Chrome draws with (Remotion's `gl`). Unset keeps Chrome's
// own choice; a machine whose default is software can pick its GPU path.
const glBackends = ['swangle', 'angle', 'egl', 'swiftshader', 'vulkan', 'angle-egl'] as const;
const chromiumGl = (): (typeof glBackends)[number] | null => {
  const gl = process.env.AVG_CHROMIUM_GL?.trim();
  return (glBackends as readonly string[]).includes(gl ?? '') ? gl as (typeof glBackends)[number] : null;
};
// Which Chrome draws: the headless shell by default; on Linux only the full
// Chrome for Testing reaches a GPU (e.g. WSL's D3D12 through Mesa).
const chromeMode = () => process.env.AVG_CHROME_MODE?.trim() === 'chrome-for-testing' ? 'chrome-for-testing' as const : 'headless-shell' as const;
const ffprobe = () => process.env.FFPROBE_PATH || 'ffprobe';

/**
 * FFmpeg that could not start (Windows 0xC0000142, or no memory or process for
 * it) is retried: the split, the joins and the final mux of a render that took
 * an hour would otherwise lose it at its last step (2026-10-20).
 */
export const startFailed = (error: unknown): boolean => {
  const code = (error as {code?: unknown}).code;
  return code === 3221225794 || code === -1073741502 || (typeof code === 'string' && /^(EAGAIN|ENOMEM|EMFILE|ENFILE)$/.test(code));
};
/** Up to `tries` starts, waiting 2 s, then 4 s, … between them; any other failure is final. */
export async function retryStart<T>(start: () => Promise<T>, tries = 3,
  pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start();
    } catch (error) {
      if (attempt >= tries || !startFailed(error)) throw error;
      await pause(2000 * attempt);
    }
  }
}
const run = (args: string[], tries = 3): Promise<{stdout: string; stderr: string}> =>
  retryStart(() => exec(ffmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], {maxBuffer: 8 * 1024 * 1024}), tries);

type Closable = {close: (options: {silent: boolean}) => Promise<void>};
/**
 * One browser per lane, opened on first use and reused across its runs. A lane
 * whose browser could not open, or whose run failed, drops it: the run drawn
 * again opens a new one instead of awaiting the same rejected launch, or a
 * browser that crashed (2026-10-26). While the pictures draw, a lane's browser
 * serves that lane alone; the browser sound pass runs after them.
 */
export function browserLanes<B extends Closable>(open: () => Promise<B>, pool?: Promise<B>[]) {
  // A pool (a segment drawer's) outlives this render: its browsers are opened
  // into it and dropped from it, but closed only by its owner.
  const opened: Promise<B>[] = pool ?? [];
  const close = async (browser?: Promise<B>) => { await (await browser?.catch(() => null))?.close({silent: true}).catch(() => {}); };
  return {
    get: (lane = 0) => opened[lane] ??= open(),
    drop: async (lane: number) => {
      const browser = opened[lane];
      delete opened[lane];
      await close(browser);
    },
    closeAll: async () => { if (!pool) await Promise.all(opened.map(close)); },
  };
}

// Explicit settings shared by every independently decodable, silent H.264 segment.
const encoding = {
  codec: 'h264', crf: 18, x264Preset: 'medium', imageFormat: 'jpeg', jpegQuality: 92,
  pixelFormat: 'yuv420p', colorSpace: 'bt709', muted: true,
} as const;

/** The render cache's hash of the Node-side code: every module that draws, encodes or cuts a segment. */
export const runtimeCodeHashes = (dir: string) => codeHashes(dir, shapesSegments);

async function codeHashes(dir: string, keep: (file: string) => boolean = () => true, base = dir): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
    // Never hash staged media as renderer code: it belongs in per-segment keys.
    if (entry.isDirectory() && entry.name !== 'public') rows.push([entry.name, await codeHashes(path.join(dir, entry.name), keep, base)]);
    else if (entry.isFile() && /\.(js|tsx?|json)$/.test(entry.name) && !entry.name.endsWith('.d.ts') && keep(path.relative(base, path.join(dir, entry.name)))) {
      rows.push([entry.name, await sha256Cached(path.join(dir, entry.name))]);
    }
  }
  return rows;
}

/** What draws a frame besides the timeline: the bundle, the Node code, the browser, FFmpeg. */
export async function rendererKey(serveUrl: string): Promise<string> {
  // Every part is read side by side; the files are hashed once per process
  // while they stay as they are (sha256Cached): the browser alone is 200 MB.
  const [browser, dependencies, bundle, runtime, ffmpegVersion] = await Promise.all([
    timed('renderer key: browser', async () => sha256Cached(await engineBrowser(chromeMode()))),
    dependencyVersions(),
    // The bundle includes the actual kit/React/Remotion code, hashed whole (a
    // volume change, which it holds, still misses). Node-side code is also
    // hashed, so a renderer fix invalidates entries without a version bump —
    // but not the modules that never draw (a loudness or audit fix keeps them).
    codeHashes(serveUrl),
    runtimeCodeHashes(path.dirname(fileURLToPath(import.meta.url))),
    ffmpegVersionOf(ffmpeg()),
  ]);
  return cacheKey({
    cacheVersion: 1, encoding, platform: process.platform, arch: process.arch,
    node: process.version, browser, dependencies, bundle, runtime, ffmpeg: ffmpegVersion,
  });
}

// What a process cannot change under itself: the installed packages' versions.
let dependenciesRead: Promise<unknown[]> | undefined;
function dependencyVersions(): Promise<unknown[]> {
  const require = createRequire(import.meta.url);
  dependenciesRead ??= Promise.all(['@remotion/renderer', '@remotion/bundler', 'remotion', 'react', 'react-dom'].map(async (name) =>
    [name, JSON.parse(await readFile(require.resolve(`${name}/package.json`), 'utf8')).version]));
  dependenciesRead.catch(() => (dependenciesRead = undefined));
  return dependenciesRead;
}

// FFmpeg's -version, by program and the program file's identity: replaced, it is asked again.
const ffmpegVersions = new Map<string, Promise<string>>();
async function ffmpegVersionOf(program: string): Promise<string> {
  let file = '';
  try {
    const s = await stat(program);
    file = `${s.size}:${s.mtimeMs}`;
  } catch { /* on the PATH: asked once per process */ }
  const key = `${program}|${file}`;
  let pending = ffmpegVersions.get(key);
  if (!pending) {
    pending = exec(program, ['-version']).then((r) => r.stdout);
    pending.catch(() => ffmpegVersions.delete(key));
    ffmpegVersions.set(key, pending);
  }
  return pending;
}

/** The Node code a soundtrack mixed without a browser depends on: where each sound goes, and how loud. */
async function mixerKey(): Promise<unknown[]> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const files = (await readdir(dir)).filter((f) => /^(sound-mix|volume)\.(js|ts)$/.test(f)).sort();
  return Promise.all(files.map(async (f) => [f, await sha256Cached(path.join(dir, f))]));
}

/** The Node code a normalised soundtrack depends on, besides the mix and FFmpeg (in the renderer key). */
async function loudnessKey(): Promise<string> {
  const self = fileURLToPath(import.meta.url);
  return sha256Cached(path.join(path.dirname(self), path.basename(self).replace(/^cached-render/, 'loudness')));
}

/** The tabs of a browser sound pass: it draws nothing, so a few do (half the render's, at most 4). */
export const soundTabs = (concurrency: number | undefined) => Math.max(1, Math.min(4, Math.floor((concurrency ?? 2) / 2)));

/** Keyframes only where gopSize puts them: the encoding step gets -sc_threshold 0 after its -g. */
function keyframesEverySegment({args}: {args: string[]}): string[] {
  const at = args.indexOf('-g');
  return at < 0 ? args : [...args.slice(0, at + 2), '-sc_threshold', '0', ...args.slice(at + 2)];
}

// What must be the same in two segments for the concat demuxer to join them
// with -c copy: the stream's parameters and its SPS/PPS (extradata). Not the
// time base: joinSegments gives its pieces one (checkJoinable says which it can).
const joinFields = ['codec_name', 'profile', 'level', 'width', 'height', 'pix_fmt', 'r_frame_rate',
  'color_space', 'color_transfer', 'color_primaries', 'color_range', 'has_b_frames', 'refs', 'extradata_hash'] as const;

async function describeSegment(file: string): Promise<Record<string, unknown>> {
  const {stdout} = await exec(ffprobe(), ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_data_hash', 'sha256',
    '-show_entries', `stream=${[...joinFields, 'nb_read_packets'].join(',')}`, '-of', 'json', file], {maxBuffer: 8 * 1024 * 1024});
  const stream = (JSON.parse(stdout) as {streams?: Record<string, unknown>[]}).streams?.[0];
  if (!stream) throw new Error(`${path.basename(file)} has no video stream`);
  return stream;
}

/**
 * Segments another machine drew join this machine's only when their streams
 * agree: the same parameters and SPS/PPS, and each segment its own frames.
 * Windows and Linux agree (same x264 settings, identical SPS/PPS), so their
 * segments join; the check catches an engine whose encoder drifted. A time
 * base may differ, for the join evens it out, when it holds the video's
 * frames: a whole number of parts each, and no coarser than 1/1000, below
 * which FFmpeg 6 copies a piece's last frame too short.
 */
export async function checkJoinable(files: string[], provided: number[], frames: (index: number) => number): Promise<void> {
  const others = new Set(provided);
  const reference = files.findIndex((_, i) => !others.has(i));
  const base = await describeSegment(files[reference < 0 ? provided[0]! : reference]!);
  const timescales = await timescalesOf(files);
  const mixed = new Set(timescales).size > 1;
  for (let at = 0; at < provided.length; at += 8) {
    await Promise.all(provided.slice(at, at + 8).map(async (index) => {
      const stream = await describeSegment(files[index]!);
      const differ = joinFields.filter((field) => String(stream[field]) !== String(base[field]));
      if (differ.length > 0) {
        throw new Error(`segment ${index}, drawn on another machine, is not encoded like this machine's (${differ.map((f) => `${f} ${String(stream[f])} ≠ ${String(base[f])}`).join(', ')}): its encoder's settings differ from this machine's`);
      }
      if (Number(stream.nb_read_packets) !== frames(index)) {
        throw new Error(`segment ${index}, drawn on another machine, has ${String(stream.nb_read_packets)} frames, not ${frames(index)}`);
      }
      const [rate, per] = String(stream.r_frame_rate).split('/').map(Number) as [number, number];
      const timescale = timescales[index]!;
      if (mixed && (timescale < 1000 || (timescale * per) % rate !== 0)) {
        throw new Error(`segment ${index}, drawn on another machine, cannot be joined with the others: its time base, 1/${timescale}, ${timescale < 1000 ? 'is coarser than 1/1000' : `holds no whole number of parts for each of ${rate / per} frames a second`}`);
      }
    }));
  }
}

async function planOf(options: {inputProps: TimelineProps; serveUrl: string; kits?: readonly KitVersion[]; segmentFrames?: number}) {
  const {inputProps} = options;
  // Keys use asset ids, not staging filenames (which change when audio is added).
  const assetFrames = Object.fromEntries(Object.entries(inputProps.files)
    .filter(([, file]) => inputProps.assetFrames[file] !== undefined)
    .map(([id, file]) => [id, inputProps.assetFrames[file]!]));
  const renderer = await timed('renderer key', () => rendererKey(options.serveUrl));
  return {renderer, assetFrames, plan: planVideo(inputProps.timeline, renderer, assetFrames, options.kits, options.segmentFrames)};
}

/**
 * The segments `cacheDir` already holds, by index: a render takes them from
 * there and draws none of them. A shared render leaves them out of its queue.
 */
export async function cachedSegments(options: {inputProps: TimelineProps; serveUrl: string; cacheDir: string; kits?: readonly KitVersion[]; segmentFrames?: number}): Promise<number[]> {
  const {plan} = await planOf(options);
  const cache = new VideoCache(path.join(options.cacheDir, 'segments'), []);
  const held = await Promise.all(plan.segments.map((s) => cache.has(s.key)));
  return held.flatMap((h, index) => (h ? [index] : []));
}

/**
 * Whether `cacheDir` holds any segment at all, of any video: a cheap look
 * before cachedSegments, which needs the composition prepared.
 */
export async function holdsSegments(cacheDir: string): Promise<boolean> {
  try {
    return (await readdir(path.join(cacheDir, 'segments'))).some((f) => f.endsWith('.json'));
  } catch {
    return false;
  }
}

export async function renderWithCache(options: {
  inputProps: TimelineProps;
  composition: VideoConfig;
  serveUrl: string;
  cacheDir: string;
  work: string;
  output: string;
  hasAudio: boolean;
  /** Visual items of kits that play sound: mounted in the sound pass, beside the audio tracks. */
  soundItems?: readonly VisualItem[];
  /**
   * Everything the sound pass would mount, when every kit that plays sound
   * lists it: the soundtrack is then mixed by FFmpeg, without a browser.
   */
  sounds?: readonly PlacedSound[] | null;
  /** The library kits drawn, for the segment keys of those that say what a segment reads. */
  kits?: readonly KitVersion[];
  /** Frames in a segment (default fps: one second); see planVideo. */
  segmentFrames?: number;
  concurrency?: number;
  /**
   * Browsers that draw the pictures at once (default 1), with the tabs shared
   * among them. Chrome rasterizes all of a browser's tabs in its one GPU
   * process: past a few tabs that process is the limit, and another browser
   * brings its own (a long, 2026-10-16: 4.0 frames a second with one browser
   * of 6–10 tabs, 5.3 with two of four).
   */
  browsers?: number;
  onProgress?: (progress: number) => void;
  /**
   * Normalise the soundtrack alone to this loudness, cached on the mix's key,
   * and mux it as the output's audio: the video stream is never read again.
   * A correction that leaves the sound alone takes it whole from the cache.
   */
  loudness?: LoudnessTarget;
  /**
   * A shared render's share: draw (or take from the cache) only these
   * segments and copy them to `dir` as segment-<index>.mp4; nothing is
   * muxed and `output` is not written. `audio` also readies the cached
   * soundtrack, for the machine that will assemble the video.
   */
  segments?: {indices: readonly number[]; dir: string; audio?: boolean};
  /** Segments other machines drew, by index (see cachedVideo). */
  provided?: ReadonlyMap<number, string>;
  /**
   * Browsers kept open across calls, by lane (a segment drawer's): they are
   * opened into it when missing and left open; the caller closes them.
   */
  browserPool?: Promise<Browser>[];
}): Promise<CacheReport & {loudness?: LoudnessResult}> {
  const {inputProps, composition, serveUrl, work, hasAudio} = options;
  const {timeline} = inputProps;
  const {renderer, assetFrames, plan} = await planOf(options);
  const common = {composition, serveUrl, concurrency: options.concurrency ?? null};
  const silentProps = {...inputProps, pass: 'picture' as const, timeline: {...timeline, tracks: timeline.tracks.filter((t) => t.type === 'visual')}};
  // The component is handed the props of the composition (inputProps only reach getInputProps()): each pass
  // carries its own, or the picture pass would mount every sound and the sound pass draw every picture.
  const withProps = (props: TimelineProps & {pass: 'picture' | 'sound'}) => ({composition: {...composition, props}, inputProps: props});
  const sounding = new Set(options.soundItems ?? []);
  // Reuse each browser across misses, rather than launching Chrome each second.
  // A whole-video hit with no audio never opens one.
  const browsers = Math.max(1, Math.floor(options.browsers ?? 1));
  const lanes = browserLanes(() => timed('open browser', () => openBrowser('chrome', {chromeMode: chromeMode(), chromiumOptions: {gl: chromiumGl()}})), options.browserPool);
  const tabsEach = options.concurrency ? Math.max(1, Math.floor(options.concurrency / browsers)) : null;
  // Each half is reported by how far it is. A soundtrack FFmpeg mixes goes
  // beside the pictures; a browser sound pass waits for them (see below).
  // A share that leaves the soundtrack to another machine has only pictures to report.
  let videoDone = 0, audioDone = hasAudio && (!options.segments || options.segments.audio) ? 0 : 1;
  const report = () => options.onProgress?.(videoDone * 0.8 + audioDone * 0.2);
  const audio = path.join(work, 'audio.wav');
  const levelled = path.join(work, 'audio.m4a');
  const sampleRate = 48000;
  const audioWarnings: string[] = [];
  let loudness: LoudnessResult | undefined;
  let loudnessReused = false;
  const soundtrack = async (): Promise<boolean> => {
    if (!hasAudio) return false;
    // The mix is cached on its own key: a change to the pictures alone, or a
    // render of the same audio again, skips the pass.
    const cache = new VideoCache(path.join(options.cacheDir, 'audio'), audioWarnings, '.wav');
    // Mixed without a browser, the soundtrack also depends on the Node code that places the sounds.
    const mixer = options.sounds ? await mixerKey() : null;
    const key = planAudio(timeline, mixer ? cacheKey({renderer, mixer}) : renderer, sampleRate, sounding, assetFrames);
    // The normalised soundtrack is cached on the mix's key: a hit needs
    // neither the mix nor a loudness pass.
    const target = options.loudness;
    const levels = new VideoCache(path.join(options.cacheDir, 'loudness'), audioWarnings, '.m4a');
    const levelKey = target ? cacheKey({version: 1, audio: key, target, code: await loudnessKey()}) : '';
    if (target) {
      const hit = await levels.read(levelKey, levelled);
      if (hit?.meta) {
        loudness = hit.meta as LoudnessResult;
        loudnessReused = true;
        audioDone = 1;
        report();
        return true;
      }
    }
    const level = async () => {
      if (!target) return;
      loudness = await timed('loudness', () => normalizeLoudness(audio, levelled, target));
      await levels.put(levelKey, levelled, loudness);
    };
    if (await cache.get(key, audio)) {
      await level();
      audioDone = 1;
      report();
      return true;
    }
    if (options.sounds) {
      await mixSounds({sounds: options.sounds, timeline, output: audio, sampleRate, onProgress: (p) => { audioDone = p; report(); }});
      await cache.put(key, audio);
      await level();
      return false;
    }
    // Keep ALL audio tracks: ducking looks up other tracks in the timeline.
    // Only kits that play sound are mounted (told it is the sound pass), and
    // no video frames are encoded.
    const tracks = timeline.tracks
      .map((t) => (t.type === 'audio' ? t : {...t, items: t.items.filter((i) => sounding.has(i as VisualItem))}))
      .filter((t) => t.type === 'audio' || t.items.length > 0);
    const audioProps = {...inputProps, pass: 'sound' as const, timeline: {...timeline, tracks}};
    await renderMedia({
      ...common, concurrency: soundTabs(options.concurrency), puppeteerInstance: await lanes.get(), ...withProps(audioProps), codec: 'wav', enforceAudioTrack: true,
      outputLocation: audio, sampleRate,
      onProgress: ({progress}) => { audioDone = progress; report(); },
    });
    await cache.put(key, audio);
    await level();
    return false;
  };
  try {
    const share = options.segments;
    // Frames in a segment, as planVideo cut them: every segment starts on a multiple of it.
    const step = segmentLength(timeline.fps, options.segmentFrames);
    const pictures = () => cachedVideo({
      plan, cacheDir: options.cacheDir, work, lanes: browsers, deferStore: true,
      // A run stays about half a minute of video, whatever the segments' length.
      maxRunSegments: Math.max(1, Math.ceil((30 * timeline.fps) / step)),
      ...(share ? {only: share.indices} : {}),
      ...(options.provided ? {provided: options.provided} : {}),
      checkProvided: (files, provided) => timed('check provided segments', () =>
        checkJoinable(files, provided, (index) => plan.segments[index]!.to - plan.segments[index]!.from + 1)),
      onProgress: (p) => { videoDone = p; report(); },
      renderRun: async (segments, outputs, onRunProgress, lane) => {
        // One renderer call for the whole run, every tab busy across it. A
        // keyframe every segment (gopSize) puts one at each segment's first
        // frame: segments start on multiples of the segment's length and so
        // does the run, so ffmpeg cuts it into the cached segments without
        // re-encoding. x264 would also start a GOP at each scene cut, which
        // resets the count and moves every later keyframe off the segment's
        // start: scene-cut detection off.
        const first = segments[0]!, last = segments.at(-1)!;
        const whole = segments.length === 1 ? outputs[0]! : path.join(work, `run-${first.from}.mp4`);
        try {
          await timed(`frames ${first.from}-${last.to} (lane ${lane})`, async () => renderMedia({
            ...common, concurrency: browsers > 1 ? tabsEach : common.concurrency, ...encoding, puppeteerInstance: await lanes.get(lane),
            ...withProps(silentProps), outputLocation: whole,
            frameRange: [first.from, last.to], gopSize: step, ffmpegOverride: keyframesEverySegment,
            onProgress: ({progress}) => onRunProgress(progress),
          }));
        } catch (error) {
          await lanes.drop(lane);
          throw error;
        }
        if (segments.length === 1) return;
        const cuts = segments.slice(1).map((segment) => segment.from - first.from);
        const pattern = path.join(work, `run-${first.from}-%05d.mp4`);
        await run(['-i', whole, '-map', '0:v:0', '-an', '-c:v', 'copy', '-f', 'segment',
          '-segment_frames', cuts.join(','), '-reset_timestamps', '1', pattern]);
        for (const [i, output] of outputs.entries()) {
          const piece = pattern.replace('%05d', String(i).padStart(5, '0'));
          try {
            await rename(piece, output);
          } catch {
            throw new Error(`splitting frames ${first.from}-${last.to} gave fewer than ${segments.length} segments`);
          }
        }
        await rm(whole, {force: true});
      },
      concatenate: (files, output) => timed('concat', () => joinSegments(files, output, work)),
    });
    if (share) {
      const drawn = async () => {
        const result = await pictures();
        await mkdir(share.dir, {recursive: true});
        await Promise.all([...new Set(share.indices)].map((index) => copyFile(result.files[index]!, path.join(share.dir, `segment-${index}.mp4`))));
        return result.report;
      };
      if (!share.audio || !hasAudio) {
        const drawnReport = await drawn();
        options.onProgress?.(1);
        return drawnReport;
      }
      const [drawnReport, audioReused] = options.sounds ? await Promise.all([drawn(), soundtrack()]) : [await drawn(), await soundtrack()];
      drawnReport.warnings.push(...audioWarnings);
      drawnReport.audioReused = audioReused;
      if (options.loudness) drawnReport.loudnessReused = loudnessReused;
      options.onProgress?.(1);
      return drawnReport;
    }
    // The browser's sound pass mounts every sounding kit on every frame: beside
    // the pictures, on the same browser, it slowed them about 4× (a long,
    // 2026-10-16). It runs after them, with few tabs; FFmpeg's mix runs beside.
    const [{video, report: cacheReport, stored}, audioReused] = options.sounds || !hasAudio
      ? await Promise.all([pictures(), soundtrack()])
      : [await pictures(), await soundtrack()];
    // The joined video is cached whole while it is muxed: both only read it.
    const mux = async () => {
      if (hasAudio) {
        if (loudness) {
          // The soundtrack is already normalised and encoded: both streams are copied.
          await timed('mux', () => run(['-i', video, '-i', levelled, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', options.output]));
          return;
        }
        // Lossless audio intermediate: loudnorm does the sole final AAC encode.
        await run(['-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', options.output]);
        return;
      }
      // Preserve the public API's silent audio track for timelines without audio.
      await run([
        '-i', video, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac',
        '-t', String(timeline.durationInFrames / timeline.fps), options.output,
      ]);
    };
    const [muxed] = await Promise.allSettled([mux(), stored]);
    if (muxed.status === 'rejected') throw muxed.reason;
    cacheReport.warnings.push(...audioWarnings);
    if (hasAudio) cacheReport.audioReused = audioReused;
    if (hasAudio && loudness) cacheReport.loudnessReused = loudnessReused;
    options.onProgress?.(1);
    return hasAudio && loudness ? {...cacheReport, loudness} : cacheReport;
  } finally {
    await lanes.closeAll();
  }
}

/** Boxes looked at to find a piece's time base: the engine's own pieces have about twenty. */
const MOST_BOXES = 1000;

/**
 * How many parts of a second the picture of an MP4 counts in (its time base
 * is 1/<timescale>), read from the file's index. Not asked of FFprobe: a join
 * reads every segment of the video, and a process each took twice as long as
 * the join itself (180 segments: 2.7 s beside 1.2 s). The boxes are walked by
 * their offsets and only their heads are read, whatever they hold. A file it
 * cannot be read from is refused by name; what is not a file is not opened.
 */
async function timescaleOf(file: string): Promise<number> {
  const name = path.basename(file);
  const found = await stat(file).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT' ? new Error(`${name} is not there to join`, {cause: error}) : error;
  });
  if (!found.isFile()) throw new Error(`${name} is not a file to join`);
  const handle = await open(file);
  try {
    type Box = {type: string; from: number; to: number};
    const bytesAt = async (from: number, to: number) => {
      const bytes = Buffer.alloc(Math.max(0, to - from));
      return bytes.subarray(0, (await handle.read(bytes, 0, bytes.length, from)).bytesRead);
    };
    let looked = 0;
    async function* boxes({from, to}: {from: number; to: number}): AsyncGenerator<Box> {
      for (let at = from; at + 8 <= to;) {
        if (++looked > MOST_BOXES) throw new Error(`${name} cannot be joined: its time base is not within its first ${MOST_BOXES} boxes`);
        const head = await bytesAt(at, Math.min(at + 16, to));
        if (head.length < 8) return;
        // A size of 1 says the real one follows in 64 bits, 0 that the box is the last.
        const short = head.readUInt32BE(0);
        const wide = short === 1 && head.length === 16;
        const size = wide ? Number(head.readBigUInt64BE(8)) : short === 0 ? to - at : short;
        const content = wide ? 16 : 8;
        if (size < content || at + size > to) return;
        yield {type: head.toString('latin1', 4, 8), from: at + content, to: at + size};
        at += size;
      }
    }
    const inside = async (box: Box | undefined, type: string): Promise<Box | undefined> => {
      if (box) for await (const found of boxes(box)) if (found.type === type) return found;
      return undefined;
    };
    const index = await inside({type: 'file', from: 0, to: (await handle.stat()).size}, 'moov');
    if (index) for await (const track of boxes(index)) {
      const media = track.type === 'trak' ? await inside(track, 'mdia') : undefined;
      const kind = await inside(media, 'hdlr');
      if (!kind || (await bytesAt(kind.from, Math.min(kind.from + 12, kind.to))).toString('latin1', 8) !== 'vide') continue;
      const times = await inside(media, 'mdhd');
      if (!times) throw new Error(`${name} cannot be joined: it says no time base`);
      const said = await bytesAt(times.from, Math.min(times.from + 24, times.to));
      // Version 1 writes its two dates in 64 bits before the timescale, version 0 in 32.
      const at = said[0] === 1 ? 20 : 12;
      if (said.length < at + 4) throw new Error(`${name} cannot be joined: its time base is cut short`);
      const timescale = said.readUInt32BE(at);
      if (timescale === 0) throw new Error(`${name} cannot be joined: it says no time base`);
      return timescale;
    }
  } finally {
    await handle.close();
  }
  throw new Error(`${name} has no video to join`);
}

/** Pieces read or rewritten at once before a join. */
const JOIN_READERS = 8;

/** `act` on each item, a few at once. When one fails, those under way end first: nothing still writes when the caller cleans up. */
async function eachOf<T>(items: readonly T[], act: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const reader = async () => { for (let i = next++; i < items.length; i = next++) await act(items[i]!, i); };
  const ended = await Promise.allSettled(Array.from({length: Math.min(JOIN_READERS, items.length)}, reader));
  const failure = ended.find((e): e is PromiseRejectedResult => e.status === 'rejected');
  if (failure) throw failure.reason;
}

async function timescalesOf(files: readonly string[]): Promise<number[]> {
  const timescales = new Array<number>(files.length);
  await eachOf(files, async (file, index) => { timescales[index] = await timescaleOf(file); });
  return timescales;
}

/**
 * The pieces, all in one time base: concat reads every file's timestamps in
 * the first one's, so a mix plays some pieces too slow and jumps back after
 * them (#416). Remotion writes a segment drawn alone at 1/90000, FFmpeg's
 * split those of a run at 1/15360. The pieces outside the commonest time base
 * (the finest of those as common) are rewritten in it beside the others
 * (`rewritten`), their packets copied; the pieces themselves are left as they are.
 */
async function inOneTimeBase(files: readonly string[], work: string): Promise<{files: string[]; rewritten: string[]}> {
  const timescales = await timescalesOf(files);
  const counts = new Map<number, number>();
  for (const timescale of timescales) counts.set(timescale, (counts.get(timescale) ?? 0) + 1);
  if (counts.size <= 1) return {files: [...files], rewritten: []};
  const [common] = [...counts].reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] > a[0]) ? b : a));
  const others = timescales.flatMap((timescale, index) => (timescale === common ? [] : [index]));
  const even = files.map((file, index) => (timescales[index] === common ? file : path.join(work, `rebased-${index}.mp4`)));
  const rewritten = others.map((index) => even[index]!);
  try {
    await eachOf(others, async (index) => {
      await run(['-i', files[index]!, '-map', '0:v:0', '-c:v', 'copy', '-an', '-video_track_timescale', String(common), even[index]!]);
    });
  } catch (error) {
    await Promise.all(rewritten.map((file) => rm(file, {force: true})));
    throw error;
  }
  return {files: even, rewritten};
}

/** Segments one FFmpeg joins, at least, before its part is joined with the others'. */
export const JOIN_GROUP = 12;

/**
 * The segments, joined in order by stream copy. FFmpeg's concat opens each
 * file and decodes its first frame, one after another, on one core: 90
 * one-second files took 7 s, an hour's 3600 would take minutes. Many are
 * joined in groups side by side, then the groups' files are joined: the
 * same packets, the same timestamps. Pieces of several time bases are first
 * put in one (inOneTimeBase). Segments are picture only (rendered muted, cut
 * with -an): the soundtrack is muxed after, and nothing here touches it.
 */
export async function joinSegments(
  files: readonly string[], output: string, work: string,
  groups = Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2)), Math.floor(files.length / JOIN_GROUP)),
): Promise<void> {
  const join = async (names: readonly string[], list: string, target: string) => {
    // Only generated basenames go in the concat script; no caller-controlled
    // paths or quoting, and no shell execution.
    await writeFile(path.join(work, list), names.map((file) => `file '${path.basename(file)}'`).join('\n'));
    await run(['-f', 'concat', '-safe', '1', '-i', path.join(work, list), '-map', '0:v:0', '-c:v', 'copy', '-an', target]);
  };
  const even = await timed('concat: time bases', () => inOneTimeBase(files, work));
  const size = Math.ceil(files.length / Math.max(1, groups));
  const parts = Array.from({length: Math.ceil(files.length / size)}, (_, g) => even.files.slice(g * size, (g + 1) * size));
  const pieces = parts.map((_, g) => path.join(work, `joined-${g}.mp4`));
  try {
    if (groups <= 1) return await join(even.files, 'segments.txt', output);
    await Promise.all(parts.map((part, g) => join(part, `segments-${g}.txt`, pieces[g]!)));
    await join(pieces, 'segments.txt', output);
  } finally {
    await Promise.all([...pieces, ...even.rewritten].map((file) => rm(file, {force: true})));
  }
}

export type Browser = Awaited<ReturnType<typeof openBrowser>>;

export async function closeBrowsers(opened: readonly Promise<Browser>[]): Promise<void> {
  await Promise.all(opened.map(async (browser) => (await browser?.catch(() => null))?.close({silent: true}).catch(() => {})));
}
