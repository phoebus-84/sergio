/**
 * TypeScript bindings generated from image-provenance.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/image-provenance.schema.json
 * Auto-generated — do not edit directly.
 */

import type { ModelBinding } from "./model-profile.js";

export type Sha256 = string;

export type Path = string;

export interface Size {
  width: number;
  height: number;
}

export interface PictureFile {
  path: Path;
  sha256: Sha256;
}

export interface ReferenceLevel {
  level: "channel" | "series" | "episode" | "film" | "scene" | "shot";
  channel: string;
  series?: string;
  episode?: string;
}

export interface PictureSent {
  path: Path;
  sha256: Sha256;
  /** Which reference picture it is (ADR-0095), when it was named by its id, or is one kept as reference-only. Absent for any other picture. */
  reference?: {
    id: string;
    use: "reference-only" | "free";
    /** The level that has it. */
    at: ReferenceLevel;
    /** It was named by its id: `path` is then relative to `at`, not to the workspace. */
    byId?: true;
  };
}

export interface PictureCost {
  /** estimate: the profile's price, which is what the ledger settled, as the provider reported none. subscription: the operator's plan covers it, nothing is charged per picture. unpriced: nobody knows the model's price. */
  basis: "estimate" | "subscription" | "unpriced";
  /** Absent when unpriced. */
  amount?: number;
  currency?: string;
  /** Where the price comes from, as the ledger names it. */
  profile: string;
}

export interface PictureAsk {
  provider: string;
  model: string;
  prompt: string;
  aspectRatio?: string;
  seed?: number;
  referenceImagePaths?: Path[];
  referenceIds?: string[];
  outputWidth?: number;
  outputHeight?: number;
}

export interface ImageProvenance {
  apiVersion: "studio.video/v1alpha1";
  kind: "ImageProvenance";
  /** The tool that made it. */
  tool: string;
  /** As the tool's own provider input names it, so that it can be asked again: fal, openai-codex. */
  provider: string;
  /** The model asked; for openai-codex the routing model, as the plan does not name the one that draws. */
  model: string;
  /** Which kind of work was asked for, the model chosen for it and by which rule (ADR-0096). Absent in a record made before there were bindings. */
  binding?: ModelBinding;
  /** The prompt as sent. */
  prompt: string;
  /** What the provider says it drew instead, when it says. */
  revisedPrompt?: string;
  /** The shape asked of the provider. Absent when it takes none. */
  aspectRatio?: string;
  /** The seed the provider returned, else the one sent. Absent when neither is known. */
  seed?: number;
  /** The pictures it was made from, in the order sent. */
  references: PictureSent[];
  /** What else was sent, under the provider's own names. */
  request: Record<string, unknown>;
  /** Send these, with the unit and the sceneId, to make the picture again: correct the prompt here. The fields above say what happened, and may hold what the tool does not take back. */
  again: PictureAsk;
  providerRequestId?: string;
  /** The spend it was paid on: the reservation the journal closes with what it cost (ADR-0102). Absent when nothing was reserved, and in a record made before it was kept. */
  reserveId?: string;
  cost: PictureCost;
  /** The picture this record is of. */
  output: PictureFile;
  /** The picture's size in pixels, measured. Absent when it could not be read. */
  size?: Size;
  /** The picture as the provider returned it, when output is that one scaled and cropped to the size asked. */
  source?: PictureFile;
  completedAt: string;
}
