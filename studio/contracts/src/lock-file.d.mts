// A lock two processes can both see: a file made with `wx`.
// Kept alongside lock-file.mjs so TypeScript consumers get the same contract.

export interface LockFile { file: string; token: string; resource: string }
/** What a lock's file says; `token` null and `until` NaN when it cannot be read, with `at`, which file it is. */
export interface HeldLock { token: string | null; resource: string | null; until: number; at?: { dev: number; ino: number; mtimeMs: number; ctimeMs: number } }

/** How long a lock holds from when it was taken, or last renewed. */
export declare const LOCK_TTL_MS: number;
/** What a lock's file says: null when there is none. */
export declare function readLock(file: string): Promise<HeldLock | null>;
/** The same at once: null too when it cannot be read. */
export declare function readLockNow(file: string): HeldLock | null;
/** Take the lock if it is free; null when its file is there. */
export declare function takeLock(file: string, resource: string, now?: () => number, ttlMs?: number): Promise<LockFile | null>;
/** Hold a lock for longer: false when it is no longer ours; throws when the system refuses the write. */
export declare function renewLock(lock: LockFile, now?: () => number, ttlMs?: number): Promise<boolean>;
/** Give a lock back; one that lapsed and was taken by another is left to them. */
export declare function releaseLock(lock: LockFile): Promise<void>;
/** Remove a lock whose holder let it lapse, unless another waiter does, or has taken it since. */
export declare function reclaimLock(file: string, lapsed: HeldLock, ttlMs?: number): Promise<void>;
