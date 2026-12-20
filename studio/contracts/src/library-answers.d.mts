// Type declarations for the library as the gateway serves it (ADR-0063).
// The answers' types are generated from the schema into bindings/ts/library.ts.

export type LibraryAnswer = "ChannelList" | "SeriesList" | "EpisodeList" | "EpisodeDetailAnswer" | "FilmList" | "FilmTree" | "ReviewsWaiting" | "LibrarySignatures" | "ChannelCreated" | "SeriesCreated" | "LibraryRefusal" | "UnitCreationRefusal";

/** Each route's answer, by the definition of library-answers.schema.json that describes it. */
export declare const LIBRARY_ROUTES: Readonly<{
  "GET /api/channels": "ChannelList";
  "GET /api/channels/:channel/series": "SeriesList";
  "GET /api/channels/:channel/series/:series/episodes": "EpisodeList";
  "GET /api/channels/:channel/series/:series/episodes/:episode": "EpisodeDetailAnswer";
  "GET /api/films": "FilmList";
  "GET /api/films/:film/tree": "FilmTree";
  "GET /api/films/:film/reviews/waiting": "ReviewsWaiting";
  "POST /api/library/signatures": "LibrarySignatures";
  "POST /api/channels": "ChannelCreated";
  "POST /api/channels/:channel/series": "SeriesCreated";
}>;

/** The definitions that are a route's whole answer, how the listing and the detail refuse what is not there, and how making a channel or a series refuses. */
export declare const LIBRARY_ANSWERS: readonly LibraryAnswer[];

/** Problems of a route's answer, as `{code, path, message}`; none when it is the `answer` named. */
export declare function validateLibraryAnswer(answer: LibraryAnswer, doc: unknown): { code: string; path: string; message: string }[];
