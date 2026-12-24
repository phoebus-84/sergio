// Type declarations for what the gateway answers about a unit's stages (ADR-0063, #195).
// The answers' types are generated from the schema into bindings/ts/production-answers.ts.

export type ProductionDefinition =
  | "StatusAnswer" | "OutcomeAnswer" | "TakesAnswer" | "ProductionRefusal"
  | "StageStatusReport" | "StageOutcome" | "StageTakesReport" | "ExecutionError" | "SpecHold";

/** Each route's answer, by the definition of production-answers.schema.json that describes it. */
export declare const PRODUCTION_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/status": "StatusAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/claim": "OutcomeAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/complete": "OutcomeAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/approve": "OutcomeAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/reject": "OutcomeAnswer";
  "GET /api/channels/:channel/series/:series/episodes/:episode/takes": "TakesAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/stages/:stage/select": "OutcomeAnswer";
}>;

/** The definitions that are a route's whole answer: each route's, and how each refuses. */
export declare const PRODUCTION_ANSWERS: readonly ProductionDefinition[];

/** Every definition a document can be held to. */
export declare const PRODUCTION_DEFINITIONS: readonly ProductionDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateProductionAnswer(definition: ProductionDefinition, doc: unknown): { code: string; path: string; message: string }[];
