// Type declarations for how a unit's assets were made, each time (ADR-0105).
// The documents' types are generated from the schema into bindings/ts/generations.ts.

export type GenerationsDefinition = "Generations" | "GenerationChosen" | "StepUndone" | "StepFinished" | "StepDropped" | "GenerationsQuery" | "GenerationChoice" | "StepToUndo" | "StepToFinish" | "StepToDrop" | "GenerationsRefusal";

/** Each route's answer, by the definition of generations.schema.json that describes it. */
export declare const GENERATIONS_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/generations": "Generations";
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/choose": "GenerationChosen";
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/undo": "StepUndone";
  "POST /api/channels/:channel/series/:series/generations/undo": "StepUndone";
  "POST /api/channels/:channel/generations/undo": "StepUndone";
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/finish": "StepFinished";
  "POST /api/channels/:channel/series/:series/generations/finish": "StepFinished";
  "POST /api/channels/:channel/generations/finish": "StepFinished";
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/drop": "StepDropped";
  "POST /api/channels/:channel/series/:series/generations/drop": "StepDropped";
  "POST /api/channels/:channel/generations/drop": "StepDropped";
}>;

/** How many generations a page holds when the query does not say, and the most it may ask. */
export declare const GENERATIONS_PAGE_LIMIT: Readonly<{ default: number; max: number }>;

/** Every definition a document can be held to: the answers, what each route takes and the refusal. */
export declare const GENERATIONS_DEFINITIONS: readonly GenerationsDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateGenerations(definition: GenerationsDefinition, doc: unknown): { code: string; path: string; message: string }[];
