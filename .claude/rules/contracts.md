---
paths:
  - "studio/contracts/**"
  - "studio/pipelines/**"
---

# Contracts and pipelines

- A capability name goes in both `studio/contracts/src/vocabulary.mjs` and
  `schemas/v1alpha1/vocabulary.schema.json`, then
  `npm run bindings:generate --workspace @studio/contracts`; fixtures follow.
  `npm run check:contracts` verifies all three.
- Pipeline manifests (`studio/pipelines/pipelines/`) validate against the
  schema `studio/contracts` owns; `npm run check:pipelines`.
