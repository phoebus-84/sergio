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
/** A descriptor of a regular file, opened at once and to read; whoever asks closes it. */
export declare function openRegularFileSync(file: string, options?: RegularFileOptions): number;
/** `copyFileSync` of a regular file alone. */
export declare function copyRegularFileSync(from: string, to: string, mode?: number): void;
/** Why a file was not read, in words that name no place of the machine. */
export declare function whyNotRead(error: unknown): string;
