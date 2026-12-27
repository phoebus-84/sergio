// Type declarations for episode-sections.mjs. The document's types are generated from
// the schema into bindings/ts/episode-sections.ts.

export type EpisodeSectionsDefinition = "EpisodeSections";

/** Each route's answer, by the definition of episode-sections.schema.json that describes it. */
export declare const EPISODE_SECTIONS_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/sections": "EpisodeSections";
}>;

/** Every definition a document can be held to. */
export declare const EPISODE_SECTIONS_DEFINITIONS: readonly EpisodeSectionsDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateEpisodeSections(definition: EpisodeSectionsDefinition, doc: unknown): { code: string; path: string; message: string }[];
