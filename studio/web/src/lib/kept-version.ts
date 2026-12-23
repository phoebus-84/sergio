/** Why a saved version cannot be shown or restored: only its record is there. */

import type { RevisionMeta } from "./files-store.svelte.ts";

export function whyNotKept(version: Pick<RevisionMeta, "revision" | "droppedAt">): string {
  if (version.droppedAt) {
    const when = new Date(version.droppedAt);
    return `No longer kept: dropped to free space${Number.isNaN(when.getTime()) ? "" : ` on ${when.toLocaleDateString()}`}.`;
  }
  /* Recorded before large files were kept: the engine wrote its size for a revision. */
  if (version.revision.startsWith("size-")) return "Too large to keep a copy when it was saved: metadata only.";
  return "No longer kept: its copy is gone.";
}
