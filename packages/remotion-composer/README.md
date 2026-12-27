# Remotion composer

Renders a layered, kit-based edit timeline (`studio.video/v1alpha2`, ADR-0034)
with Remotion, then normalises loudness with a two-pass FFmpeg `loudnorm`. It
knows timelines, kits and files — not episodes, pipelines or the studio.

## Scope

- **Validates** the timeline's structure (a zod mirror of the canonical
  schema), every kit's name, version and props, and every asset file against
  its hash, before anything renders. Semantic rules — overlaps, crossfades,
  references — are the contracts' `validateEditTimeline`, which the caller
  runs first.
- **Renders** visual tracks in `z` order, one kit instance per item, with
  fades and crossfades; audio items as `<Audio>` with a per-frame volume
  (gain × fades × ducking under other tracks).
- **Normalises** loudness to the timeline's output profile (`profile.loudness`:
  −15 LUFS for `youtube-1920x1080`, −14 for `vertical-1080x1920`, −1 dBTP
  true peak) and returns a result record: path, duration, size, sha256, kits
  used, profile, loudness.

The timeline carries a whole copy of its output profile — size, safe zone,
loudness — taken from the contracts' catalog
(`studio/contracts/src/output-profiles.json`); this package never reads the
catalog, only the timeline. Kits receive the profile in `context.profile`.

Kits in this version: `still@1.0.0`, `clip@1.0.0`, `captions@1.0.0`,
`captions@1.1.0`, which keeps its text inside the profile's safe zone and cuts
text that does not fit at the zone's edge (keep captions short), and
`brand-mark@2.0.0`, a channel's mark from its theme's brand and look, top left
of a 16:9 frame. A timeline gets exactly the version it names;
`listKits(profileIds)` gives each version's description, layer, profiles,
examples and a preview per profile it is drawn for
(`previews/<name>@<version>.<profile>.png`).

The application keeps only generic kits (ADR-0061). A channel's or a series'
own kits — a format's stage, its characters, its teaching tools — live in its
library, not here (ADR-0042, ADR-0044). They draw with the frozen library
modules in `src/kits/lib/` — `stage-math`, `stage-props`, `fonts`,
`font-metrics` and `look` — imported by version as
`@av/remotion-composer/kits/lib/<name>/<version>` (ADR-0043). The fonts load
Anton, Fraunces and Inter from `@fontsource` 5.3.0 before the first frame.

The 16:9 lesson format's kits were retired (ADR-0061). `RETIRED_KITS` in
`src/kits/index.ts` lists each version with the last release that carries
it (v0.4.2); a timeline that names one is refused as `unknown-kit` with that
release in the message, and none may be registered again.

A channel-neutral kit takes `look` — colour roles, font roles by family,
shared measures (`lib/look/1.0.0.ts`) — from the channel theme the compiler
passes through (ADR-0040); its examples use a demo look with no channel in
it. A look's fonts must be bundled families with the faces their role is
drawn with (display 400, serif 400 italic, sans 400 and 600).
`lib/fonts/1.1.0.ts` loads every bundled face by the families a look names,
and `lib/font-metrics/1.0.0.ts` gives the faces' advance widths, so a single
line of text can be fitted to the room it has.

## Adding a kit or a version

A released version never changes: a delivered episode must re-render as it
was. A change — even a fix — is a new version next to the old one.

1. Write `src/kits/<name>/<version>.tsx` exporting `kit: KitVersion` (name,
   version, one-sentence description, zod `props`, `component`, `examples`).
   It may import only `react`, `remotion`, `zod`, types (`import type`)
   from `../types.js`, and frozen library modules by exact version
   (`../lib/<name>/<x.y.z>.js`, ADR-0039): ordinary shared code changing would
   silently change old versions. A library module keeps the same rule (and
   may load an `@fontsource` font file with a dynamic `import()`); a change
   to one is a new module version. For a new version, copy the previous file
   and edit the copy. A kit drawn for some output profiles only lists them
   in `profiles`; elsewhere a timeline using it is refused (`wrong-profile`).
   A kit that draws text or graphics over the picture declares
   `layer: "overlay"` and lays itself out inside `context.profile.safeZone`.
2. Give it at least one example: props as a timeline writes them, a
   `durationInFrames`, the `frame` to preview, and `samples` mapping its
   `$asset` ids to files in `kits/samples/`.
3. Add it to `KIT_VERSIONS` in `src/kits/index.ts`.
4. `npm run kits:lock` records the kit's hash in `kits.lock.json` — the
   file's sha256, or, when it imports library modules, the sha256 over the
   file and every module it reaches, path and bytes in sorted order (it
   never rewrites an existing entry); `npm run kits:previews` renders the
   first example in every output profile the kit is drawn for to
   `previews/<name>@<version>.<profile>.png` (a third of the size: 640×360,
   360×640). Commit both.
5. `npm test` checks the metadata, the self-contained imports and the lock
   — including that every version locked on `origin/main` (or
   `$KITS_LOCK_BASE`) is still there, unchanged, but for those moved out to
   a library (ADR-0044) and those retired (ADR-0061) — and renders one real frame
   of every example in every output profile it is drawn for. An overlay kit is drawn on a
   transparent background, and the box of what it drew must lie inside the
   profile's safe zone; the failure says by how many pixels and on which side.

## API

```ts
import {renderTimeline, validateTimeline, listKits} from '@av/remotion-composer';

const result = await renderTimeline({
  timeline,            // a studio.video/v1alpha2 EditTimeline
  assetRoot,           // the directory asset paths are relative to
  sharedRoots,         // optional: folders outside it assets may come from (a channel's themes, ADR-0040)
  outputPath: 'out.mp4',
  cacheDir: '.cache/remotion', // optional; omit for the original full-render path
});
```

Failures throw `ComposerError` with a `code` (`invalid-timeline`,
`unknown-kit`, `bad-props`, `wrong-profile`, `missing-asset`, `hash-mismatch`,
`render-failed`, `loudness-failed`, `bad-sheet`, `sheet-failed`, `no-browser`) and, for
validation, `problems` with JSON paths.

### Render audit

`auditRender(file, expectation)` says whether a rendered file is what its
timeline promised (avg-3th.3); `auditExpectation(timeline)` reads that promise
from a validated timeline:

```ts
const audit = await auditRender('out.mp4', auditExpectation(timeline));
// audit = {passed, checks: ['decode', 'streams', 'duration', 'loudness'?, 'loop'?], findings}
```

| Check | Finding | Passes when |
|---|---|---|
| decode | `decode-errors` | FFmpeg decodes the whole file without an error (nothing else is checked otherwise) |
| streams | `wrong-video`, `wrong-audio` | H.264 `yuv420p` at the timeline's size and frame rate; AAC at 48 kHz when the timeline has sound |
| duration | `wrong-duration` | the video lasts the timeline's frames, ± 1; with sound, the sound lasts as long, ± 0.2 s |
| loudness | `loudness-off` | with sound: integrated loudness within 1 LU of the profile's target, true peak at most 0.3 dB over it (silence says so) |
| loop | `loop-broken` | when the timeline sets `loop: true`: first and last frame, at 64×36 grey, differ by at most 2 levels on average |

A bad file gives findings, never an exception; it throws only when FFmpeg or
FFprobe cannot run. Their paths are the optional third argument, by default
the ones every other step of a render uses (`FFMPEG_PATH`, `FFPROBE_PATH`,
else on the PATH). What a
failed audit means is the caller's: `@studio/episode` never makes such a
render current.

### Layout sheet

`renderLayoutSheet` renders a timeline's stills at the frames the caller
picks, then one labelled grid of them (the `Sheet` composition), from one
bundle in one browser (avg-3th.1):

```ts
const sheet = await renderLayoutSheet({
  timeline, assetRoot,
  picks: [{frame: 0, label: 'first'}, {frame: 300, label: 'poem · start+2s'}],
  outDir: 'sheet/',    // frames/000.jpg … and sheet.jpg
  scale: 0.25,         // default; columns default to 6 (landscape) or 8
});
// sheet.frames[i] = {index, frame, seconds, label, path, hash}
// sheet.sheet = {path, hash, columns, rows, width, height}
// sheet.kits = [{name, version, hash}] — code hashes from kits.lock.json
```

Each tile is captioned `#NN · mm:ss.ff · label`. At most 120 distinct whole
frames inside the timeline; anything else is `bad-sheet`, refused before
anything is written. Which frames to pick, and where an episode keeps its
sheet, are the studio's (`@studio/episode`). `timelineKits(timeline)` lists
the kits a timeline draws with and their code hashes without rendering. `drawingCodeHash()` names the rest of what draws the pictures —
this package's built code and its Remotion and React versions — so a sheet
made before a composer upgrade can be told apart from one made after.
`npm run build` empties `dist/` before `tsc`: a file whose source was removed
does not stay behind in the hash, or for a library kit to import. The
modules that never change a frame (`NOT_DRAWING`: `audit`, `loudness`,
`volume`) are left out of it: a fix to the final file's sound keeps the sheet
current. The render cache leaves `audit` and `loudness` out of its Node-side
key too, so their fixes keep the cached segments; `volume` lives in the
browser bundle, which the cache hashes whole. The probe draws: it counts a
clip's frames, which decide when the clip holds or loops. A new module counts
as drawing until it is named there.

## Partial render cache

With `cacheDir`, the composer keeps **silent, independently encoded one-second
H.264 segments**, plus their concatenated video. A short last segment retains
its exact frame count. The studio opts in at `<episode>/.cache/remotion`;
the package knows only the caller's directory.

`segmentFrames` (an option of `renderTimeline`, `drawSegments` and
`openSegmentDrawer`) sets a segment's length in frames; the default is the
timeline's fps, one second. Each segment is drawn by one browser lane, so a
38 s short has 38 segments and no more than 38 browsers can draw it at once,
however many cores there are. Half-second segments let twice as many draw, at
the price of a keyframe at every segment (each one starts a GOP) and so
slightly bigger files. A length other than the default is part of every
segment's key: segments cached at one length are never reused at another (the
first render after a change draws everything again). At the default length the
keys are what they always were. The studio reads it from
`AVG_RENDER_SEGMENT_SECONDS` ([Render memory](../../docs/running.md#render-memory)).

- Narration/music edits (bytes, timing, gain, fades, ducking, mute) reuse the
  whole video. Audio is mixed afresh by Remotion to a lossless WAV, muxed with
  copied video, then normalised to the requested loudness. No picture is encoded.
- Visual changes invalidate only seconds intersecting the changed items. Both
  sides of crossfades, captions and overlays participate. Original frame ranges
  are rendered against the full timeline, preserving clip and animation clocks.
- Keys include referenced asset hashes, item props/kit versions, drawing order,
  frame range, fps, duration, profile, video lengths, bundled code, node-side
  renderer code, dependency versions, Chrome binary, FFmpeg version and encoding
  settings. Global changes invalidate conservatively. Revision numbers, source
  pointers and editorial metadata are not visual inputs.
- Segments are joined by stream copy, in one time base. Remotion writes a segment
  drawn alone at 1/90000 and FFmpeg's split those of a run at 1/15360, so a
  correction mixes them: the join rewrites the pieces outside the commonest time
  base, packets copied, whoever drew them. Nothing is encoded or drawn again.
  Among mixed time bases, another machine's piece is taken when its own holds a
  whole number of parts for each frame and is no coarser than 1/1000.
- A change to the encoding modules (`cached-render`, `render-cache`) misses the
  whole cache once: the next render of each video draws its segments, mixes its
  soundtrack and levels it again. Layout sheets stay current.
- Every declared source asset is still hash-verified **before cache lookup**.
  Cache entries are copied and digest-checked before reuse; incomplete or corrupt
  entries miss. Writes use unique temporary files and atomic renames. Only
  complete video segments/assemblies are published; a later audio or delivery
  failure may leave valid video to reuse on retry. Cache I/O failures fall back to rendering and
  appear in `result.cache.warnings`.
- `result.cache` reports `wholeVideoReused`, `segmentsReused`,
  `segmentsRendered`, `totalSegments` and warnings (also in studio render reports).
  A whole-video hit reports zero segment reads/renders.

The cache is disposable, machine-local working data, not a delivery artifact.
Delete its directory to reclaim space or force a clean render; there is no
automatic eviction. Clear it after changing system fonts. Cold cached renders
pay per-segment encoding overhead; the uncached path remains available by
omitting `cacheDir`. Both paths produce the same frames/timing, not necessarily
identical lossy H.264 bytes. Bundling, asset verification and loudness still run
on a warm cache. Kits must remain deterministic and use declared assets; no
network or wall-clock inputs.

## CLI

```bash
npm run build --workspace @av/remotion-composer
node packages/remotion-composer/dist/cli.js timeline.json out.mp4 --assets <episode-dir> [--shared <theme-release-dir>] --cache <cache-dir>
node packages/remotion-composer/dist/sheet-cli.js timeline.json out-dir/ --assets <episode-dir> --times 0,2.5,10 [--shared <theme-release-dir>] [--scale 0.25] [--columns 6]
```

## Tests

```bash
npm test --workspace @av/remotion-composer                     # schema, kits, volume, assets, one frame per kit example and profile
npm run build --workspace @av/remotion-composer && \
  REMOTION_E2E=1 npm test --workspace @av/remotion-composer    # also real renders, a real layout sheet and cache recovery/reuse checks
```

The first render downloads Remotion's headless Chrome into this package's
`node_modules/.remotion` (into `~/.cache/sergio/browser` where the package cannot
be written, or the folder `SERGIO_BROWSER_DIR` names), whatever folder it is started in, and every render
draws in that one: a browser in the folder a render starts in, or in one above
it, is not used. `npm run browser --workspace @av/remotion-composer` fetches it
beforehand and prints where it is.

Where there is none to draw with, whatever draws throws a `NoBrowserError`: `code: "no-browser"`, a `message` that says what to
do in one sentence and names no folder, and `details.why`: `not-fetched` (it could not be downloaded, and may be next time),
`not-writable` (no folder can keep it) or `does-not-start` (it is there, and the machine lacks what Chrome needs). Its `cause`
says where it was looked for, and what the system answered. Nothing is wrong with the timeline then.
