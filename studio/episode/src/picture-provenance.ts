// Generated pictures and their records (ADR-0086): is each picture still the
// one its <sceneId>.provenance.json describes? Apart from archive-media.ts on
// purpose: an archive file that is not the one fetched stops a render, because
// its licence no longer speaks of it. A picture changed by hand since it was
// generated is the person's right: it is said, and stops nothing.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_PROVENANCE_DIR, IMAGE_PROVENANCE_SUFFIX, validateImageProvenance, type ImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { mediaPath } from "./media-integrity.js";

/** Every picture's record of the workspace, checked. A picture with none is not counted, and is no problem. */
export function checkPictures(workspaceDir: string): { ok: boolean; pictures: number; problems: { path: string; message: string }[] } {
  const problems: { path: string; message: string }[] = [];
  let pictures = 0;
  const dir = join(workspaceDir, IMAGE_PROVENANCE_DIR);
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(IMAGE_PROVENANCE_SUFFIX)).sort() : [];
  for (const name of names) {
    const path = `${IMAGE_PROVENANCE_DIR}/${name}`;
    try {
      const record = JSON.parse(readFileSync(mediaPath(workspaceDir, path), "utf-8")) as ImageProvenance;
      const shape = validateImageProvenance(record);
      if (shape.length > 0) {
        problems.push({ path, message: shape.map((p) => `${p.path} ${p.message}`).join("; ") });
        continue;
      }
      pictures += 1;
      const picture = mediaPath(workspaceDir, record.output.path);
      if (!existsSync(picture)) problems.push({ path: record.output.path, message: `described by ${path}, but missing` });
      else if (createHash("sha256").update(readFileSync(picture)).digest("hex") !== record.output.sha256) {
        problems.push({ path: record.output.path, message: `changed since it was generated: ${path} describes another picture` });
      }
    } catch (error) {
      problems.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: problems.length === 0, pictures, problems };
}
