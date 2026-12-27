/** What a file is: null when none is there. */
export interface Seen {
  state: { size: number; ino: string; mtime: string; ctime: string } | { link: string; ctime: string } | null;
  /** The bytes of a small text; null for any other. */
  bytes: Buffer | null;
}

/** A file a request wrote: what it was just before, what it is just after; one of them alone for the start and the end of one that takes a while to make. */
export interface Written {
  /** Its whole path. */
  file: string;
  before?: Seen;
  after?: Seen;
  /** When, by Date.now(). */
  at: number;
}

export interface WriteLedger {
  /** Who the request is made for. */
  origin?: "human" | "agent" | undefined;
  /** Whether a turn is open over a file: asked at once, before each write. */
  open(file: string): boolean;
  /** Whether a file is a small text, whose bytes are kept. */
  text(file: string, size: number): boolean;
  add(entry: Written): void;
}

/** Run `work`, and all it starts, with `ledger` told of what it writes. */
export declare function withLedger<T>(ledger: WriteLedger, work: () => T): T;

/** Write, replace or remove `files` by `work`, which does it at once. Outside a ledger, `work` alone. */
export declare function reportWrite<T>(files: string | readonly string[], work: () => T): T;

/** Make `files` by `work`, which takes a while; reported once it has. Outside a ledger, `work` alone. */
export declare function reportMaking<T>(files: string | readonly string[], work: () => Promise<T>, options?: {
  /** The files it made in a folder of its own among `files`, whose names its answer says. */
  made?: (answer: T) => string | readonly string[];
}): Promise<T>;

/** Who the request in progress is made for; undefined outside one that has a ledger. */
export declare function askedBy(): "human" | "agent" | undefined;

/** Whether a file is being made by a request that will report it. */
export declare function beingMade(file: string): boolean;
/** Run `work` with `keep` called, at once, with the files it is about to write, replace or remove, before each is: one that throws leaves them as they are. */
export declare function withKeeping<T>(keep: (files: readonly string[]) => void, work: () => T): T;
