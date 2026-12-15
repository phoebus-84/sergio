// Type declarations for what a client sends to a unit's cut (ADR-0063).
// The documents' types are generated from the schema into bindings/ts/film-cut.ts.

export type FilmCutDefinition = "CutAssemble" | "CutRevisionExpected";

/** The body a route takes, by the definition of film-cut.schema.json that describes it. */
export declare const FILM_CUT_BODIES: Readonly<{
  "POST /api/films/:film/units/:scene/:shot/cut/assemble": "CutAssemble";
}>;

/** Every definition a document can be held to: the bodies, and the revision a writer names. */
export declare const FILM_CUT_DEFINITIONS: readonly FilmCutDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateFilmCut(definition: FilmCutDefinition, doc: unknown): { code: string; path: string; message: string }[];
