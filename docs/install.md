# Install and composition

To use Sergio, install it with one line (just below). The rest of the page
is for installing it by hand, choosing what is wired, and working on it.

## Alpha: install Sergio

Sergio is in alpha. It runs from a checkout of this repository, and works in
a **studio folder** of yours somewhere else: the checkout is where Sergio is
developed, the studio folder is where it makes films. The agent in the studio
folder is Sergio, with its tools and skills; a session in the checkout is not.

| System | Install and first render |
|---|---|
| macOS, Apple Silicon | pass |
| macOS, Intel | pass |
| Windows x64, in Git Bash | pass |
| Linux x64 and arm64 | pass |
| Windows, in WSL2 | not measured |

What the table measures: the *Install on each system* workflow
([.github/workflows/install-systems.yml](https://github.com/phoebus-84/sergio/blob/main/.github/workflows/install-systems.yml))
runs the one-line installer on GitHub's machines, then renders the first
six-second title twice and checks it (`bun run demo:render`). On macOS,
Linux x64 and Windows it does so both with Node and Bun already installed
and with mise (on Windows, mise and FFmpeg from winget). It does not make a
whole production: Blender, local speech and the generation services are not
part of it.

One line installs it (on Windows, in Git Bash, which comes with
[Git for Windows](https://git-scm.com/downloads/win)):

```bash
curl -fsSL https://raw.githubusercontent.com/phoebus-84/sergio/main/install.sh | sh
```

To read it first, download it (`… -o install.sh`), read it, then
`sh install.sh`. It needs `git` and [mise](https://mise.jdx.dev) (or Node 22+,
Bun 1.5 and, for local speech, Python 3.12), and it:

1. clones Sergio into `~/sergio` at the **newest release** (`--dir=`,
   `--ref=vX.Y.Z` for another release);
2. installs the runtimes (`mise install`) and the dependencies (`bun install`);
3. checks the machine (`bun run doctor`): it reports what is missing (FFmpeg,
   ImageMagick, Blender…) and installs none of it;
4. makes a studio folder, `~/sergio-studio` (`--studio=`, `--library=<path>` to
   link a library you have, `--no-studio` to skip it).

Then put your keys in the studio's `.env` and start Sergio there:

```bash
cd ~/sergio-studio && claude            # or: pi, or codex
```

By hand, the same steps are:

```bash
git clone https://github.com/phoebus-84/sergio ~/sergio && cd ~/sergio
git checkout "$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
mise install && bun install && bun run doctor
bin/sergio init ~/sergio-studio          # a library, and Sergio turned on there
```

`sergio init <folder>`:

- makes `<folder>/library`, or links an existing one with `--library=<path>`;
- adds the checkout to Claude Code as the marketplace `sergio` and installs the
  plugin `sergio@sergio` at project scope: on in that folder, off everywhere
  else (see [plugin/](https://github.com/phoebus-84/sergio/tree/main/plugin));
- allows the tools that only read, and denies edits to the checkout: Sergio
  reports a defect, it does not patch its own code;
- when Pi is installed, names the checkout's Pi package (`studio/agent`) in
  `<folder>/.pi/settings.json`: Pi asks once to trust the folder, then loads it
  in place. Pi has no permission prompts, so the package itself keeps Pi's
  edit and write tools off the checkout.
- when Codex is installed, installs the same plugin for Codex, turns it off in
  `~/.codex/config.toml` and on in `<folder>/.codex/config.toml`, with the `pva`
  server declared there ([running guide](running.md#_1c-the-same-agent-in-codex)).
  Codex keeps a copy: run `sergio init` again after updating.

It refuses a folder inside the checkout, a folder that holds it, and your home
folder (whose `.claude/settings.json` is your own, for every session). It keeps
whatever the folder's `.claude/settings.json` already says, and can be run
again; `--library` on a studio that already has another library is refused.
Put `bin/` on your `PATH` (or link `bin/sergio` into `~/.local/bin`) to type
`sergio` alone.

**Keys** (`FAL_KEY`, `FREESOUND_API_KEY`, …) are read from the studio folder's
`.env`, or from the environment Claude Code starts with. A `.env` in the
checkout is not read from a studio: copy what you need into
`<folder>/.env`, and keep it out of anything you share. That file holds keys;
settings that name an address or a folder (`AVG_TTS_WORKER_URL`,
`AVG_LIBRARY_ROOT`) go in the environment you start from
([how to move one](running.md#moving-a-setting-out-of-env)).

**Keeping up:** `~/sergio/bin/sergio update` moves the checkout to the newest
release, reinstalls, and prints what the releases in between changed (from the
[changelog](https://github.com/phoebus-84/sergio/blob/main/CHANGELOG.md);
`--to=vX.Y.Z` for another release). Claude Code and Pi load Sergio in place, so
the next session runs it; Codex keeps a copy, so run `sergio init` on the
folder again. Running the installer again does the same. A checkout on a
branch (`main`) is a developer's: `update` leaves it to `git pull`, and a
checkout with changes of its own is not touched. Installing from `main` gets
work that is not released yet; the release is what is meant to be used.

**When something fails,** Sergio drafts a GitHub issue (`pva_report_issue`):
paths, keys and addresses removed, saved in `library/.reports/`, posted only with your yes.
You can also open one yourself at
[github.com/phoebus-84/sergio/issues](https://github.com/phoebus-84/sergio/issues).

## Requirements

The installer does what follows for you; this is the same by hand, and what
a person working on Sergio needs.

| Tool | Needed for | Notes |
|---|---|---|
| Node ≥ 22 | everything | |
| Bun | dependency installation | the workspace lockfile is a `bun.lock`; the release `package.json` names, which `mise install` brings ([when it moves](#when-the-bun-version-moves)) |
| FFmpeg + ffprobe | `video.compose`, `media.probe`, `graphics.animate` | `brew install ffmpeg`; see [which FFmpeg](#which-ffmpeg) |
| Headless Chrome | `video.compose` (Remotion renders in it) | nothing to install: the first render downloads `chrome-headless-shell` into the engine (`packages/remotion-composer/node_modules/.remotion`; `~/.cache/sergio/browser` where the engine cannot be written, or the folder `SERGIO_BROWSER_DIR` names), and `npm run browser --workspace @av/remotion-composer` does so beforehand; a browser in a studio or library folder is not used. `bun run doctor` says whether it is there |
| A Chrome for music | `pva_music_render`, `pva_music_check` (Strudel is rendered in it, ADR-0053) | nothing to install once a video has been rendered, or the engine's Chrome downloaded as above: that one is used. Before that, any Chrome or Chromium on the machine, or the one `STRUDEL_CHROME_PATH` names; `bun run doctor` shows which under `music` |
| ImageMagick | vector animation in the agent | `brew install imagemagick` |
| Python 3.12 | `packages/voice` (local speech) | MLX on Apple Silicon; PyTorch for CPU/CUDA/ROCm — see [portable backends](reference/voice/docs/backends.md) |
| A picture and text model | finding media by what they show (ADR-0087) | `sergio meaning install`, about 800 MB with ONNX Runtime, never fetched otherwise; without it media are found by their words. `bun run doctor` shows it under `meaning` |
| Blender 4.2–4.x or 5.2.x LTS | `scene.create`, `scene.render` | 5.2.1 live tested; bundled Python; set `BLENDER_BIN` if needed |

### Which FFmpeg

The engine is tested with FFmpeg 9: the build `packages/render-worker/engine.env`
names, which the test runner and the render engines install. An older one works
for most of it. Before FFmpeg 7, audio edits (`pva_edit_audio`) and long
extensions cannot be made, and the tests of them fail, each saying so. `bun run
doctor` says which FFmpeg and FFprobe the engine holds, with a `!` when one is
older than the tested one.

Every part of the engine finds them in one way: the program `FFMPEG_PATH` names,
else the one `FFMPEG_BIN` does, else `QA_FFMPEG`, else `ffmpeg` on the PATH; for
FFprobe `FFPROBE_PATH`, `FFPROBE_BIN`, `QA_FFPROBE`, then `ffprobe` on the PATH.
An empty variable is not set. Use the first name of each; the others are kept
for who has set them. Give the whole path, or the bare name of a program on the
PATH: a relative one (`./ffmpeg`, `bin/ffmpeg`) is refused, before anything is
paid, since each program is started in a folder of its own. Set both, to
programs of one build, in the environment and not in a `.env`:

```bash
export FFMPEG_PATH="$HOME/ffmpeg-9/bin/ffmpeg" FFPROBE_PATH="$HOME/ffmpeg-9/bin/ffprobe"
```

Two parts do not read them yet and look on the PATH alone: what reads footage
and renders a cut (`pva_render_cut`, a film's footage and its proxies), and the
gateway, with what it measures and draws for the browser. Until they do, keep
the same FFmpeg on the PATH too.

Credentials are environment-only (ADR-0030) — never committed:

| Variable | Needed for |
|---|---|
| `FAL_KEY` | `image.generate`, `image.edit` |
| `AVG_OPERATOR_KEY_FILE` | Pointing the gateway and `vpr` at the same operator key |

### The operator key

A human decision on a stage that declares `gates.review: human` only counts
when it is signed, and the gateway signs it only for whoever holds the
**operator key** — a file it generates on first start (`0600`, next to the
bearer token), not a role anyone assigns. `vpr` reads it; the browser studio
asks you to paste it once and keeps it in local storage. Pi is given only the
gateway token and cannot discover this file through its own config, so over
the API it can request a review but never grant one, and the gateway spawns
it with `AVG_HEADLESS=1` so its shell's `vpr` is headless too. A caller
without the key is **headless**: `vpr approve`/`vpr reject` still run, but
the decision is recorded as a request and the command exits non-zero, the
same as an unauthenticated gateway caller.

To replace it, `vpr person replace-key` makes another and carries over what you
decided with the one before. Deleting the file instead leaves every signed human
decision reading `does not verify`, which the gateway says when it starts, until
the key before is given to that command or you decide again. See
[Running the agent → The operator key](running.md#the-operator-key) for the
full story, including `AVG_OPERATOR_KEY_FILE` and its default-path pitfall.

### What the gateway shows to whoever reaches its port

The gateway (the studio's backend, `sergio gateway`) listens on loopback
unless its configuration says otherwise. To anything that reaches its port
it answers `/health` and `/openapi.json` without a credential; everything
else needs its token or the operator key. A file of the library is served
only to an address signed with the token for that one file and a few hours,
or to the token itself (ADR-0071): other users of the machine and web pages
of other sites read none. It answers only under `127.0.0.1`, `localhost` and
`[::1]` at its own port, and the names its `allowedHosts` setting lists: a
gateway reached over a network by the machine's name needs that name there.
`/health` sends your keys nowhere and says only whether `FAL_KEY` is set;
which keys are set is listed by name, never by value, to the token
(`GET /api/keys`), and whether fal takes its key is asked with the token too.
What it cannot stop is a program of your own account, which reads the library
on disk.

## The three commands

```bash
mise install                       # node, bun and python at the pinned versions
bun install                        # one install for every module
bun run compose -- --profile=full  # decide which pieces are wired
bun run doctor                     # check this machine can run them
```

Runtimes are pinned in `mise.toml` and are not interchangeable — most sharply
for `packages/voice`'s MLX installation, whose hash-pinned dependencies exist
only as cp312 wheels. The portable Torch extra is installed separately; choose
Torch/Torchaudio wheels for the target CPU/GPU, rather than applying the MLX lock. Without mise, match those versions by hand; a newer `python3` fails
midway through the voice install with what looks like a broken dependency.

`bun install` runs `compose` automatically afterwards, so a plain
`bun install` leaves you with a working default composition. Running `compose`
by hand is how you change profile.

## Composition

This repository is not one program. It is a set of pieces, some useful on
their own. **Composition is the step that decides which pieces are wired**, and
it happens at install time rather than being hardcoded.

```bash
bun run compose -- --list
```

| Profile | What you get |
|---|---|
| `full` | Everything: the studio plus every reusable package |
| `studio` | The studio without the local MLX voice worker |
| `headless` | Production core, no browser studio — CLI and agent only |
| `blender` | Local 3D production, composer, agent and browser; no cloud image/MLX voice requirement |
| `voice` | Only the standalone voice tool |
| `render` | Only the graphics, infographics and composition packages |

Composition writes **`composed.json`**, the answer to "what is actually wired
here?" — the active components, which capability each provides, and what is
missing at composition time. Blender tools enforce their selected binding; older
agent/gateway paths are not yet uniformly composition-driven (see
[harness review](harness-review.md)). `doctor` rechecks live requirements rather
than trusting the stored readiness snapshot.

Two rules it will not break:

- **It never substitutes one provider for another.** A missing requirement is
  reported, not worked around (ADR-0015, and the "no silent fallback" rule in
  [architecture.md](architecture.md)).
- **It refuses ambiguity.** Multiple providers are allowed, but the profile
  must select a `defaultProviders` entry for each overlapping capability.

Re-running `compose` without `--profile` keeps whatever profile you last chose,
so a later `bun install` cannot silently reset a deliberate decision.

### Example: taking only the voice tool

```bash
bun run compose -- --profile=voice
```

```
Profile: voice — Only the standalone voice tool. No studio, no pipelines.
  ✓ voice           reusable  packages/voice
Capabilities:
  ✓ speech.synthesize    <- voice
```

Nothing from `studio/` is wired. `packages/voice` has no idea the studio
exists, which is the point.

### Blender scene production

```bash
bun run compose -- --profile=blender
bun run doctor
```

Install Blender 5.2 LTS (or 4.5 LTS) separately; composition never installs binaries. Standard
macOS Blender.app and `BLENDER_BIN` are recognized. Read the
[Blender package guide](packages/blender.md) for standalone examples and the
`blender-scene` skill for Pi-directed creation, previews and artist handoffs.
The initial workflow creates silent footage for composition, not automatic
narration or publishing.

## Skills

`skills/` is the source of truth; every copy is **generated** by composition
(ADR-0029, ADR-0058): Sergio's skills into `plugin/skills/` (what Claude Code,
Codex, Pi and `pva_list_skills` read), the developer's into this repository's
`.claude/skills/` and `.agents/skills/`. Never edit a copy: the next compose
overwrites it.

| Set | Contents |
|---|---|
| `skills/shared/` | Techniques useful in any agent workflow (Sergio's) |
| `skills/studio/` | Production-stage skills bound to the studio pipelines (Sergio's) |
| `skills/development/` | The developer's: tracking work, design interviews; never Sergio's |

The agent's own operating skill (`pva-executive-producer`) ships inside
`studio/agent`, because it is the agent's manual rather than a production stage.

## Verifying

```bash
bun run check     # paths, boundaries, integrations, contracts, pipelines, docs, types and tests
```

Two of those checks exist to stop specific past failures returning:

- **`check:paths`** — the predecessor layout used `file:../` dependencies,
  which install as symlinks holding absolute paths. Authored under one home
  directory, they dangled everywhere else, and 20 of 28 runtime test files
  failed at import on any other machine. Use `workspace:*`.
- **`check:boundaries`** — `packages/*` may not depend on `studio/*`. A package
  that imports the studio's contracts is not a reusable tool any more.

## When the Bun version moves

An update of Sergio can name a newer Bun. The person key needs a newer Bun, so
the repository now names Bun 1.5.0.

- **You use the packaged engine:** nothing to do. It carries its own Node and
  needs no Bun.
- **You installed with `install.sh`:** `sergio update` brings it where Bun comes
  from mise. Without mise, put that release on your machine yourself:
  `curl -fsSL https://bun.sh/install | bash -s "bun-v1.5.0"` (`bun upgrade`
  brings the newest one instead, which Sergio's checks may not have run on).
- **You work on the code:** run `mise install` in the checkout, or the same line
  as above without mise. `bun --version` says which you have.
- **You have a render engine** (a machine that renders for another over SSH):
  run its `packages/render-worker/setup.sh` again. Until then it still renders,
  and each render warns that its Bun is not the one `engine.env` pins.
- **You rent machines from a prepared image:** the image was made with the
  earlier Bun, so each start updates the engine first, 3 to 4 minutes more,
  until `sergio machines build-image` makes a new one
  ([prepared images](running.md#rented-machines-and-default-executors)).

## Troubleshooting

**`Cannot resolve @studio/runtime`** — run `bun install` at the repository
root, not inside a module.

**A capability shows `!` in compose or doctor** — its requirement is missing.
`doctor` prints which binary or variable. Nothing is substituted automatically.

**Tests fail with `spawn magick ENOENT` or ffmpeg errors** — install the system
tools above. These are genuine environment gaps, not code failures. A test that
needs a newer FFmpeg than the machine's [says so](#which-ffmpeg).
