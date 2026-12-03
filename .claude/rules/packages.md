---
paths:
  - "packages/**"
---

# Reusable packages

A package is useful to someone who never heard of Sergio. It never imports
`studio/*`, by name or by relative path, and never knows what an episode, a
series, a pipeline or a stage is: translating a package's output into the
studio's contracts is `studio/agent`'s work. A new package is `@av/<name>`,
listed in the root `workspaces` and in `compose.config.json` (`components`,
`"standalone": true`); see docs/contributing.md. `npm run check:boundaries`
says when the line is crossed.
