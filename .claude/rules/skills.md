---
paths:
  - "skills/**"
  - "studio/agent/skills/**"
---

# Skills

- `skills/` (and `studio/agent/skills/`) are the source; every copy is made by
  `npm run compose`. Never edit `plugin/skills`, `.claude/skills`,
  `.agents/skills`.
- `skills/shared` and `skills/studio` are Sergio's; `skills/development` is
  the developer's and never reaches Sergio.
- Front matter is strict YAML with `name` (the file or directory name) and a
  `description` of at most 1024 characters. Quote a description that holds
  `: `: Pi drops a skill whose front matter does not parse, silently.
- A skill names no channel, series or episode (ADR-0044): what a channel wants
  lives in its library.
