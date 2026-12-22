// Type declarations for a tool run by the operator through the gateway (ADR-0085).
// The documents' types are generated from the schema into bindings/ts/tool-runs.ts.

export type ToolRunDefinition = "RunnableTools" | "ToolRunAnswer" | "ToolRuns" | "ToolRunRequest" | "ToolRunRefusal";

/** Each route's answer, by the definition of tool-runs.schema.json that describes it. */
export declare const TOOL_RUN_ROUTES: Readonly<{
  "GET /api/tools": "RunnableTools";
  "POST /api/channels/:channel/series/:series/episodes/:episode/tool-runs": "ToolRunAnswer";
  "GET /api/channels/:channel/series/:series/episodes/:episode/tool-runs": "ToolRuns";
  "GET /api/channels/:channel/series/:series/episodes/:episode/tool-runs/:run": "ToolRunAnswer";
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/tool-runs/:run": "ToolRunAnswer";
}>;

/** The body a route takes. */
export declare const TOOL_RUN_BODIES: Readonly<{
  "POST /api/channels/:channel/series/:series/episodes/:episode/tool-runs": "ToolRunRequest";
}>;

/** Every definition a document can be held to: the answers, the body and the refusal. */
export declare const TOOL_RUN_DEFINITIONS: readonly ToolRunDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateToolRuns(definition: ToolRunDefinition, doc: unknown): { code: string; path: string; message: string }[];
