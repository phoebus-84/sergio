# Sergio gateway

Trusted local backend connecting browser clients, the agent (Pi RPC, Claude through the Claude Agent SDK, or Codex through `codex app-server`), and filesystem production state.

## Owns

Pi RPC process lifecycle, strict JSONL framing, session-to-episode association, contextual prompt/steer/follow-up routing over Pi's own RPC, refusal of an extension's dialogs (nobody is there to answer them), workspace read APIs, revision-safe edits, review threads, file watching, projections, authentication, and WebSocket/SSE delivery.

Which agent runs each episode's session is `AVG_AGENT_BACKEND`: `pi` (the default, `src/rpc/process-manager.ts`), `claude` (`src/rpc/claude-manager.ts`, the same production tools over the agent's MCP server) or `codex` (`src/rpc/codex-manager.ts`, the same MCP server given to `codex app-server`, ADR-0076). All three implement `AgentSessionManager`.

## Boundary

The gateway does not make creative decisions and does not replace the pipeline runtime. The browser never receives Pi credentials, provider secrets, or unrestricted filesystem access.

## Plan

Work is tracked once, for the whole repository, at its root; this module keeps no plan of its own.
