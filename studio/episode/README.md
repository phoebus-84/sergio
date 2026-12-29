# @studio/episode

An episode on disk, produced (ADR-0036, ADR-0037): its narration manifest and
scene images, its edit timeline — built from its material, or compiled from
its `episode-spec.json` by its series template's compiler — checked against its
series' rules, shown on a layout sheet and rendered with `@av/remotion-composer`.

The agent's tools (`pva_init_spec`, `pva_build_timeline`, `pva_check_episode`,
`pva_layout_sheet`, `pva_compose_video`, `pva_compare_versions`, `pva_render_sections`, `pva_align_take`, the narration tools) and the `series-production` stage
adapters both call this package, so a tool and a stage never disagree.

## What it offers

| Module | |
|---|---|
| `episode-manifest.ts`, `series-manifest.ts`, `manifest-file.ts` | An episode's own record and its series', read and changed, with how the episode is meant to be made: its own parts, else its series'; a file that cannot be read is said so, never taken as one that says nothing |
| `narration-manifest.ts` | The canonical `artifacts/narration/narration-manifest.json`: build, measure, validate, write |
| `scene-images.ts` | Scene images in reading order and their lengths (legacy episodes) |
| `edit-timeline-builder.ts` | `buildEditTimeline`: the timeline of an episode without a spec |
| `series-compile.ts` | `loadEpisode`, `compileEpisode`, `checkEpisode`: a spec-driven episode, read, checked, compiled, held to its series' rules; offers `assets/images/*` as `image-<name>` and `assets/sounds/*` as `sound-<name>`, video clips in `assets/video/*` as `video-<name>` (also `source-<pin>-video-<name>` for pinned clips); reads the channel theme the release pins (ADR-0040), every file inside that release, held to the hashes a sealed release lists (`theme-mismatch`; an unsealed one loads with a `theme-unsealed` warning), and offers its rooms as `theme-<room>`; reads the episodes it pins (`source/pins/<id>.json`, ADR-0035), held to each pin's inventory (`pin-mismatch`), and offers their pictures as `source-<pin>-image-<name>`, their takes as `source-<pin>-narration-<take>` and their takes and timings as `sources`; `sharedRootsOf`: that theme release and the pinned episodes, which renders and layout sheets may take assets from |
| `episode-render.ts` | `writeEditTimeline`, `decideEditTimeline`, `currentEditTimeline`, `renderEpisode` |
| `sections.ts` | `readSections`, `renderSections`: each section of the timeline rendered to `output/sections/<id>.mp4` with a record of what it was made from, and whether it still is what would be drawn (ADR-0117). `section-parts.ts`: which stretch is which part, and why one is stale (pure). `section-draw.ts`: a stretch drawn by the segments of the episode's render |
| `cut-assemble.ts` | `assembleEpisodeCut`: the episode's cut laid from its sections' files and its timeline's sounds, whole or not at all, through `@studio/film`'s cut store (ADR-0131). `cut-sounds.ts`: the timeline's sound tracks in a cut's words, and what a cut cannot say (pure) |
| `spec-init.ts` | `initEpisodeSpec`: a draft spec pinned to an exact template release; never replaces one. `upgradeEpisodeSpec`: the spec moved to a newer release of its template, its data kept and checked against the new schema |
| `references.ts` | `proposeReference`: freeze an episode as a proposed golden reference |
| `sheet-instants.ts` | `sheetInstants`: the frames a layout sheet shows, from the timeline and the release's `sheet` rules (pure) |
| `layout-sheet.ts` | `makeLayoutSheet`, `layoutSheetStatus`: `artifacts/layout-sheet/`, and whether it still shows what a render would use |
| `version-diff.ts` | `alignInstants`, `measure`, `judge`: which frames two versions compare, how different they are, the verdict (pure) |
| `speech-align.ts` | `mapToText`, `snapToSilences`, `measureSilences`, `measureEnergy`: a provider's words made into a take's words, and the take's energy (ADR-0038) |
| `take-align.ts` | `alignTake`: a take's WordTiming by forced alignment, local or ElevenLabs, written beside it and named in `takes.json` |
| `version-compare.ts` | `compareVersions`: two renders, or a render and a golden reference, decoded with ffmpeg at the same instants, into `reviews/compare/<old>--<new>/` |

`@studio/episode/testing` exports `specEpisode`, `editSpec` and `sha256`: a
complete poetry-short episode on disk, from `@studio/series`'s golden fixture,
for tests.

## Archive scene assets

`reuseLocalMedia` and `deriveMedia` are async. Pass the destination series'
`policy` and `quality`; the default is the normal conservative archive policy.
Mapillary productions accept the same settings plus an `AbortSignal`. ND
cropping/trimming is refused, independent of permission to download. Every
produced clip has measured dimensions/duration, a unique asset name and
self-contained evidence: `studio-media-derivation` version 1 embeds verified
parent records, their hashes, original evidence and the operation. Provenance
checks recurse through those snapshots after an asset is reused elsewhere.
Legacy derivations without a verified chain must be regenerated.

FFmpeg runs asynchronously with bounded stderr, timeouts and cancellation.
Private staging directories hold work in progress. New assets/sidecars are
published without replacing an existing file; failures remove partial media.
Content-addressed, unreferenced evidence may remain after a failed publish.
Both source and destination paths are realpath-checked; pointing the library
itself at another location is supported, escaping a workspace through an asset
symlink is not. These checks do not claim isolation against a hostile process
running as the same OS user.

Video scenes are offered to compilers, not inserted automatically: a series'
compiler and validator still decide which clips and durations belong in its edit.

## Commands

```
npm run build       # tsc to dist/ (the agent and the adapters import it from there)
npm run typecheck
npm test            # vitest; the version comparison tests need ffmpeg and ffprobe (on PATH, or named in FFMPEG_PATH and FFPROBE_PATH)
REMOTION_E2E=1 npm test   # also one real layout sheet (build @av/remotion-composer first)
```
