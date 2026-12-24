/**
 * TypeScript bindings generated from archives.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/archives.schema.json
 * Auto-generated — do not edit directly.
 */

import type { ToolName } from "./tool-runs.js";
import type { GatewayError } from "./gateway-error.js";

export type ArchiveMedium = "image" | "video" | "audio" | "animation" | "font";

export type ArchiveId = string;

export interface ArchiveSearchField {
  /** What it is: `words`, anything; `place`, a place's name or its `lat,lng`; the rest, of the film a still is of. */
  by: "words" | "place" | "title" | "director" | "cinematographer" | "year" | "genre";
  /** The parameter of the search's tool that takes it. */
  param: string;
  /** The only ones it takes, when it has a list of its own. Absent when any is taken. */
  values?: string[];
}

export interface Archive {
  id: ArchiveId;
  /** Its name, for a person. */
  name: string;
  /** Where a person looks at it. */
  site: string;
  /** What it finds is for: `material`, media that may become part of a production, each by its licence and the channel's policy; `reference-only`, stills of films, to look at and never material of a cut (ADR-0095). */
  use: "material" | "reference-only";
  /** The kinds of media it has. */
  media: ArchiveMedium[];
  /** Null when it needs none. */
  key: {
    /** Its name in the environment, as `GET /api/keys` lists it. */
    name: string;
    /** Whether a search made now would have it. Never whether the provider takes it. */
    set: boolean;
  } | null;
  /** Whether a search made now would ask it. */
  ready: boolean;
  /** Why it would not, in a sentence. Absent when it would. */
  why?: string;
  /** The kinds of licence its items can have, as `archiveMedia.licences` of a channel's settings names them: `public-domain`, `CC0`, `CC-BY`…, `provider:<name>` for one's own. Empty for one whose pictures are nobody's to license here (`reference-only`). */
  licences: string[];
  /** Whether each item says its own, so that one may be `unknown`, which is never fetched. False when all have the one there is. */
  licencePerItem: boolean;
  /** Whether its results come with a small picture (`preview`). */
  previews: boolean;
  /** How it is searched. */
  search: {
    tool: ToolName;
    by: ArchiveSearchField[];
  };
}

export interface ArchiveList {
  archives: Archive[];
}

export type PreviewAddress = string;

export interface ProviderSaid {
  provider: ArchiveId;
  message: string;
}

export interface MediaCandidate {
  provider: ArchiveId;
  /** As `pva_fetch_media` takes it. */
  id: string;
  mediaType: ArchiveMedium;
  title: string;
  /** The page a person opens to see it and its licence. */
  landingUrl: string;
  /** The original file; empty when only `pva_fetch_media` finds it. */
  fileUrl: string;
  /** The provider's own address of its small picture, or of its short sound. To show it, use `preview`. */
  previewUrl?: string;
  /** In place of `previewUrl`, one that a viewer cannot open: its server answers only who names itself. To show it, use `preview`. */
  clientPreviewUrl?: string;
  /** Its small picture, from the gateway, fetched when it is first asked for. Null when the provider gives none. Absent when the tool was not run through the gateway. */
  preview?: PreviewAddress | null;
  /** Its licence, and what the provider said of it. */
  licence: {
    id: string;
    attributionRequired: boolean;
    statement: string;
  };
  /** A credit line ready to print. */
  attribution: string;
  /** Whether the channel's policy lets it be fetched, as far as the search knows. */
  allowed: boolean;
  /** Why not, when not. */
  refusal?: string;
}

export interface MediaSearch {
  candidates: MediaCandidate[];
  /** How many were found and are not among the candidates, by why. Both 0 with `onlyAllowed: false`, which leaves none out. */
  leftOut: {
    /** The policy does not allow their licence, or it could not be read. */
    licence: number;
    /** Their licence is allowed, and they are smaller than the least the channel takes. */
    size: number;
  };
  /** The providers that failed: one failing leaves the others' results. */
  errors: ProviderSaid[];
  /** The policy they were held to. */
  policy: {
    allow: string[];
  };
}

export interface ReferenceStill {
  provider: ArchiveId;
  /** As `pva_save_reference_picture` takes it (`still`). */
  id: string;
  /** The film it is of, as far as the provider says. */
  film: {
    title: string;
    director?: string;
    cinematographer?: string;
    year?: number;
  };
  /** The page a person opens to see it. */
  pageUrl: string;
  /** The provider's own address of its small picture. To show it, use `preview`. */
  previewUrl?: string;
  /** Its small picture, from the gateway, fetched when it is first asked for. Null when the provider gives none. Absent when the tool was not run through the gateway. */
  preview?: PreviewAddress | null;
}

export interface ReferenceSearch {
  stills: ReferenceStill[];
  asked: {
    provider: ArchiveId;
    ignored: string[];
  }[];
  notAsked: {
    provider: ArchiveId;
    why: string;
  }[];
  /** What a provider says of its own answer. */
  said: ProviderSaid[];
  /** The providers that failed. */
  errors: ProviderSaid[];
}

export type PreviewErrorCode = "PREVIEW_NOT_KNOWN" | "PREVIEW_UNAVAILABLE" | "PREVIEW_HOST_REFUSED" | "PREVIEW_TOO_LARGE" | "PREVIEW_NOT_A_PICTURE" | "PREVIEW_DRAWING_UNAVAILABLE";

export type PreviewReason = "names-a-file" | "too-many-pixels" | "too-large-a-picture" | "too-deep" | "too-many-attributes" | "too-many-elements" | "entities" | "not-xml" | "too-much-memory" | "too-slow" | "too-busy" | "not-started" | "no-bound" | "not-drawn";

export type PreviewRefusal = GatewayError & {
  error?: PreviewErrorCode;
  /** `reason`, of one that is an SVG and was not drawn. Absent otherwise. */
  details?: {
    reason?: PreviewReason;
  };
};
