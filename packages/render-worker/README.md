# render-worker

## Setting up an engine

An engine is a Linux machine that renders episodes for another one over SSH. It holds a clone of this repository (without `library/`) and, inside it, an ignored `.engine/` folder with pinned tools: Node, a static FFmpeg and FFprobe, and the browser Remotion downloads. Pinned versions mean two engines produce the same render pieces, so they can share a cache.

1. On the engine, create the clone: `git init ~/sergio && git -C ~/sergio config receive.denyCurrentBranch updateInstead`.
2. From the controlling machine, push a commit to it: `git push ssh://<user>@<host>/~/sergio HEAD:refs/heads/engine`, then on the engine `git -C ~/sergio checkout -f engine`.
3. On the engine, run `~/sergio/packages/render-worker/setup.sh`. It installs the apt packages Chrome needs plus fonts (the only step that uses sudo; with a password, run it with `SETUP_SUDO_STDIN=1` and give the password on the first line of stdin), then Node, FFmpeg, Bun, `bun install` (Bun is pinned too, as the repository's package manager) and the browser. It can be repeated; finished steps are skipped. The versions are `engine.env`'s; after an update that changes one, run it again.
4. It writes `.engine/env.sh`, which puts the pinned Node and FFmpeg first on `PATH` and sets `FFMPEG_PATH` and `FFPROBE_PATH`. `packages/render-worker/engine.sh <args>` sources it and runs the engine CLI; that is what the controlling machine calls.
5. To tune the engine, add exports to `.engine/env.sh`; `setup.sh` keeps the `export AVG_…` lines when it runs again. `AVG_CHROMIUM_GL=angle` draws on the engine's GPU, `AVG_RENDER_CONCURRENCY` and `AVG_RENDER_BROWSERS` set its tabs and browsers ([Render memory](../../docs/running.md#render-memory)). Measure before keeping a setting: on a GPU with 2 GB of video memory, four browsers of eight tabs ran out of memory, while four of four were the fastest.

## Rendering on an engine

`pva_compose_video` takes an optional `host`: a tailnet peer name, a host named in `render-hosts.json`, or `auto` for the first engine that answers. Without it the episode renders here, as before. With it, everything but the render stays on this machine (the decision and sheet checks, naming, the audit, `output/current.json`, the journal); only `renderTimeline` runs on the engine, through `remoteRenderer` from this package, which has its shape. A named host (not `auto`) renders as a shared render of that one engine, assembled here: the engine draws only the seconds this machine's render cache lacks, so a correction redraws its own seconds there, not the video.

Nothing about the machines is written in code.

- **The machines file.** The operator's machines are declared once, in `library/.render/machines.json` ([`@av/machines`](../machines/README.md), ADR-0056). A machine with the `remotion` role is an engine: its `ssh` destination is used as it is, and its role's `repo`, `cache` and `speed` go over its `render-hosts.json` entry field by field. `withMachines(config, machines)` does the merge, and `hostsConfigOf` reads both files for a renderer given `machinesFile` (or `machines`) beside `configFile`. `render-hosts.json` still works on its own, as a fallback.
- **Discovery.** `auto` tries the machines file's `remotion` machines (in `prefer.remotion`'s order, then the file's), then the other hosts in `render-hosts.json`, then the tailnet's online Linux peers from `tailscale status --json`, and takes the first whose `engine.sh version` answers over SSH. The tailscale program is `AVG_TAILSCALE`, else `tailscale` on `PATH`, else where the installer puts it (`%ProgramFiles%\Tailscale\tailscale.exe` on Windows, which does not add it to `PATH`).
- **Settings.** `render-hosts.json` is `$AVG_RENDER_HOSTS`, else `library/.render/render-hosts.json` (a dot folder, so nothing takes it for a channel; it is the operator's machines, not code, so it stays out of git); every field is optional:

  ```json
  { "user": "…", "repo": "~/sergio", "cache": "~/.cache/sergio/render",
    "hosts": { "<peer name>": { "address": "…", "user": "…", "repo": "…", "cache": "…" } } }
  ```

  A machine's `remotion` role wins, then a host's own entry, then `AVG_RENDER_SSH_USER`, `AVG_RENDER_ENGINE_REPO` and `AVG_RENDER_ENGINE_CACHE`, then the file's defaults. With no user, `ssh` and its own config decide. The address is the entry's, else the peer's tailnet IPv4, else the name. `AVG_RENDER_SSH` names the ssh program. The clone defaults to `~/sergio`, and the cache root to `$XDG_CACHE_HOME/sergio/render`.

A render goes like this:

1. **Code.** The engine renders with this clone's `HEAD`. A render is refused (`dirty-code`) while `packages/remotion-composer`, `packages/render-worker`, `package.json` or `bun.lock` has uncommitted changes. When the engine is not at that commit, the commit is pushed to `refs/render-worker/incoming`, checked out as branch `engine`, and `engine.sh sync <sha>` runs. That step runs `bun install --frozen-lockfile` when the manifests changed and rebuilds the composer's `dist` when its sources did. A machine whose clone cannot answer yet is bootstrapped the same way.
2. **Files.** Every asset, shared-root file and kit is hash-checked against the timeline (`hash-mismatch`, `missing-file`). Each one is mirrored under `files/` by its absolute local path: `F:\a\b` becomes `files/F/a/b`, and a UNC path becomes `files/unc/…`. The timeline's paths are rewritten only where the engine could not read them as they are. `diff` takes the manifest (`[{path, size, hash}]`) and answers with what is missing. A file the engine already holds with the same hash, under another path or in another episode's folder, and unchanged since its `index.json` recorded it, is copied into place instead of being reported missing. `receive` takes a bundle: per file, one JSON header line `{path, size, hash}` followed by its raw bytes. Each file is checked on arrival, so the same bytes never travel twice to one engine.
3. **Render.** `render <key>` reads the job (the timeline, roots and kits in `files/` terms) on stdin. It writes progress on stderr and the result JSON on stdout. Kits are loaded from the mirrored files, which are the same bytes, by hash, that the local render would load. `fetch <key>` streams `out.mp4` back, and the video is checked against the result's hash before it is moved to `outputPath`.

Each episode has its own folder on the engine, `<cache root>/<channel>/<series>/<episode>`. It holds `files/`, `index.json`, `cache/` (renderTimeline's `cacheDir`), `render.lock`, and `out.mp4`, which is written as `out.partial.mp4` until it is complete. Episodes share no folder; `diff` only copies bytes from one to another. Nothing is removed.

Errors keep their codes (`no-engine`, `dirty-code`, `code-sync-failed`, `engine-busy`, `timeline-invalid`, …) and their `problems`. The engine compares its binaries with `engine.env`'s pins and warns when they differ. Those pins live only in `engine.env`.

## Blender jobs on an engine

The same engine runs `@av/blender`'s functions with its machine's own Blender (ADR-0056): `rigShot`, `rigSheet`, `stageShot`, `makeFace`, and `runBlender` for a preview or an animation of a saved `.blend` (a scene is created on the controlling machine). `runBlenderRemote(kind, request, { target, key, bin, gpuLock? })` returns what the function returns, with this machine's paths, plus `machine`.

1. **Code.** As for a render, but a job refuses uncommitted `packages/blender`, `packages/face`, `packages/render-worker`, `packages/machines`, `package.json` or `bun.lock` (`BLENDER_CODE`), not the composer.
2. **Files.** The request's files are mirrored under `files/` and sent once by content (`diff`, `receive`).
3. **Files a `.blend` names.** `blender-paths <key>` asks the engine's Blender (`bpy.utils.blend_paths`) which of them are missing. Those under the caller's allowed folders on this machine are sent, and the engine is asked again; any other fails as `missing-file`, with its path, before Blender runs.
4. **Run.** `blender <key>` reads a job (`{ version, kind, request, bin, gpuLock?, lockWaitSeconds?, attempt }`). It holds `flock` on `gpuLock` while Blender runs, calls the function with `blenderPath: bin` into `blender/<attempt>/out/`, and answers with the result (paths under `out/`), every file written with its size and hash, the commit and the Blender version.
5. **Back.** `fetch-blender <key> <attempt>` streams `out/` as a bundle. Each file is checked against the answer's hash and written into the caller's `outputDir`; a file that differs fails the job (`transfer-failed`) and nothing is left.

The engine loads the Blender code for these three commands only, so `version` and `sync` run on a clone whose new dependencies are not installed yet.

Jobs at once on one engine (a batch on a rented GPU) pass the same `serialize` queue: their files are sent one job after the other, since the engine's `receive` and `index.json` are one per unit, and then they run side by side.

## An engine from nothing

`bootstrapEngine({ exec, target, role })` makes an engine of a machine that has nothing, as a rented machine has a minute after it starts (ADR-0060): it makes the clone (`git init`, installing git when the machine lacks it), pushes this commit, checks it out, runs `setup.sh` for the role and `engine.sh sync <sha>`. A job then finds the engine at its commit and syncs nothing. A rented machine's `target` carries its `port` and its lease's `knownHostsFile`, which git's push uses too (`gitRemote`, `gitSshCommand`).

`SETUP_ROLE=blender setup.sh` sets up a Blender-only engine: the libraries the official Linux Blender loads headless (EGL for Eevee, Vulkan) instead of Chrome's, as root without sudo; the pinned Node and Bun, and the distribution's FFmpeg (a Blender engine only encodes its own frames and shares no render cache; the pinned BtbN build is also gone from its releases page); Blender `BLENDER_VERSION` from download.blender.org, checked against `BLENDER_SHA256` (both in `engine.env`), unpacked while the rest installs and linked as `.engine/blender/blender` (`engineBlenderBin(repo)`); and NVIDIA's shader cache sized for Eevee in `.engine/env.sh` (`__GL_SHADER_DISK_CACHE_SIZE=4000000000`, `__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1`: the 128 MB default made parallel processes recompile). No browser, and `bun install` is left to `engine.sh sync`. On RunPod, Eevee also needs the pod started with `NVIDIA_DRIVER_CAPABILITIES=all` (`graphics: true` in the machine's provision block).

## The Remotion engine on a rented machine

A rented machine (ADR-0060) exists only while it works, so its engine comes from a prepared image of the installation or is installed when it starts. `remotion-image.ts` holds both:

- **The image recipe.** `remotionRecipe()` is the `ImageRecipe` that `@av/machines`' `buildImage` builds and `ensureImage` checks (this package knows the engine, `@av/machines` does not): fingerprint = `setup.sh` + `engine.env` (`REMOTION_RECIPE_FILES`, relative to the repository); install = `bootstrapEngine` for the remotion role over the builder's port and known-hosts file, then the tuning; verify = `engine.sh version` with no pin mismatch and the Remotion browser present (`checkEngineVersion`); warm-up = `~/sergio/node_modules` and `~/sergio/.engine`. Its estimate (`REMOTION_IMAGE_ESTIMATE`): install 4 min, build 15 min, 8 GB of snapshot. `buildImage` takes the image WITH a reboot (one taken without was corrupt).
- **The tuning.** `tuneEngine` counts the machine's real CPUs (`REAL_CPUS_COMMAND`: `nproc`, lowered to the cgroup quota, since a container's `nproc` can count the host's) and writes `AVG_RENDER_CONCURRENCY` and `AVG_RENDER_BROWSERS` (half the CPUs each: 48/48 on a 96-vCPU c8a.24xlarge drew the 38 s reference short in 24 s, the best of 48/24, 72/36 and 96/96) and `AVG_ENGINE_TMPDIR=/dev/shm/sergio-tmp` into `.engine/env.sh`, replacing earlier tuning. `engine.sh` makes that folder on every call (RAM is empty after a reboot) and points `TMPDIR` at it. The machine role's `concurrency` and `browsers` win.
- **A machine just started.** `prepareRentedEngine({ exec, target, image })`: from a matching image it starts the disk warm-up in the background (a disk born from a snapshot fetches each block on first read: the first render took 35–45 s instead of 24) and probes the engine; from the base image, a stale image, or when the engine does not answer or differs from `engine.env`, it runs `bootstrapEngine` (install or update in place). Then the tuning. The render syncs the commit as on any engine.
- **Reaching it.** `rentedTarget(name, { destination, port, lease })` is its `EngineTarget`; a renderer's `engines: { <name>: { target, exec } }` reaches that host its own way (its address, port and known-hosts file) instead of looking it up, so a shared render can mix it with fixed workstations.

The studio's tools (`pva_compose_video` with a rented machine, `pva_compose_videos` for a batch, and the operator's `sergio machines image`/`build-image`) drive this through `runRented`, the one budgeted door: [docs/running.md](../../docs/running.md#rented-machines-and-default-executors).

## Sharing a render between machines

`pva_compose_video` also takes `hosts`, a list of machines (`local` is this one, the others as for `host`), and an optional `assembleOn` (`local` by default, and it need not be in `hosts`). It is used only when the operator asks for it. `sharedRenderer` splits the video's segments (one second each, or the render's `segmentFrames`) into contiguous runs, one per machine in order, and each machine draws its run in parallel: `local` into `<outputPath>.shared`, an engine with a `drawOnly` job into its `drawn/`. The assembler then joins every segment, adds the audio, normalises loudness and writes the mp4; only the assembler readies the soundtrack.

The segments' length is decided on the controlling machine (`AVG_RENDER_SEGMENT_SECONDS`, [Render memory](../../docs/running.md#render-memory)) and travels in the job as `segmentFrames`, to every engine that draws and to the assembler, so every machine cuts the video alike whatever its own settings; a job without it is cut in one-second segments, as before. Each engine checks that it counts as many segments as this machine.

The runs are sized by speed: a machine twice as fast draws twice as many seconds. Every shared render measures each share's drawing, from when its code and files are in place to its last segment, and folds the seconds of video drawn per second (`segmentsPerSecond`, named when every segment was one second) into `speedsFile` (`$AVG_RENDER_SPEEDS`, else `library/.render/render-speeds.json`, beside `render-hosts.json`), half old, half new; `local` is kept under this machine's name. A `speed` in a host's `render-hosts.json` entry fixes its weight instead. A machine never measured weighs the average of the known ones, so with no file at all the split is even; with more machines than seconds the slowest sit out.

Segments travel through this machine. `send-drawn <key>` streams the segments an engine drew, as a bundle rooted at `drawn/`, and each one is checked against the hash its draw answered (`not what it drew`). `receive-drawn <key>` puts them in a remote assembler's `drawn/`. The assembler's job names every segment it should find there, by hash, its own included, so a missing or changed one fails with `missing-file` or `hash-mismatch` before anything is joined. Segments drawn on Windows and on Linux join: both encode with the same x264 settings and identical SPS/PPS, which the join checks, segment by segment, before anything is joined (a mismatch fails the render). A failed share fails the whole render and removes `<outputPath>.shared`.
