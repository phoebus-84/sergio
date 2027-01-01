// Type declarations for a regular file, read at once (regular-file.mjs).

/** A regular file longer than whoever reads it takes (`code`: FILE_TOO_LARGE). */
export declare class FileTooLarge extends Error {
  constructor(size: number, maxBytes: number);
  code: "FILE_TOO_LARGE";
}
/** The bytes of a regular file, opened without waiting: a pipe, a socket, a device or a folder throws (`code`: NOT_A_REGULAR_FILE), and a file longer than `maxBytes`, unread, FileTooLarge. */
export declare function readRegularFileSync(file: string, options?: { maxBytes?: number }): Buffer;
/** How much of a journal is read for an answer. */
export declare const JOURNAL_LONGEST: number;
/** Hand each line of a regular file to `line` until it answers true, and nothing after it is read; whether it did. Throws as readRegularFileSync does, and FileTooLarge where there is no answer in its first `maxBytes`. */
export declare function someLineSync(file: string, line: (text: string) => unknown, options?: { maxBytes?: number }): boolean;
