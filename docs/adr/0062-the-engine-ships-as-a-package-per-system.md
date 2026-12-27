# ADR-0062: The engine ships as a package per system, and says which contracts it carries

## Status

Accepted; the packages are attached to a release by hand until a follow-up has the release workflow do it.
Implemented with this record: `tools/package-engine.mjs`,
`.github/workflows/engine-package.yml` (on pull requests, and started by hand with a
release's tag), `sergio gateway`, and the versions the gateway returns at `/`. The
package was built, started and made its first render on each of the five systems, on
GitHub's runners, from pull requests (the first consequence has what each weighs).
Attaching them to a release has not run yet. Supersedes nothing: the checkout of
[ADR-0058](0058-sergio-works-in-a-studio-folder.md) stays the way a person installs
Sergio.
Amended by [ADR-0075](0075-the-gateway-drives-pi-over-its-rpc.md): the Pi in
`node_modules` is now one the gateway may start, run by the gateway's own Node, after
a `pi` in the usual install folders and before one on PATH, when it is recent enough.

## Context

Sergio reaches a machine as a checkout: `install.sh` clones the repository at a release,
gets the runtimes (Node, Bun, Python for the voice) and runs `bun install`
([ADR-0058](0058-sergio-works-in-a-studio-folder.md)). That suits a person with a
terminal. It does not suit an application that embeds Sergio for people who make video
and install nothing: it cannot ask them for git, a version manager and a package
manager, and it cannot depend on what a registry serves on the day they first open it.

Such an application is released on its own, and each of its releases is made for one
release of Sergio. Two things were missing for that:

- **Nothing to pin.** A release was a tag and its notes. What runs is the tag plus an
  install, done on each machine.
- **Nothing to check.** The gateway answered `/` with `"version": "0.1.0"`, which has
  never changed. `@studio/contracts`, the schemas of everything the gateway serves and a
  library holds, has a version and a compatibility policy, but it is private to the
  workspace: a client outside the repository could neither be built against it nor ask
  an engine which one it carries.

## Decision

**Each release carries the engine as one package per system and the contracts as a
tarball, with checksums; a running gateway says which release and which contracts it
is.**

- **The package** is a folder, `sergio-engine-<version>-<platform>-<arch>`, packed as
  `.tar.gz`:
  - `app/` is the repository at the release's commit after the install a person's
    machine does (`bun install --frozen-lockfile`, its postinstall included): the
    code, `node_modules`, the workspaces others import built, the plugin composed.
  - `runtime/` is the Node the package was built with, and Node's licence.
  - `engine.json` says what the package is: `version`, `commit`, `contracts`,
    `platform`, `arch` (and `libc` on Linux), `node`, and `commands.sergio`, the
    argument list that starts `sergio`, relative to the folder. What embeds the package
    reads the manifest and starts that; it knows no other path inside it.
- **It is the developer's install, minus what cannot run there.** A package manager
  keeps the native parts of several systems side by side (Bun installs glibc and musl
  builds together). Dependencies whose own manifest (`os`, `cpu`, `libc`) names another
  system are left out. Nothing else is: see the first consequence.
- **A Windows package carries no links, and lists them.** A package manager links
  each workspace into `node_modules` under its name, and the code counts on the link:
  a module imported as `@studio/agent/…` finds the engine's root from its real path.
  Elsewhere the link is relative and the archive carries it. On Windows it is a
  junction, which holds an absolute path: the archive carried the path of the folder
  it was packed from, and the package started only on the machine that built it. So
  there the links are left out, `engine.json` lists them (`links`: `path` and
  `target`, relative to the folder), and `sergio` makes them the first time it is asked
  for more than its version or its usage, and again if the folder was moved. Nothing
  that unpacks a package has to know.
- **It is built on the system it is for**, by `tools/package-engine.mjs`: Linux x64 and
  arm64, macOS Apple Silicon and Intel, Windows x64. The native parts of the
  dependencies are that system's, and so is the Node.
  *Amended, December 2026:* macOS Intel is not built for now (#273). Homebrew
  has no built FFmpeg for GitHub's Intel runner and compiles it, which outlasts
  the job; the entry returns when its FFmpeg is downloaded, not built. The
  figures below for it are the last ones measured.
- **It is checked before it is a package.** The tool removes the folder it packed,
  unpacks the archive somewhere else and, on a PATH where `node`, `bun`, `npm` and
  `npx` are missing, asks the engine for its version, sees that each workspace is
  reached through `node_modules` as itself, makes a studio folder, lists the tools
  over MCP, starts the gateway and compares what it says with the manifest, and runs
  the Claude Code binary the agent uses. It fails if the engine tried to start a
  runtime the machine would not have.
  With `--render` it also makes the first render, as the installer is measured.
- **They are attached to a release by hand, for now.** Started with the tag of a
  published release (`vX.Y.Z`), `.github/workflows/engine-package.yml` builds that
  tag's packages, one for each system in its matrix, and `studio-contracts-<version>.tgz` (what `npm pack` makes of
  `studio/contracts`), each with a `.sha256`, and uploads them to that release. All
  of them or none: the upload waits for every system and the contracts, and counts
  the set before it attaches anything. Nothing retries by itself: a system that fails
  is re-run by hand (*Re-run failed jobs* on the run's page) while the others'
  artifacts are kept, seven days, or the workflow is started again. On a pull
  request that changes the packaging, or code that only a package runs, the same
  jobs run, with the first render, and publish nothing. The release workflow does
  not start it: release-please publishes the release first, so a system that failed there
  would leave a public release without its packages, and the path that attaches has
  not run yet. Starting it from the release workflow is a follow-up, which keeps the
  release a draft until its set is attached and only then publishes it (a draft is
  invisible to `install.sh` and `sergio update` until then); that follow-up amends
  this record.
- **`sergio gateway <config.json>`** starts the gateway with the Node that runs
  `sergio`, from any directory. The configuration is required, and it has to name
  `token.file`, `operatorKey.file` and `libraryRoots`: one that leaves any of them
  out is refused (exit 2, naming what is missing). The gateway's defaults would make
  the token and the operator key in the directory the command was started in, a
  studio folder, where the agent reads, and serve that folder as the library.
  Relative paths in the configuration are read from the configuration file's folder,
  not from the directory the command was started in, which is whatever its caller
  had. The gateway's own entry (`studio/gateway/src/index.ts`, `npm run dev`) keeps
  its defaults and reads relative paths from where it runs.
- **The gateway says what it is.** `GET /` returns `engine` (`version`, and `commit`
  when known: from the manifest in a package, from git in a checkout) and `contracts`
  (the version of `@studio/contracts` it runs with). A client compares `contracts`
  with the one it was built against, by that package's
  [policy](https://github.com/phoebus-84/sergio/blob/main/studio/contracts/docs/compatibility-policy.md):
  a breaking change is a new major, an addition a new minor.
- **The contracts are published on the release, not on a registry.** A client depends
  on the tarball's address. A registry needs a name the project owns and settled terms
  for what is built against the contracts; neither is decided, and the tarball needs
  neither.

## Consequences

- **It is large, because the dependencies do not say what running needs.** Linux x64:
  299 MB packed, 1,160 MB unpacked. The `node_modules` folders are 1,019 MB of it (the
  agent SDK with its Claude Code binary 267 MB, Remotion and its bundler 110 MB), the
  Node 118 MB. It also carries the documentation site's tools, the test runners and the
  type checker: `tsx`, which `sergio mcp` loads at every start, is declared a
  development dependency, as is Pi, so an install without development dependencies does
  not run. Making the package smaller starts with declaring what running needs. It is
  installed with the Bun `package.json` names, which was 1.2.0 when this was measured
  and kept 140 MB of the dependencies in the workspaces' own `node_modules`; Bun 1.4
  puts them in one place and made the folder 76 MB smaller. The other systems are within 15 % of
  it:

  | System | Packed | Unpacked | First render from it |
  |---|---|---|---|
  | Linux x64 | 299 MB | 1,160 MB | 16 s |
  | Linux arm64 | 291 MB | 1,124 MB | 16 s |
  | macOS Apple Silicon | 319 MB | 1,114 MB | 17 s |
  | macOS Intel | 331 MB | 1,149 MB | 55 s |
  | Windows x64 | 340 MB | 1,074 MB | 26 s |
- **Not in it, found or fetched on the machine as today:** git (a channel is a
  repository, [ADR-0045](0045-a-channel-is-its-own-repository.md)), FFmpeg, Blender,
  the voice's Python, a ComfyUI server. `doctor` reports them; none is new.
- **On Windows the folder has to be writable.** `sergio` makes the workspaces' links
  there at its first start; where they cannot be made, only `sergio version` and
  `sergio --help` answer. An application whose own bundle is signed or read-only
  unpacks the engine outside it.
  *Amended, December 2026:* elsewhere a package that cannot be written runs and
  renders. The browser is downloaded at the first render into
  `app/packages/remotion-composer/node_modules/.remotion`, and, where that cannot be
  written, into `~/.cache/sergio/browser`; `SERGIO_BROWSER_DIR`, in the environment,
  names another folder.
- **From a package, the gateway's agent is Claude.** `AVG_AGENT_BACKEND=claude` starts
  the Claude Code binary the Agent SDK brings, with the package's Node. The default
  backend looks for a `pi` installed on the machine: the Pi in `node_modules` is not
  the one it starts, and Pi's own launcher asks PATH for `node`.
- **A package is replaced, not updated.** `sergio update` moves a checkout to the next
  release; in a package it says so and stops. What installed the package installs the
  next one, and checks the `.sha256` first.
- **Signing is the embedder's.** Node and the Claude Code binary are signed by their
  makers; the package is not signed as a whole, and an application that ships it on
  macOS or Windows signs what it ships.
- **It is built with named tools, and its origin is not attested yet.** The workflow
  installs with the Bun `package.json` names (a test fails when the two differ) and
  runs its actions at pinned commits; the Node is the newest 22 of the day, and the
  manifest says which (`node`). A `.sha256` says that a file is intact, not where it
  was built: attesting the build's provenance comes with the follow-up that attaches
  the packages to releases.
- **The manifest's shape lives in the tool** (`manifest: 1`). If a second reader
  appears beside the desktop application, it becomes a schema in `@studio/contracts`
  like the rest.
- **A release is complete when someone attaches its packages.** The tag and the notes
  are there at once; the packages follow when the workflow is started for the tag and
  every system in it has built and passed. A person's install is not affected: it takes
  a checkout of the tag.

## Not chosen

- **One bundled file.** The tools are TypeScript loaded at run time, the skills and the
  plugin are files a harness reads, Remotion bundles compositions at render time, and
  the Agent SDK starts a binary: a bundler would have to be taught each of them.
- **An install without development dependencies.** Smaller, and it does not start (the
  first consequence). It becomes possible when the manifests say what running needs.
- **Downloading Node from nodejs.org at build time**, rather than copying the one the
  build runs on. It would pin the exact version, and add a host and an unpacking step
  per system; the workflow's Node already comes from there.
