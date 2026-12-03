# ADR-0058: Sergio works in a studio folder; the repository is its developer's

## Status

Accepted. Implemented in four steps (#141, #143, #144 and the pull request that adds this
record): `bin/sergio`, `pva_report_issue`, the plugin for Claude Code and Codex, the Pi
package, `sergio init`, and a repository root without production tools. Amends
[ADR-0029](0029-skills-single-source-of-truth.md) (the generated copy of the production
skills is `plugin/skills`, not `.pi/skills`) and
[ADR-0048](0048-tools-written-once-served-to-any-harness.md) (the MCP server is started by
a plugin or a studio folder, not by the repository's `.mcp.json`).

## Context

Two agents worked from the same directory. Started at the repository root, Claude Code
and Pi were Sergio, the producer: `.mcp.json` served the `pva_*` tools, compose copied
the production skills into `.claude/skills` and `.pi/skills`, and the production hooks
ran. The same directory was where Sergio's code was developed, with a `CLAUDE.md` that
addressed both agents at once and one auto memory, keyed by the repository, holding
notes on films beside notes on pull requests. The producer could edit the code it ran
on. The developer was offered forty production skills and a gateway warning at every
start. An alpha user following the install guide would have had the same mix.

Sergio is going to alpha users while it keeps being developed. They meet failures the
developer never saw, and the agent that meets one is best placed to describe it.

## Decision

**Sergio works in a studio folder; the repository is where it is developed.**

- The checkout is the *engine*: runtimes, `node_modules`, the voice's Python. It cannot
  travel in a plugin, so what a harness installs is thin and runs the checkout by
  absolute path: `bin/sergio` (`mcp`, `hook`, `statusline`, `init`, `version`), from any
  directory.
- `plugin/` is Sergio for Claude Code (`.claude-plugin/plugin.json`) and Codex
  (`plugin.json`, portable). `npm run compose` writes its skills (every skill set but
  the developer's, and the agent's own), its MCP declaration and its hooks for the
  machine. The repository root is a marketplace for both. `studio/agent` is Sergio for
  Pi, and carries the same skills.
- `sergio init <folder>` makes a studio folder (a library, new or linked) and turns
  Sergio on there and nowhere else: the plugin at project scope for Claude Code, the
  package in `.pi/settings.json` for Pi, the plugin on in `.codex/config.toml` and off
  in the user's Codex configuration, with the server declared by the folder (Codex
  names no project folder to a plugin's server). A folder inside the checkout is
  refused.
- The producer does not edit Sergio's code. A studio folder's Claude Code settings deny
  edits to the checkout; under Pi, which asks nothing before a tool runs, the package
  blocks its edit and write tools on the checkout. Every harness gets the same brief
  (`src/producer-brief.ts`).
- When Sergio itself fails, it drafts a GitHub issue (`pva_report_issue`): paths and
  keys removed, saved in the library, posted only with the operator's yes, to the
  `bugs.url` of the root `package.json`.
- The repository root is the developer's: no `.mcp.json`, no production skills or
  hooks; its instructions are `AGENTS.md` (which `CLAUDE.md` imports), a code map
  generated from the manifest (`docs/map.md`), rules scoped to paths (`.claude/rules`),
  a read-only explorer agent, and language servers. The developer tries tools through
  their tests and scratch libraries, not by being the producer.
- The gateway's agent sessions are the producer's: Claude sessions start in the library
  with the plugin and no repository settings, Pi sessions with the package.

## Consequences

- The two agents no longer share instructions, skills, tools, settings or (for Claude
  Code) memory: the studio folder is a project of its own.
- A library kept inside the checkout still works, but an agent started inside it walks
  up to the repository's `AGENTS.md`. `sergio init` says so; the library is meant to
  live outside the checkout. `AGENTS.md` opens with a word for Sergio in that case.
- Codex keeps a copy of the plugin: after an update, `sergio init` on the folder again.
  Claude Code and Pi load it in place.
- A developer who wants to see a tool working runs its tests, or
  `AVG_LIBRARY_ROOT=$(mktemp -d) npm run studio:tool -- …`. Making a film is done in a
  studio folder, as anyone else would.
- The research behind the developer's side (2026): context files help little and cost
  more when long or generated, so `AGENTS.md` is short and points; a generated map and a
  language server beat an index or a knowledge graph at this size; exploration goes to
  a separate agent so the editing session keeps its context.
