# Contributing

Read [repository-layout.md](repository-layout.md) first — it answers "where
does my code go?", which is the question most changes hinge on.

Before pushing:

```bash
bun run check   # paths, boundaries, integrations, contracts, pipelines, docs, types and tests
```

`npm run check` does the same. A script of a `package.json` runs in another workspace by its
folder (`cd studio/contracts && npm run check`), never with npm's `--workspace`: Bun runs the
`npm run` inside a script as `bun run`, which does not know it. By hand, `npm run <script>
--workspace <name>` or `bun run --filter <name> <script>`.

`bun.lock` is the only lock ([ADR-0031](adr/0031-bun-is-the-javascript-package-manager.md)).
After any change to a `package.json`, a workspace's version among them, run
`bun install` and commit it with the change: `bun install --frozen-lockfile`
does not see a version that is behind, and `npm run test:tools` does.

## Adding a reusable package

1. Create `packages/<name>/` with a `package.json` named `@av/<name>`.
2. Add the path to `workspaces` in the root `package.json`.
3. Register it in `compose.config.json` under `components`, declaring its
   `capabilities` and `requires`, and set `"standalone": true`.
4. Add it to whichever `profiles` should include it.
5. Run `node tools/gen-docs.mjs` to generate its reference page.
6. `bun install`.

Do not import anything from `studio/` — that is what makes it a package rather
than a module. `check:boundaries` will tell you immediately.

## Adding an integration

A tool that needs only what an integration is handed (today: the unit it
works in, money on that unit's ledger, paths inside it, and the keys it
declares) is one folder; the files that register it are generated
([ADR-0074](adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md)):

1. Create `integrations/<id>/` with a `package.json` named
   `@integration/<id>`, a semver `version`, `"exports": { ".": "./src/index.ts" }`,
   and dependencies on `@av/integration` and the `@av/*` package it drives.
2. Export its description by default from `src/index.ts`:
   `defineIntegration({ id, version, keys, tools })`, with the `id` its
   folder's name, the `version` its `package.json`'s and `keys` the names
   of the keys its tools read (`FAL_KEY`). Each tool has a `pva_` name, a
   label, a description, its own parameters (a TypeBox `Type.Object`) and
   `execute(params, call)`. A tool that works in a unit says `unit: true`,
   or `unit: "budgeted"` when it pays and so needs a unit with a budget:
   the studio adds the parameters that name the unit and hands it
   `call.unit` (`dir`, `label`). `call` also holds `signal`, `onUpdate`,
   `toolCallId` and `services`: `keys.get(name)` for a declared key (read
   from the environment; from the studio's `.env` only when it is one of the
   contracts' `ENV_FILE_KEY_NAMES`, which the gateway reports on) and,
   in a unit, `money.paid(request, perform)` (reserved on the unit's
   ledger before the request leaves, settled after; amounts in the
   provider's currency, never micros), `money.fetch(address, signal)` (the
   way to download a file the provider made: if the run fails after, it is
   kept, never lost), `paths.inside(relative)` (a path
   guarded inside the unit on its real place: a symbolic link out of it is
   refused), `paths.read(relative)` (a file's bytes, read as checked: use
   it for what you send to a provider), `files.put([{ path, content }])`, the
   one way a file gets in the unit (what it replaces is kept, and the history
   says it: give a file and its record together), and `files.making(work)`, a
   hidden folder for what a program writes itself, whose files are then `put`
   as `temporary`, and `files.alone(relative, work)`, which refuses a second
   call at once for the same file: take it before paying for one ([ADR-0088](adr/0088-what-a-tool-makes-is-in-the-history-like-an-edit.md)). Throw on failure. A tool also says
   its `price(params)`: the request it hands to `money.paid`, without the
   purpose, or null when it pays nothing. `execute` takes it from there, and
   `pva_estimate_cost` answers with it before a person spends; without one the
   cost is "not known" ([ADR-0086](adr/0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md)).
   A tool that holds its process while it works (it waits with `execFileSync`
   for a program that draws) says `apart: { why, env }`, and the gateway runs
   it in one of its own, with the declared keys and the settings `env` names
   ([ADR-0093](adr/0093-a-tool-that-holds-its-process-runs-in-one-of-its-own.md)).
3. Test it in `test/` with the fake services of `@av/integration/testing`
   (`fakeUnitCall(unit, { keys, budget })`); it needs no library and no key.
4. `npm run integrations:generate`, then `bun install`: the first writes
   `studio/agent/src/integrations.generated.ts` and the agent's dependency
   on it in `studio/agent/package.json`; the second links the workspace and
   updates `bun.lock`. Commit all three; `check:integrations` fails when they
   are stale. An install does not run the generator.
5. `bun run docs:generate`: the code map gets its line from the
   `package.json`.

Still by hand for a new tool, as for one written in `studio/agent/src/`: its
line in "Tools the agent can call" in `docs/running.md`, `READ_ONLY_TOOLS`
in `studio/agent/cli/init.mjs` when it only reads, and the executive
producer's skill when the producer has to know of it. Its name is in no test
list: the extension's test reads it from the description.

`check:boundaries` fails on an integration that imports `@studio/*`, the
harness, another integration, or a file outside its folder, or loads what
cannot be read; it is a lint against mistakes, not a sandbox.
`check:integrations` loads each description to read its id and version, so
what an integration runs when it is imported runs in that check too. A tool that
needs what is not handed yet (a rented machine, a receipt beside its result,
a run over several units, a reservation settled by a later call, a call the
operator's subscription covers) is still added the old way, below; a service
is added in `@av/integration`, its fake in `@av/integration/testing`, and its
implementation in `studio/agent/src/integration-host.ts`, over the module
that already keeps the promise, with a test of the real one on a scratch
library.

## Adding a capability

Capabilities are provider-neutral (ADR-0015). A stage asks for
`speech.synthesize`; it never asks for a particular vendor.

Use this end-to-end checklist (Blender is the scene-provider example):

1. Define the provider-neutral input/output semantics. Reuse a capability only
   when its semantics match; source creation, rendering and editing are different.
2. Add new names to both `studio/contracts/src/vocabulary.mjs` and
   `schemas/v1alpha1/vocabulary.schema.json`; run `npm run bindings:generate
   --workspace @studio/contracts`. Extend `fixtures/vocabulary/valid/bindings.json`
   and add schema fixtures/conformance tests. `bun run check:contracts` verifies
   vocabulary, fixtures and generated bindings (also run by root `check`).
3. Implement a reusable `@av/*` package with validation, readiness probing,
   explicit provider/device selection, bounded cancellable execution, provenance,
   and failed-output handling. Packages never import studio concepts.
4. Register the workspace, component requirements and selected profiles in
   `compose.config.json`. Multiple providers are supported: each overlapping
   capability needs an explicit profile `defaultProviders` choice. No silent fallback.
5. Add the agent dependency and a small studio adapter/tool-registration module.
   Register it in `studio/agent/extensions/index.ts` (or, when it needs only
   the services, make it an integration: above). Check composition bindings
   and live readiness; respect episode paths including symlinks. Throw tool errors
   rather than returning an `isError` property from Pi tool `execute`.
6. Add the technique/stage skill to `skills/`, and a versioned manifest or a
   documented integration into an existing workflow. Describe native-source
   handoffs, preview/final settings, and how an accepted result reaches the edit.
   Do **not** add production handlers to the gateway.
   A stage the execution service should perform on its own — rather than Pi
   performing it through a tool — gets a descriptor in `studio/adapters`
   (see its README); its conformance test checks the match against the
   built-in pipelines.
7. Test fake success/failure, missing outputs/binaries, cancellation, contention,
   trust/path boundaries and source preservation; add an opt-in live smoke test.
   Test actual skill/tool discovery and pipeline validation as well as the package.
8. Run `bun install`, compose the intended profile, run doctor, regenerate docs,
   then `bun run check`. Validate profiles without the new provider too. Record
   external requirements and unverified live behavior; do not equate “wired” with
   “ready” or “authorized.”

This is still too many manual integration points. `studio/adapters` is the
thin first step of the adapter registry the [harness review](harness-review.md)
proposes: it pairs stages with the code that performs them by declaration, but
readiness, estimates, jobs and per-episode bindings are not in it yet, and it is
not a plugin API.

## Adding a model

[Adding a model](how-to/add-a-model.md) is the whole of it, step by step, for each way a
model comes in: a picture, a clip, music, a voice or a 3D model at fal, a ComfyUI workflow, a checkpoint
of the local voice, a voice model of ElevenLabs, a model of the ChatGPT plan, a task of World Labs Atlas; and
what the package of a new provider has. It is two or three files, and up to nine where the model has a tool
of its own. A model is declared as a profile in its provider's
package, in one shape ([ADR-0091](adr/0091-a-model-is-a-profile.md)), and named nowhere else.

No model goes in without a reason to try it, and none is proven in a stage until a person has
approved what it made there
([ADR-0102](adr/0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md)). The page is held
to the code by `tools/test/add-a-model.test.mjs`, which follows it: change the two together.

## Adding a skill

- Reusable technique → `skills/shared/`
- Production stage → `skills/studio/`
- Working on this code (tracking, design interviews) → `skills/development/`:
  composed into this repository for its developer, never into Sergio

`skills/` is the source of truth; `plugin/skills/`, `.claude/skills/` and
`.agents/skills/` are generated by `compose` (ADR-0029, ADR-0058). Never edit
them — the next compose overwrites them. A skill's front matter is strict YAML:
quote a `description` that contains `: `, or Pi drops the skill.

## Adding or changing a pipeline

Pipeline manifests live in `studio/pipelines/pipelines/`. They validate against
the canonical schema owned by `studio/contracts` (ADR-0024) — this package does
not define its own.

```bash
bun run check:pipelines
```

## Dependencies

Use `workspace:*` for anything inside this repository. **Never `file:../`** — it
installs as a symlink holding an absolute path, which is how the predecessor
layout became uninstallable on every machine but one. `check:paths` fails the
build if an absolute path reappears.

Reach for a package by name, never by relative path. `../../other/src/thing.ts`
is a boundary violation even when it happens to resolve.

## The application knows no library

A channel's, a series' or an episode's name never appears in `studio/`,
`packages/`, `skills/`, `tools/` or `docs/` (ADR-0044): what a channel wants is
written in its own skills, in its library. `bun run check:library-names`
reads the names from the library on this machine and fails on any it finds in
the application's tracked files; with no library (CI) it passes. Tests,
fixtures, evaluation records and sealed kits are left out unless you pass
`--all`; a vendored tree (one with a `VENDORED.md`) is never read. A name that
is an ordinary word goes in `library/.app-names-allowed`.

`bun run check` runs it, against the library `AVG_LIBRARY_ROOT` names, or `library/`
in the checkout; point the variable at an empty folder to compare with none. Of the
library it reads the names of the folders and the titles in `channel.md`, `series.md`,
`series.json` and `episode.yaml`, and `.app-names-allowed`: no other file. It writes
nothing and sends nothing; what it finds is printed in your terminal. If it fails on
ordinary words (a series called "long"), list them in `.app-names-allowed`.

## Documentation

The site is [VitePress](https://vitepress.dev):

```bash
bun run docs:dev       # local server with hot reload
bun run docs:build     # production build; fails on any dead internal link
bun run docs:preview   # serve the built site
```

What is hand-written and what is generated:

| Path | |
|---|---|
| `docs/*.md`, `docs/how-to/`, `docs/adr/` | hand-written |
| `docs/packages/`, `docs/studio/` | **generated** by `tools/gen-docs.mjs` from `compose.config.json` |
| `docs/reference/` | **generated** by `tools/sync-doc-sources.mjs`, gitignored |

Component reference pages take their facts — capabilities, requirements, tier,
package name — from `compose.config.json`, so a page cannot disagree with what
the composer will actually do. `bun run docs:check` fails if they are stale;
run `bun run docs:generate` after changing the manifest.

Each component's own Markdown stays next to its code. It is copied into
`docs/reference/` when the site builds, with relative links rewritten to
resolve in the site. **Edit it where it lives** — the copies are overwritten.

The sidebar is derived: components come from the manifest and ADRs are read
from disk, so neither needs registering by hand.

A decision that constrains future work gets an ADR in `docs/adr/`. Number it
sequentially and say what it supersedes, if anything.

## Moving Bun

`packageManager` in `package.json` names the one Bun, and
`tools/test/bun-version.test.mjs` fails while another place names a different
one: `mise.toml`, `packages/render-worker/engine.env`,
`.github/workflows/engine-package.yml`, `install.sh` and
[install](install.md). `engine.env` also holds the SHA-256 of two archives,
`bun-linux-x64-baseline.zip` and `bun-windows-x64-baseline.zip`: take them from
the release's own `SHASUMS256.txt`, and compare with the archives downloaded.
Run `bun install` with the new one, commit `bun.lock` if it changes, and say in
[install](install.md#when-the-bun-version-moves) who has to act.

## Releases

One number for the whole repository, in the root `package.json`, tagged on
`main` as `vMAJOR.MINOR.PATCH`. The workspaces keep `0.1.0` until one of them
is published on its own; from then on that package has its own number.

While the major is 0 (the release tooling is set to this, which is not the
usual reading of conventional commits: a `feat` is a patch here):

| Bump | When | Title |
|---|---|---|
| **minor** | anything a person, a library or an agent has to change for: a tool's parameters or name, a contract or a file a library keeps, a CLI command, a pipeline's stages. Listed under *⚠ BREAKING CHANGES* in the changelog. | `!` before the colon (`feat(agent)!: …`) |
| **patch** | everything else: fixes, additions that ask nothing of what exists, docs | any other type |

What a release does not break without saying so: an episode or a film made
with the one before can still be read, checked and rendered. Series releases
pin their own code (ADR-0041) and pipeline snapshots keep the plan an episode
was resolved with, so most changes cost a library nothing; one that does is a
minor, with the steps in the changelog.

### Pull requests

A pull request's title is a conventional commit subject,
`type(scope): what changed`, with a type among `feat`, `fix`, `perf`,
`refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert` and `style`; the
check *PR title* holds it to that, and `main` takes no pull request without
it. Pull requests are squashed, and the title becomes the commit on `main` and
the line in `CHANGELOG.md`, so write it for a reader who does not know the
code. A change that needs action has `!` in its title and says the steps in
its body.

What release-please reads is the squash commit, not the pull request: merge
without changing its subject (`gh pr merge <n> --squash`, no `--subject`),
since a subject edited at the merge is checked by nothing and one it cannot
read drops out of the changelog unseen. The commit's body is empty unless
written at the merge; one that is written is read too, so no paragraph of it
starts with `type:` (that becomes another line of the changelog), and
`BREAKING CHANGE:` goes in it only for a change that needs action (it makes
the release a minor). GitHub's *Revert* button titles a pull request
`Revert "…"`: retitle it `revert: …`.

A pull request does not edit `CHANGELOG.md`. To reword a line after the
merge, put the new commit subject between `BEGIN_COMMIT_OVERRIDE` and
`END_COMMIT_OVERRIDE` in the merged pull request's body; the release pull
request takes it on its next update. Write those two words in a pull
request's body only to use them: release-please reads whatever follows the
first one as the commit, so a body that merely names it loses its line from
the changelog.

### Cutting a release

Every merge to `main` updates one release pull request,
`chore(release): vX.Y.Z`: the next number, from the titles merged since the
last release, and the changelog's new section (`feat` under *Added*, `fix`
under *Fixed*, `perf` under *Faster*, `revert` under *Reverted*, `docs`
under *Documentation*; `chore`,
`ci`, `test`, `build`, `refactor` and `style` left out). It is
`.github/workflows/release.yml`, with release-please configured in
`release-please-config.json` and the current number in
`.release-please-manifest.json`.

1. When `main` holds what the release should, with its CI green, read the
   release pull request. Reword its section there if needed, right before
   merging (a merge to `main` in between rewrites it), in both places it is:
   the pull request's `CHANGELOG.md` and its description, which becomes the
   GitHub release's text.
2. Merge it: `gh pr merge <n> --squash --admin`. The pull request is the
   workflow's own, which runs no checks, so it is merged by bypassing the
   ruleset, as only an administrator can.
3. The workflow tags the merge `vX.Y.Z` and makes the GitHub release from the
   pull request's description.
4. What the release carries for whatever embeds Sergio
   ([ADR-0062](adr/0062-the-engine-ships-as-a-package-per-system.md)) is
   attached by hand, for now: start the *Engine package* workflow with the
   release's tag (`gh workflow run engine-package.yml -f tag=vX.Y.Z`, or *Run
   workflow* on its page). It builds that tag and attaches, some minutes
   later, the engine as a package for each system
   (`sergio-engine-X.Y.Z-<platform>-<arch>.tar.gz`), the contracts
   (`studio-contracts-<version>.tgz`), and a `.sha256` for each. Every package
   is started on its system, without Node on PATH, before any is attached,
   and nothing is attached unless all of them are there; if one system fails,
   run its job again from the run's page.

### The engine package

`node tools/package-engine.mjs` packs the commit you are on for the system
you are on, as the workflow does, and checks that it starts; `--render` also
makes the first render from it, and `--keep` leaves the folder beside the
archive. The check also has the package's tools make a character and read it:
that shows that they load, write one and notice that one of its documents is
gone, and no more (tools that always answered `missing-document` to the second
reading would pass). It needs git, bun and tar, and a Node from nodejs.org (its licence
goes into the package with it). A pull request that changes the tool,
`.github/workflows/engine-package.yml`, or code that only a package runs
(`sergio`'s command, how the gateway starts, the Windows key check, the
lockfile: the workflow's `paths` list them) builds and measures every
system in its matrix.

A Windows package carries no links: the workspaces' links in `node_modules`
are listed in `engine.json`, and `sergio` makes them at its first start
([ADR-0062](adr/0062-the-engine-ships-as-a-package-per-system.md)).
`--without-links` packs that way on any system, to try it without a Windows
machine.

A change that makes the engine start `node`, `npm`, `npx` or `bun` by name
fails that check: the machine a package is for has none. Start
`process.execPath` instead.

A tag is never moved (a ruleset refuses moving or deleting a `v*` tag). A
mistake in a release is fixed by the next one.
