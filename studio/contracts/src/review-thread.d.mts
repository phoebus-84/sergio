// Type declarations for review threads, as the gateway stores and serves them (ADR-0080).
// The documents' types are generated from the schema into bindings/ts/review-thread.ts.

export type ReviewThreadDefinition = "ReviewThreadList" | "ReviewThread" | "ReviewMessageAdded" | "ReviewMessage";

/** Each route's answer, by the definition of review-thread.schema.json that describes it. */
export declare const REVIEW_THREAD_ROUTES: Readonly<{
  "GET /api/channels/:channel/series/:series/episodes/:episode/reviews": "ReviewThreadList";
  "GET /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId": "ReviewThread";
  "POST /api/channels/:channel/series/:series/episodes/:episode/reviews": "ReviewThread";
  "POST /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages": "ReviewMessageAdded";
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages/:messageId": "ReviewThread";
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/resolve": "ReviewThread";
}>;

/** Every definition a document can be held to: the answers, a thread and a message. */
export declare const REVIEW_THREAD_DEFINITIONS: readonly ReviewThreadDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateReviewThread(definition: ReviewThreadDefinition, doc: unknown): { code: string; path: string; message: string }[];
