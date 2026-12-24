// What ../src/archives.ts gives the gateway (ADR-0109), typed by hand: see archives.mjs.
import type { ArchiveList, PreviewReason } from "@studio/contracts/bindings/ts/archives.ts";

/** Every provider of media and of stills, as it declares itself, with whether its key is set. It asks none. */
export declare function listArchives(envFile?: string): Promise<ArchiveList>;

/** A small picture as a search's result named it. */
export interface NamedPreview { of: "media" | "stills"; provider: string; url: string }

/** What a refusal of `savePreview` says of itself. */
export interface PreviewErrorLike extends Error { readonly why: "unavailable" | "host-refused" | "too-large" | "not-a-picture" | "not-started"; readonly retryable: boolean; readonly reason?: PreviewReason }

/** Fetch it into `file` by its provider's own client, only from where the provider says, up to a size and a time. Rejects with a PreviewErrorLike, and leaves nothing. */
export declare function savePreview(preview: NamedPreview, options: { file: string; signal?: AbortSignal }): Promise<{ mime: string; width: number; height: number; bytes: number }>;
