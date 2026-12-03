# video-built-in-pipelines is the single source of truth for production skills

## Status

Accepted, amended. Skills live in `skills/shared/`, `skills/studio/`, `skills/development/` and `studio/agent/skills/`; `npm run compose` writes Sergio's into `plugin/skills/` and the developer's into `.claude/skills/` and `.agents/skills/` ([ADR-0058](0058-sergio-works-in-a-studio-folder)); `.pi/skills/` is no longer written.

## Decision

The canonical copies of all production skills (write-brief, write-script, art-direction, compose-video, safety-review, and the rest) live in `video-built-in-pipelines/skills/`. A sync script installs them into `.pi/skills/` and writes a checksum manifest so drift is detectable; the `.pi/skills/` copies are generated artifacts that must never be edited directly. The `pva-executive-producer` skill remains in `pi-video-agent` because it documents that package's own commands and tools. This eliminates the three divergent copies that previously contradicted each other (including the `final.mp4` versus `output.mp4` naming conflict).
