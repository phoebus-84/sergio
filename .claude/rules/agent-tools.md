---
paths:
  - "studio/agent/src/**"
  - "studio/agent/extensions/**"
  - "studio/agent/mcp/**"
---

# The agent's tools

- A tool is written once, against Pi's extension API, and registered in
  `studio/agent/extensions/index.ts`. Claude Code and Codex reach it through
  the MCP server (`studio/agent/mcp/`), which hosts the registration unchanged;
  never add a harness-specific copy.
- A new tool that needs only services `@av/integration` already names goes
  in `integrations/<id>/` instead (ADR-0074): it imports no file of
  `studio/agent/src/`, and `npm run integrations:generate` registers it. Its
  name comes from its description, so it is added to no list by hand.
- `execute` throws on failure rather than returning `isError`.
- A tool that is added or renamed is also added to the expected list in
  `studio/agent/tests/extension.test.ts` and to "Tools the agent can call" in
  `docs/running.md`; a tool that only reads may go in `READ_ONLY_TOOLS` in
  `studio/agent/cli/init.mjs`.
- What every harness tells the producer is `src/producer-brief.ts`; keep it
  short.
