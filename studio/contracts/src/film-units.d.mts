// Type declarations for a film's units, made and described through the gateway (ADR-0063).
// The answers' types are generated from the schema into bindings/ts/film-units.ts.

export type FilmUnitDefinition = "FilmCreated" | "SceneCreated" | "ShotCreated" | "UnitManifestAnswer" | "UnitControl" | "UnitManifestChange" | "UnitControlChange" | "FilmRefusal";

/** Each route's answer, by the definition of film-units.schema.json that describes it. */
export declare const FILM_UNIT_ROUTES: Readonly<{
  "POST /api/films": "FilmCreated";
  "POST /api/films/:film/scenes": "SceneCreated";
  "POST /api/films/:film/scenes/:scene/shots": "ShotCreated";
  "GET /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer";
  "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer";
  "GET /api/films/:film/units/:scene/:shot/control": "UnitControl";
  "PUT /api/films/:film/units/:scene/:shot/control": "UnitControl";
}>;

/** The body a route takes, by its definition (#194). */
export declare const FILM_UNIT_BODIES: Readonly<{
  "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestChange";
  "PUT /api/films/:film/units/:scene/:shot/control": "UnitControlChange";
}>;

/** The definitions that are a route's whole answer. */
export declare const FILM_UNIT_ANSWERS: readonly FilmUnitDefinition[];

/** Every definition a document can be held to: the answers, the bodies, and how the film routes refuse. */
export declare const FILM_UNIT_DEFINITIONS: readonly FilmUnitDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateFilmUnits(definition: FilmUnitDefinition, doc: unknown): { code: string; path: string; message: string }[];
