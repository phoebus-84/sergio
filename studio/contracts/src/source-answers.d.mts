// Type declarations for source-answers.mjs. The documents' types are generated from
// the schema into bindings/ts/source-answers.ts.

export type SourceDefinition = "ChannelSources" | "UnitPins" | "PinMade" | "PinRenewed" | "PinRemoved" | "PinMake" | "PinRenew" | "PinRemoveQuery";

/** Each route's answer, by the definition of source-answers.schema.json that describes it. */
export declare const SOURCE_ROUTES: Readonly<{
  "GET /api/channels/:channel/sources": "ChannelSources";
  "GET /api/channels/:channel/series/:series/episodes/:episode/pins": "UnitPins";
  "PUT /api/channels/:channel/series/:series/episodes/:episode/pins/:pin": "PinMade";
  "POST /api/channels/:channel/series/:series/episodes/:episode/pins/:pin/renew": "PinRenewed";
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/pins/:pin": "PinRemoved";
}>;

/** The body a route takes, or its query. */
export declare const SOURCE_BODIES: Readonly<{
  "PUT /api/channels/:channel/series/:series/episodes/:episode/pins/:pin": "PinMake";
  "POST /api/channels/:channel/series/:series/episodes/:episode/pins/:pin/renew": "PinRenew";
  "DELETE /api/channels/:channel/series/:series/episodes/:episode/pins/:pin": "PinRemoveQuery";
}>;

/** Every definition a document can be held to. */
export declare const SOURCE_DEFINITIONS: readonly SourceDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateSourceAnswer(definition: SourceDefinition, doc: unknown): { code: string; path: string; message: string }[];
