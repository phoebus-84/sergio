// Type declarations for a film's media found by meaning (ADR-0087).
// The answers' types are generated from the schema into bindings/ts/media-meaning.ts.

export type MeaningDefinition = "MediaIndexRefreshed" | "MediaFound" | "MediaPicked" | "MeaningRefusal";

/** Each tool's answer, by the definition of media-meaning.schema.json that describes it. */
export declare const MEANING_TOOLS: Readonly<{
  pva_index_media_meaning: "MediaIndexRefreshed";
  pva_find_by_meaning: "MediaFound";
  pva_find_similar_media: "MediaFound";
  pva_pick_different_media: "MediaPicked";
}>;

/** Every definition a document can be held to. */
export declare const MEANING_DEFINITIONS: readonly MeaningDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateMeaningAnswer(definition: MeaningDefinition, doc: unknown): { code: string; path: string; message: string }[];
