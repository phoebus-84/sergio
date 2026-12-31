// Type declarations for the places of a series and of a channel as a client reads them (ADR-0133).
// The answers' types are generated from the schema into bindings/ts/place-answers.ts.

export type PlaceAnswer = "LevelPlaces" | "PlaceChanged" | "PlaceCreation" | "PlaceChange" | "PlaceRefusal";

/** Each route's answer, by the definition of place-answers.schema.json that describes it. */
export declare const PLACE_ROUTES: Readonly<{
  "GET {level}/places": "LevelPlaces";
  "POST {level}/places": "PlaceChanged";
  "PATCH {level}/places/:place": "PlaceChanged";
}>;

/** What each route that changes a place takes in its body, by its definition. */
export declare const PLACE_REQUESTS: Readonly<{
  "POST {level}/places": "PlaceCreation";
  "PATCH {level}/places/:place": "PlaceChange";
}>;

/** How each of them refuses, by its definition. */
export declare const PLACE_REFUSALS: Readonly<{
  "GET {level}/places": "PlaceRefusal";
  "POST {level}/places": "PlaceRefusal";
  "PATCH {level}/places/:place": "PlaceRefusal";
}>;

/** Every definition a document can be held to. */
export declare const PLACE_ANSWERS: readonly PlaceAnswer[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validatePlaceAnswer(definition: PlaceAnswer, doc: unknown): { code: string; path: string; message: string }[];
