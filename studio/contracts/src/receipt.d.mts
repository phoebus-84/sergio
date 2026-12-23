export declare const SIGNED_FIELDS: readonly ["stageId", "decision", "origin", "binding", "at", "episode", "note", "reviewOf"];
export declare function canonicalJson(value: unknown): string;
/** What of a stage's definition its approval is of. */
export declare const PLAN_KEYS: readonly string[];
/** What of it no approval turns on. */
export declare const UNPLANNED_KEYS: readonly string[];
export declare function planHashOf(definition: object): string;
export declare function signReceipt<T extends object>(review: T, key: string): T & { signature: string };
export declare function verifyReceipt(review: object, key: string): boolean;
