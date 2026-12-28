// Type declarations for what a client sends to a unit's cut, and what it answers (ADR-0063).
// The documents' types are generated from the schema into bindings/ts/film-cut.ts.

export type FilmCutAnswer = "CutAnswer" | "CutAssembled" | "CutCheck" | "CutRenderStarted" | "RenderStopping" | "CutRendering";
export type FilmCutDefinition = "CutAssemble" | "CutStepBack" | "CutRevisionExpected" | "CutHistory" | FilmCutAnswer;

/** The body a route takes, by the definition of film-cut.schema.json that describes it. */
export declare const FILM_CUT_BODIES: Readonly<{
  "POST /api/films/:film/units/:scene/:shot/cut/assemble": "CutAssemble";
  "POST /api/films/:film/units/:scene/:shot/cut/undo": "CutStepBack";
  "POST /api/films/:film/units/:scene/:shot/cut/redo": "CutStepBack";
}>;

/** Each route's answer, by its definition (#190). */
export declare const FILM_CUT_ROUTES: Readonly<{
  "GET /api/films/:film/units/:scene/:shot/cut": "CutAnswer";
  "PUT /api/films/:film/units/:scene/:shot/cut": "CutAnswer";
  "POST /api/films/:film/units/:scene/:shot/cut/accept": "CutAnswer";
  "POST /api/films/:film/units/:scene/:shot/cut/undo": "CutAnswer";
  "POST /api/films/:film/units/:scene/:shot/cut/redo": "CutAnswer";
  "POST /api/films/:film/units/:scene/:shot/cut/assemble": "CutAssembled";
  "GET /api/films/:film/units/:scene/:shot/cut/check": "CutCheck";
  "POST /api/films/:film/units/:scene/:shot/cut/render": "CutRenderStarted";
  "DELETE /api/films/:film/render": "RenderStopping";
}>;

/** The body a route of an episode's cut takes: a film's (ADR-0116). */
export declare const EPISODE_CUT_BODIES: Readonly<{
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/assemble": "CutAssemble";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/undo": "CutStepBack";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/redo": "CutStepBack";
}>;

/** Each route of an episode's cut, by its answer's definition. */
export declare const EPISODE_CUT_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/cut": "CutAnswer";
  "PUT /api/channels/:channel/series/:series/episodes/:episode/cut": "CutAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/accept": "CutAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/undo": "CutAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/redo": "CutAnswer";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/assemble": "CutAssembled";
  "GET /api/channels/:channel/series/:series/episodes/:episode/cut/check": "CutCheck";
  "POST /api/channels/:channel/series/:series/episodes/:episode/cut/render": "CutRenderStarted";
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/cut/render": "RenderStopping";
  "GET /api/channels/:channel/series/:series/episodes/:episode/cut/render": "CutRendering";
}>;

/** The definitions that are a route's whole answer. */
export declare const FILM_CUT_ANSWERS: readonly FilmCutAnswer[];

/** Every definition a document can be held to: the bodies, the revision a writer names, and the answers. */
export declare const FILM_CUT_DEFINITIONS: readonly FilmCutDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateFilmCut(definition: FilmCutDefinition, doc: unknown): { code: string; path: string; message: string }[];
