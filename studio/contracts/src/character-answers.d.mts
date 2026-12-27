// Type declarations for characters, casts and places as a client reads them (ADR-NNNN).
// The answers' types are generated from the schema into bindings/ts/character-answers.ts.

export type CharacterAnswer = "CharacterList" | "CastRead" | "PlaceList";

/** Each route's answer, by the definition of character-answers.schema.json that describes it. */
export declare const CHARACTER_ROUTES: Readonly<{
  "GET {level}/characters": "CharacterList";
  "GET {level}/cast": "CastRead";
  "GET /api/films/:film/places": "PlaceList";
}>;

/** Every definition a document can be held to. */
export declare const CHARACTER_ANSWERS: readonly CharacterAnswer[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateCharacterAnswer(definition: CharacterAnswer, doc: unknown): { code: string; path: string; message: string }[];
