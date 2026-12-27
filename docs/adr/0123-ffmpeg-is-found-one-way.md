# ADR-0123: FFmpeg is found one way

## Status

Accepted. The renderer of the cut and the gateway do not follow it yet (the
exceptions the guard names).

## Context

Some forty places of the engine start `ffmpeg` or `ffprobe`, and they found
them in four ways: by the plain name; by `FFMPEG_PATH` and `FFPROBE_PATH`; by
`FFMPEG_BIN` and `FFPROBE_BIN` (Blender, a location's plates, the hand-off to
Resolve); by `QA_FFMPEG` and `QA_FFPROBE` (the check of a render). A person
whose FFmpeg is named by a variable, and is not on the PATH, had some tools
working and others failing with `spawn ffprobe ENOENT`. Where the variable was
read with `??`, an empty one was run as a program (issue 410).

## Decision

**One helper says which programs are started**: `ffmpegOf()` and `ffprobeOf()`
of `@av/media-input/programs`. Every source that starts either asks it.

- The order is: the program the caller passes; `FFMPEG_PATH`; `FFMPEG_BIN`;
  `QA_FFMPEG`; `ffmpeg` on the PATH. So for FFprobe. An empty value is not set.
- A relative path in a variable is refused by the helper itself. Several steps
  start FFmpeg in a folder of their own, where it would be another file: one
  passed the check made before a payment and failed after it.
- The two later names are older names of the same thing. They work everywhere
  now, not only where they did, and no new name is added.
- The helper is plain JavaScript without a dependency, in the package nearly
  every caller already has: what runs before a build or an install (`bun run
  doctor`, the composition, a render engine's `version`) asks it too.
- Python cannot ask it. `packages/voice` holds the same rule in its
  `programs.py`.
- A tool the gateway runs apart is given only the variables it declares
  (ADR-0093): one that starts FFmpeg declares `PROGRAM_VARIABLES`.
- A job's final step runs here once its executor is paid. Where its command
  calls `ffmpeg` or `ffprobe`, they are the named ones, first on its PATH.
- What is paid for and then handed to FFmpeg is refused first where FFmpeg does
  not run (`needsFfmpeg`). One that ran is not asked again in the same process,
  so one taken away later still passes.

`tools/test/ffmpeg-one-way.test.mjs` reads the sources and refuses a program
started by its plain name, or one of the variables read anywhere else. The files
that do not follow yet are named there, each with how many times it does: one
more fails, and so does one fewer until it is written. What such a reading
cannot see is said at its head.

**The version is said, not required.** The engine is tested with the build
`packages/render-worker/engine.env` names. `bun run doctor` marks an older one,
and a test known to fail on an older one says so when it fails. It is not
skipped, and nothing is downloaded.

## Consequences

- Who names FFmpeg by a relative path gives the whole one.
- Who sets `FFMPEG_PATH` and one of the older names to two different programs
  gets the first in Blender's tools and in the check of a render too, where the
  older name won.
- To give one step an FFmpeg of its own, its caller passes it; the environment
  names one for all.
