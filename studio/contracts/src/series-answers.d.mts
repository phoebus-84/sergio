// Type declarations for a series and its episodes, as the gateway takes and answers them (ADR-0098).
// The documents' types are generated from the schema into bindings/ts/series-answers.ts.

export type SeriesDefinition =
  | "EpisodeCreated" | "EpisodeManifestAnswer" | "SeriesManifestAnswer" | "SeriesWaiting" | "SeriesJournal" | "ChannelJournal"
  | "EpisodeCreation" | "EpisodeManifestChange" | "SeriesManifestChange" | "SeriesWaitingQuery" | "SeriesJournalQuery" | "ChannelJournalQuery"
  | "EpisodeCreationRefusal" | "EpisodeManifestRefusal" | "SeriesManifestRefusal" | "SeriesRefusal"
  | "SheetApproval" | "SheetApprovalChange" | "SheetApprovalRefusal"
  | "WaitingStage";

/** Each route's answer, by the definition of series-answers.schema.json that describes it. */
export declare const SERIES_ROUTES: Readonly<Record<string, SeriesDefinition>>;

/** What each route takes, in its body or its query, by its definition. */
export declare const SERIES_REQUESTS: Readonly<Record<string, SeriesDefinition>>;

/** How each route refuses, by its definition. */
export declare const SERIES_REFUSALS: Readonly<Record<string, SeriesDefinition>>;

/** Every definition a document can be held to. */
export declare const SERIES_DEFINITIONS: readonly SeriesDefinition[];

/** How many stages a page of what waits holds when the query says nothing, and at most; and how many episodes one call reads at most. */
export declare const SERIES_WAITING_LIMITS: Readonly<{ default: number; most: number; episodes: number }>;

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateSeriesAnswer(definition: SeriesDefinition, doc: unknown): { code: string; path: string; message: string }[];
