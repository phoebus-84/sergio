// Type declarations for channel sources and source pins (avg-7zp.5, ADR-0035).
// Self-contained so runtime packages (NodeNext, no .ts imports) can use them;
// they mirror schemas/v1alpha1/source-pin.schema.json, whose generated binding
// is bindings/ts/source-pin.ts.

export declare const PINS_DIR: "source/pins";

export type SourceRef =
  | { kind: "channel-source"; name: string }
  | { kind: "episode"; series: string; episode: string }
  | { kind: "style"; series?: string };

export interface InventoryEntry {
  hash: string;
  size: number;
  mtimeMs: number;
}

export interface SourcePin {
  apiVersion: "studio.video/v1alpha1";
  kind: "SourcePin";
  id: string;
  source: SourceRef;
  paths?: string[];
  usedBy: string[];
  pinnedAt: string;
  files: Record<string, InventoryEntry>;
}

export interface SourcePinProblem {
  code: "schema";
  message: string;
  path: string;
}

export type PinChange = { path: string; change: "modified" | "added" | "removed" };

export declare function validateSourcePin(doc: unknown): SourcePinProblem[];
export declare function sourceDir(root: string, channel: string, source: SourceRef): string;
/** The link a source is, or is in, by its path in its channel; null for a folder of the channel's own, and for a style. */
export declare function sourceLink(root: string, channel: string, source: SourceRef): string | null;
/** Why a source that is a link is not used. */
export declare function linkedSource(link: string): string;
/** `validateSourcePin`, of a pin of any size, without holding the process for it. */
export declare function checkSourcePin(doc: unknown): Promise<SourcePinProblem[]>;
export declare function hashFile(file: string): Promise<string>;
/** Source-relative POSIX path → entry, sorted. Throws on a symlink. */
export declare function inventory(
  dir: string,
  paths?: string[],
  options?: { hash?: (file: string) => Promise<string> },
): Promise<Record<string, InventoryEntry>>;
/** The state a source is in now, from its files' paths, sizes and times; no file is read. */
export declare function sourceState(dir: string): Promise<{ hash: string; files: number; bytes: number }>;
/** Only files whose size or mtime moved are hashed. */
export declare function verifyPin(
  pin: SourcePin,
  dir: string,
  options?: { hash?: (file: string) => Promise<string> },
): Promise<{ changed: PinChange[] }>;
/** `sourceState` and `verifyPin`, in one look. */
export declare function lookAtPin(
  pin: SourcePin,
  dir: string,
  options?: { hash?: (file: string) => Promise<string> },
): Promise<{ state: { hash: string; files: number; bytes: number }; changed: PinChange[] }>;
export declare function describeChanges(changed: PinChange[], limit?: number): string;
