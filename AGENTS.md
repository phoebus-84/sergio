# Sergio — the code

> **If you are Sergio** (the `pva_*` tools are yours and you are making a film in
> a library), this file is not for you: it is for whoever develops Sergio's code.
> Your instructions are the `pva-executive-producer` skill. It reached you because
> the library is kept inside this checkout; it is meant to live outside.

This repository is Sergio's code. Sergio itself, the agent that makes
films, works somewhere else: in a studio folder that `bin/sergio init`
makes, as a Claude Code or Codex plugin or a Pi package
([install](docs/install.md#alpha-install-sergio)). A session here is a
developer's: it has no `pva_*` tools and no production skills, and it does
not work on anyone's library.

## Find your way

- [docs/map.md](docs/map.md): every workspace in one line, and the entry
  points. Read it before opening files.
- [docs/repository-layout.md](docs/repository-layout.md): where code goes.
  [docs/contributing.md](docs/contributing.md): adding a package, a
  capability, a skill, a pipeline; releases.
- [docs/context.md](docs/context.md): the domain's words (channel, series,
  episode, stage…). Use them, in code and in prose.
- [docs/adr/](docs/adr/): the decisions. A change that constrains future work
  gets one.

## Rules that bite

- `packages/*` never import `studio/*` (`npm run check:boundaries`).
- A `pva_*` tool is written once, in `studio/agent/src/`, against Pi's
  extension API, and registered in `studio/agent/extensions/index.ts`; the MCP
  server hosts it unchanged. Never a second version per harness.
- An integration lives in `integrations/<id>/` and depends on nothing else
  of this repository than `@av/*` (third-party packages are allowed); each
  call of its tools is handed what it needs. `npm run integrations:generate`
  registers it, never a line in `extensions/index.ts` (ADR-0074).
- `skills/` is the source of truth; `plugin/skills`, `.claude/skills` and
  `.agents/skills` are written by `npm run compose`. Front matter is strict
  YAML: quote a description that contains `: `.
- Generated, never edited by hand: `docs/packages/`, `docs/studio/`,
  `docs/reference/`, `docs/map.md`, and `plugin/` except its manifests.
- No channel, series or episode names in tracked files (ADR-0044), no
  absolute home paths (`check:paths`), no generated media in git (ADR-0021).

## Check

- `npm run check` before pushing. One file: `npx vitest run <file>` in its
  workspace; `node --test tools/test/<file>` for `tools/`.
- A loaded machine times tests out at 5 s. Rerun the failing files with
  `--testTimeout=60000` before calling it a failure.
- To try a tool without being the producer: its tests, or
  `AVG_LIBRARY_ROOT=$(mktemp -d) npm run studio:tool -- <pva_tool> '<json>'`
  against a scratch library. Never against a real one.

## Issues from Sergio

Sergio, in alpha users' studios, drafts issues with `pva_report_issue`; they
end "Drafted by Sergio". Reproduce one in a test first, then fix it, and
name the issue in the commit and in the pull request.

## Commits

`type(scope): what changed`, one concern per commit; the body says what was
wrong and what holds now. A pull request's title is a conventional commit
subject too (the *PR title* check holds it): it becomes the squash commit on
`main` and the changelog's line, so write it for a reader who does not know
the code, with `!` for a change that needs action. Pull requests do not edit
`CHANGELOG.md`; releases are cut by merging the release pull request.
[contributing](docs/contributing.md#releases).
