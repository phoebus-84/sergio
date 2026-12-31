// Type declarations for characters, casts and places as a client reads them (ADR-0120).
// The answers' types are generated from the schema into bindings/ts/character-answers.ts.

export type CharacterAnswer = "CharacterList" | "CastRead" | "PlaceList" | "CastRoleChanged" | "CastRoleChange" | "CastRoleRemoval" | "CastRefusal"
  | "CharacterChanged" | "CharacterCreation" | "CharacterChange" | "CharacterCopy" | "CharacterRefusal";

/** Each route's answer, by the definition of character-answers.schema.json that describes it. */
export declare const CHARACTER_ROUTES: Readonly<{
  "GET {level}/characters": "CharacterList";
  "GET {level}/cast": "CastRead";
  "GET /api/films/:film/places": "PlaceList";
  "PUT {level}/cast/:role": "CastRoleChanged";
  "DELETE {level}/cast/:role": "CastRoleChanged";
  "POST {level}/characters": "CharacterChanged";
  "PATCH {level}/characters/:id": "CharacterChanged";
  "POST {level}/characters/:id/copy": "CharacterChanged";
}>;

/** What each route that changes a character or a cast takes, in its body or its query, by its definition. */
export declare const CHARACTER_REQUESTS: Readonly<{
  "PUT {level}/cast/:role": "CastRoleChange";
  "DELETE {level}/cast/:role": "CastRoleRemoval";
  "POST {level}/characters": "CharacterCreation";
  "PATCH {level}/characters/:id": "CharacterChange";
  "POST {level}/characters/:id/copy": "CharacterCopy";
}>;

/** How each of those refuses, by its definition. */
export declare const CHARACTER_REFUSALS: Readonly<{
  "PUT {level}/cast/:role": "CastRefusal";
  "DELETE {level}/cast/:role": "CastRefusal";
  "POST {level}/characters": "CharacterRefusal";
  "PATCH {level}/characters/:id": "CharacterRefusal";
  "POST {level}/characters/:id/copy": "CharacterRefusal";
}>;

/** Every definition a document can be held to. */
export declare const CHARACTER_ANSWERS: readonly CharacterAnswer[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateCharacterAnswer(definition: CharacterAnswer, doc: unknown): { code: string; path: string; message: string }[];
