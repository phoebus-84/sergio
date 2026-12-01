---
paths:
  - "docs/**"
---

# Documentation

- Generated, never edited here: `docs/packages/`, `docs/studio/` (from
  `compose.config.json`), `docs/reference/` (copied from each component),
  `docs/map.md`. Run `npm run docs:generate`; `npm run docs:check` fails on
  stale pages, `npm run docs:build` on a dead link.
- A component's own Markdown is edited where it lives, next to its code.
- An ADR is numbered after the last one in `docs/adr/` and says what it
  supersedes.
