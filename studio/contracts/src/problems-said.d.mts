// Type declarations for how much is said of what is wrong with a document (problems-said.mjs).

export declare const PROBLEMS_SAID: Readonly<{ each: number; most: number; bytes: number; message: number; path: number }>;
/** `text` up to `bytes` of UTF-8, else its start and an ellipsis within them. */
export declare function clipped(text: string, bytes: number): string;
/** `text` on one line, its control characters written as their escapes, up to `bytes`. */
export declare function oneLine(text: string, bytes: number): string;
/** Keeps the first few problems pushed, short, and counts the others. */
export declare class FewProblems<P extends { message: string; path?: string } = { code: string; path: string; message: string }> {
  problems: P[];
  left: number;
  push(problem: P): void;
}
/** The problems of one record as an answer says them; `left`: how many more there are. */
export declare function recordProblems<P extends { message: string; path?: string }>(all: readonly P[], left?: number): { problems: P[]; left: number };
/** Problems in one sentence, with how many more there are. */
export declare function inWords(problems: readonly { path: string; message: string }[], left?: number): string;
