// Type declarations for footage-answers.mjs. The documents' types are generated from
// the schema into bindings/ts/footage-answers.ts.

export type FootageDefinition = "FootageLog" | "FootageIngested" | "FootageClip" | "FootageIngest" | "FootageNote";

/** Each route's answer, by the definition of footage-answers.schema.json that describes it. */
export declare const FOOTAGE_ROUTES: Readonly<{
  "GET /api/films/:film/footage": "FootageLog";
  "POST /api/films/:film/footage": "FootageIngested";
  "PATCH /api/films/:film/footage/:clip": "FootageClip";
  "GET /api/channels/:channel/series/:series/episodes/:episode/footage": "FootageLog";
  "POST /api/channels/:channel/series/:series/episodes/:episode/footage": "FootageIngested";
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/footage/:clip": "FootageClip";
}>;

/** The body a route takes. */
export declare const FOOTAGE_BODIES: Readonly<{
  "POST /api/channels/:channel/series/:series/episodes/:episode/footage": "FootageIngest";
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/footage/:clip": "FootageNote";
}>;

/** Every definition a document can be held to. */
export declare const FOOTAGE_DEFINITIONS: readonly FootageDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateFootage(definition: FootageDefinition, doc: unknown): { code: string; path: string; message: string }[];
