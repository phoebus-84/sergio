# Repository layout

## The line

```
packages/     reusable outside this project
studio/       the product, built on packages/
integrations/ one folder per integration: describes itself, is handed what
              it needs, and of this repository imports only packages/
              (ADR-0074)
skills/       shared/ for any workflow, studio/ for production stages,
              development/ for whoever works on this code
tools/        workspace tooling (compose, checks, doc generation)
docs/         all documentation
bin/sergio    the command a harness starts; plugin/ is Sergio as a plugin
```

This repository is where Sergio is developed. Sergio itself works in a studio
folder that `bin/sergio init` makes, outside the checkout (ADR-0058).

The split exists because some of these pieces are tools in their own right. A
speech synthesizer is a speech synthesizer. That this studio uses it to narrate
episodes is the studio's business, not the tool's.

So the rule is one-directional:

> **`packages/*` may not depend on `studio/*`.**

`bun run check:boundaries` enforces it, failing on a declared `@studio/*`
dependency, a `@studio/*` import, or any workspace reaching into another by
relative path. See [ADR-0032](adr/0032-single-repository-with-reusable-packages.md).

An integration has a line of its own:

> **`integrations/*` may depend on `packages/*` and nothing else of this
> repository.**

It never imports the studio's services; each call of its tools is handed
what it needs (`execute(params, call)`, typed by `@av/integration`, which
names none of the studio's things: a tool that works in a unit says
`unit: true` and gets the unit's folder and label). The same check fails on
an integration that imports `@studio/*`, the harness, another integration,
or a file outside its folder, or loads what cannot be read (an `import()` of
anything but one string literal). The check is a lint against mistakes, not
a sandbox. See
[ADR-0074](adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md).

Every workspace, one line each, with the entry points: the [code map](map.md).

## Where does my code go?

| If it… | It goes in |
|---|---|
| …could be useful to someone who never heard of this studio | `packages/` |
| …knows what an episode, series, pipeline or stage is | `studio/` |
| …connects a package to the studio's contracts | `studio/agent` |
| …is a tool that needs only what an integration is handed (today: the unit it works in) | `integrations/<id>/` |
| …teaches Pi a technique reusable in other workflows | `skills/shared/` |
| …teaches Pi how to perform a production stage | `skills/studio/` |
| …helps someone work on this code, not make a video | `skills/development/` |

Most tools are still written the old way, in `studio/agent/src/`: an
integration is handed only the services that exist so far, and a tool that
needs money, a rented machine or a receipt stays in the studio until they do.

The third row is the one people get wrong. When `packages/voice` needs to
produce narration segments that satisfy the studio's narration contract, that
translation is studio work. It goes in `studio/agent`, and `packages/voice`
stays a voice tool.

## Naming

| Scope | Meaning |
|---|---|
| `@av/*` | reusable package |
| `@studio/*` | part of the product |
| `@integration/*` | an integration; its folder's name is its id |

The scope tells you which side of the line you are on, so a wrong import is
visible while reading, before any tool runs.

Two names deliberately differ from their directory:

- `studio/agent`'s npm package is `@studio/agent`, but the **Pi extension
  identity** it registers is still `pi-video-agent`. That name is user-facing.
- `packages/voice` is a Python project; its distribution name lives in its own
  `pyproject.toml` and is not part of the Bun workspace.

## History

All eleven predecessor repositories were imported with `git subtree`, so
`git log --follow` works across the move and 335 commits of history survive.
