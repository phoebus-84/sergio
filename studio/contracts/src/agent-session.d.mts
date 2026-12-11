// Type declarations for a unit's session with the agent (ADR-0064).
// The documents' types are generated from the schema into bindings/ts/agent-session.ts.

export type AgentSessionAnswer = "AgentSessionPage" | "AgentMessageAnswer" | "AgentStopAnswer";

export type AgentSessionDefinition = AgentSessionAnswer | "AgentMessage" | "AgentSessionQuery" | "AgentEntry" | "AgentSessionError";

export type AgentEntryKind = "person" | "turn-start" | "agent" | "tool" | "tool-end" | "turn-end";

/** Each route's answer, by the definition of agent-session.schema.json that describes it. */
export declare const AGENT_SESSION_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/agent/session": "AgentSessionPage";
  "POST /api/channels/:channel/series/:series/episodes/:episode/agent/messages": "AgentMessageAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/agent/stop": "AgentStopAnswer";
}>;

/** The body a route takes, by its definition. */
export declare const AGENT_SESSION_BODIES: Readonly<{
  "POST /api/channels/:channel/series/:series/episodes/:episode/agent/messages": "AgentMessage";
}>;

/** The definitions that are a route's whole answer. */
export declare const AGENT_SESSION_ANSWERS: readonly AgentSessionAnswer[];

/** Every definition a document can be held to. */
export declare const AGENT_SESSION_DEFINITIONS: readonly AgentSessionDefinition[];

/** The kinds of entry the record holds. */
export declare const AGENT_ENTRY_KINDS: readonly AgentEntryKind[];

/** How many entries a page holds: at least, at most, and when the query says nothing. */
export declare const PAGE_LIMIT: Readonly<{ least: number; most: number; default: number }>;

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateAgentSession(definition: AgentSessionDefinition, doc: unknown): { code: string; path: string; message: string }[];
