// One file, one lock (#239, #251).
// Kept alongside file-locks.mjs so TypeScript consumers get the same contract.

/** Run `work` once no change asked before it holds one of `keys` or a folder of one; release them however it ends. Throws FilesBusyError when they do not come free in `waitMs` (a lease and 5 seconds by default), or `signal` stops the wait. */
export declare function withFileLocks<T>(keys: readonly string[], work: () => Promise<T>, options?: { waitMs?: number; signal?: AbortSignal }): Promise<T>;
/** How many changes hold or wait for a lock now: none once every request has ended. */
export declare function fileLocksAsked(): number;
/** Whether a change asked in this process holds or waits for `key`, or for a folder of it or a file in it. */
export declare function fileLockAsked(key: string): boolean;

/** The folder of the library's lock files, at its root. */
export declare const LIBRARY_LOCKS_DIR: ".locks";
/** A file, or a folder of it, is held by another process and did not come free, or was taken by one while it was held here: nothing was changed. */
export declare class FilesBusyError extends Error {
  constructor(message?: string);
  readonly code: "FILE_BUSY";
}
/** What a change holds while it is made. */
export interface HeldLocks {
  /** Throws FilesBusyError when the locks are no longer held, by the lock files or by this process's own clock: asked just before what changes a file. With `key`, only that lock's file is read. */
  check(key?: string): Promise<void>;
  /** The same of the lock of one key, with nothing of this process's between it and what is done next: for a line appended at once. */
  checkNow(key?: string): void;
  /** Whether the locks are no longer held. */
  lost(key?: string): Promise<boolean>;
}
export interface LibraryLockOptions {
  /** How long to wait for a lock another change holds, of this process or another; a lease and 5 seconds by default. */
  waitMs?: number;
  /** Stops the wait, never what is done once the locks are held. */
  signal?: AbortSignal;
  /** How long a lock holds from when it was taken or last renewed; every process of a library has the default, and only a test another. */
  ttlMs?: number;
  /** The wall clock, which the lock files are compared by; a test's to give. */
  now?: () => number;
  /** This process's own clock, which never jumps; a test's to give. */
  monotonic?: () => number;
}
/** Run `work` as the only change, in any process of this machine, of the files `keys` name in the library at `root`; throws FilesBusyError when one does not come free in `waitMs`, and when `work` meets a system's error after its locks were lost. */
export declare function withLibraryLocks<T>(root: string, keys: readonly string[], work: (held: HeldLocks) => Promise<T>, options?: LibraryLockOptions): Promise<T>;
/** Run `work` while `name` is held against every process of the machine; a second holder gets `taken`'s error at once. No lock on a file: nobody waits for it, so it can be held while a provider or a program works. `held` renews it, and says whether it is held still: after a stop of the process it may not be. `freedWhenGone`: free as soon as its process is surely gone, and not when its lease ends; never for what is paid for. */
export declare function withNameHeld<T>(root: string, name: string, work: (held: () => Promise<boolean>) => Promise<T>, taken: () => Error, options?: { freedWhenGone?: boolean }): Promise<T>;

/** Whether a name is held now, by any process of the machine (`withNameHeld`). Only read. */
export declare function isNameHeld(root: string, name: string, now?: () => number, options?: { freedWhenGone?: boolean }): Promise<boolean>;
