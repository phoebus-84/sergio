// Type declarations for a regular file, read (regular-file.mjs).

import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";

/** A regular file longer than whoever reads it takes: none of it was read. */
export declare class FileTooLarge extends Error {
  constructor(size: number, maxBytes: number);
  readonly code: "FILE_TOO_LARGE";
}

export interface RegularFileOptions { maxBytes?: number }

/** `readFileSync` of a regular file alone: what is none throws (`code`: NOT_A_REGULAR_FILE) and is not waited on; one longer than `maxBytes` throws too, unread (`code`: FILE_TOO_LARGE). The path is trusted. */
export declare function readRegularFileSync(file: string, options?: RegularFileOptions): Buffer;
/** The same, for code that can wait: what the file held when it was opened, and no more. */
export declare function readRegularFile(file: string, options?: RegularFileOptions): Promise<Buffer>;
/** The same, held open: whoever asks closes the handle. */
export declare function openRegularFile(file: string, options?: RegularFileOptions): Promise<{ handle: FileHandle; stat: Stats }>;
/** Its sha256, in hex, a piece at a time. */
export declare function hashRegularFile(file: string, options?: RegularFileOptions & { signal?: AbortSignal }): Promise<string>;
/** A descriptor of a regular file, opened at once and to read; whoever asks closes it. */
export declare function openRegularFileSync(file: string, options?: RegularFileOptions): number;
/** What an open file holds of its first `size` bytes, at once. */
export declare function bytesOfSync(fd: number, size: number): Buffer;
/** `copyFileSync` of a regular file alone. */
export declare function copyRegularFileSync(from: string, to: string, mode?: number): void;
/** The same, for code that can wait. */
export declare function copyRegularFile(from: string, to: string, mode?: number): Promise<void>;
/** Why a file was not read, in words that name no place of the machine. */
export declare function whyNotRead(error: unknown): string;
/** How much of a journal is read for an answer: held-files.mjs says it. */
export { JOURNAL_LONGEST } from "./held-files.mjs";
/** Hand each line of a regular file to `line` until it answers true, and nothing after it is read; whether it did. Throws as readRegularFileSync does, and FileTooLarge where there is no answer in its first `maxBytes`. */
export declare function someLineSync(file: string, line: (text: string) => unknown, options?: { maxBytes?: number }): boolean;
