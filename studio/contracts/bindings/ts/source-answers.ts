/**
 * TypeScript bindings generated from source-answers.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/source-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { ChannelSource, EpisodeSource, SourceRef, RelativePath } from "./source-pin.js";

export type SourceState = string;

export interface SourceListed {
  name: string;
  title: string | null;
  status: "draft" | "ready" | null;
  /** The channel skill that makes it. */
  procedure: string | null;
  /** Why it cannot be used as it is: no README, no status, files that cannot be read. */
  problem?: string;
  hash: SourceState | null;
  files: number;
  bytes: number;
}

export interface ChannelSources {
  channel: string;
  sources: SourceListed[];
}

export interface PinChange {
  path: string;
  change: "modified" | "added" | "removed";
}

export interface UnitPin {
  id: string;
  hash: string | null;
  source: SourceRef | null;
  /** What of the source is pinned; absent when all of it is. */
  paths?: string[];
  /** The stages that read it. */
  usedBy: string[];
  pinnedAt: string | null;
  /** How many files were pinned. */
  files: number;
  bytes: number;
  sourceHash: SourceState | null;
  /** Whether the source changed since it was pinned: `changed` says how, and the stages that read it are stale until the pin is renewed and they run again. */
  moved: boolean;
  changed: PinChange[];
  /** Why it cannot be held to its source: a pin that cannot be read, a source that is not there. */
  problem?: string;
}

export interface UnitPins {
  unit: string;
  pins: UnitPin[];
}

export interface PinMake {
  source: ChannelSource | EpisodeSource;
  /** The stages of the unit's pipeline that read it. */
  usedBy: string[];
  paths?: RelativePath[];
  /** The source's `hash` as it was shown: refused `source-changed` when it has moved since, before or while it is pinned. */
  expectedSource?: SourceState;
}

export interface PinMade {
  pin: UnitPin;
}

export interface PinRenew {
  /** The pin's `hash` as it was shown: refused `pin-changed` when it is another. */
  expectedHash?: string;
  /** The pin's `sourceHash` as it was shown, the state being accepted: refused `source-changed` when it has moved since. */
  expectedSource?: SourceState;
}

export interface PinRenewed {
  pin: UnitPin;
  changed: PinChange[];
  /** The stages to be done again. */
  affected: string[];
}

export interface PinRemoveQuery {
  /** The pin's `hash` as it was shown: refused `pin-changed` when it is another. */
  expectedHash?: string;
}

export interface PinRemoved {
  id: string;
  /** The stages to be done again. */
  affected: string[];
}
