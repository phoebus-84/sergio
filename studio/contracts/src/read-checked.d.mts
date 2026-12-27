// Type declarations for a file read as the one that was checked (read-checked.mjs, #280).

export interface ReadCheckedOptions {
  /** The most it may hold: a longer one is refused, unread. */
  maxBytes?: number;
  /** For its tests. Run between the check and the open: where a test swaps a link in. */
  beforeOpen?: () => void | Promise<void>;
  /** For its tests. false: do as on a platform that cannot say where an open file is. */
  kernelPlace?: boolean;
}

/** The bytes of the file at `resolved`, a place a guard allowed in `root`: of the file that was opened, held to `root` then. Throws PathRefused when it is outside, and an Error when it is no regular file; neither waits on a pipe. */
export declare function readCheckedFile(root: string, resolved: string, options?: ReadCheckedOptions): Promise<Buffer>;

/** `readFileSync` of a regular file alone, for code that cannot wait: a pipe, a socket, a device or a folder throws (`code`: NOT_A_REGULAR_FILE), and is not waited on; one longer than `maxBytes` throws too, unread (`code`: FILE_TOO_LARGE). The path is trusted. */
export declare function readRegularFileSync(file: string, options?: { maxBytes?: number }): Buffer;

/**
 * The bytes of the file at `file`, really inside `root`, at once: opened first and judged by what was opened. Throws PathRefused
 * when it leads out, and an error of `code` LINK_TO_NOTHING, NOT_A_REGULAR_FILE or FILE_TOO_LARGE. `beforeOpen` and `kernelPlace`: as readCheckedFile's, for its tests.
 */
export declare function readCheckedFileSync(root: string, file: string, options?: { maxBytes?: number; beforeOpen?: () => void; kernelPlace?: boolean }): Buffer;
