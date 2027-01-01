// Type declarations for what the gateway answers when a client reads a journal (ADR-0063, #228).
// The answers' types are generated from the schema into bindings/ts/journal-answers.ts.

export type JournalDefinition =
  | "UnitJournal" | "FilmJournal" | "JournalRefusal"
  | "JournalSetAside" | "JournalAsideRequest"
  | "JournalQuery" | "FilmJournalQuery" | "FilmJournalEntry" | "Undo";

/** Each route's answer, by the definition of journal-answers.schema.json that describes it. */
export declare const JOURNAL_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/journal": "UnitJournal";
  "GET /api/films/:film/journal": "FilmJournal";
  "POST /api/channels/:channel/series/:series/episodes/:episode/journal/aside": "JournalSetAside";
}>;

/** The query each route takes, by its definition. */
export declare const JOURNAL_QUERIES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/journal": "JournalQuery";
  "GET /api/films/:film/journal": "FilmJournalQuery";
}>;

/** The definitions that are a route's whole answer, and how both refuse. */
export declare const JOURNAL_ANSWERS: readonly JournalDefinition[];

/** Every definition a document can be held to. */
export declare const JOURNAL_DEFINITIONS: readonly JournalDefinition[];

/** How many events a page holds: at least, at most, and when the query says nothing. */
export declare const JOURNAL_PAGE_LIMIT: Readonly<{ least: number; most: number; default: number }>;

/** Whether a parsed line of a journal is an event this version reads: held by journal-event.schema.json. */
export declare function isJournalEvent(doc: unknown): boolean;

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateJournalAnswer(definition: JournalDefinition, doc: unknown): { code: string; path: string; message: string }[];
