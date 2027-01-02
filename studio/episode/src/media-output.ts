// Publish new media without clobbering assets, sidecars or evidence. Rendering
// happens in a private directory on the destination filesystem. Failed jobs
// leave no final asset, so the same name can be retried.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ATTRIBUTIONS_FILE, EVIDENCE_DIR, PROVENANCE_SUFFIX, validateMediaProvenance, type MediaProvenance } from "@studio/contracts/src/media-provenance.mjs";
import { placeAsked, putFile, putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { orKept } from "./or-kept.js";
import { reportMaking } from "@studio/contracts/src/write-ledger.mjs";
import { writeAttributions } from "./archive-media.js";
import { assertMediaAllowed, assertMediaQuality, mediaHash, mediaPath, verifyMediaEvidence, type MediaRules } from "./media-integrity.js";
import { needHeldHash, needHeldSync } from "@studio/contracts/src/held-files.mjs";

export function newMediaName(name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw new Error("invalid asset name");
}
export async function publishMedia(workspace: string, folder: string, name: string, ext: string, rules: MediaRules,
  build: (file: string, scratch: string) => Promise<{ record: MediaProvenance; evidenceText: string }>) {
  newMediaName(name);
  const here = folderNow(workspace);
  const dir = mediaPath(workspace, folder);
  mkdirSync(dir, { recursive: true });
  const path = `${folder}/${name}${ext}`, recordPath = `${folder}/${name}${PROVENANCE_SUFFIX}`;
  // Refuse another extension of the same asset id too, on case-sensitive hosts.
  if (readdirSync(dir).some((f) => f.toLowerCase() === `${name}${PROVENANCE_SUFFIX}`.toLowerCase() || f.slice(0, f.lastIndexOf(".")).toLowerCase() === name.toLowerCase())) throw new Error(`${name} already exists`);
  const target = mediaPath(workspace, path), sidecar = mediaPath(workspace, recordPath);
  const scratch = mkdtempSync(join(dir, `.produce-${name}-`));
  const file = join(scratch, `media${ext}`);
  let published = false, recorded = false;
  try {
    // What is made aside is nobody's; what is given its name is reported as it is (ADR-0090).
    const { record, evidenceText } = await reportMaking(scratch, () => build(file, scratch));
    const problems = validateMediaProvenance(record);
    if (problems.length) throw new Error(`invalid produced provenance: ${problems[0]!.message}`);
    if (record.file.path !== path || `sha256:${await needHeldHash("media", file, path)}` !== record.file.hash) throw new Error("produced media does not match provenance");
    assertMediaAllowed(record.licence, rules); assertMediaQuality(record, rules);
    verifyMediaEvidence(record, evidenceText);
    const evidence = mediaPath(workspace, record.evidence.path);
    // Looked at now, not when the making began. Each is given its name only where nothing is.
    const recordText = `${JSON.stringify(record, null, 2)}\n`;
    await orKept(here, workspace, [{ path, temporary: file }, { path: recordPath, content: recordText }, { path: record.evidence.path, content: evidenceText }], () => {
      for (const each of [evidence, sidecar, target, mediaPath(workspace, ATTRIBUTIONS_FILE)]) placeAsked(each);
      if (existsSync(evidence)) {
        if (mediaHash(needHeldSync("record", evidence, record.evidence.path)) !== record.evidence.hash) throw new Error("existing evidence hash mismatch");
      } else {
        try { putFile(evidence, evidenceText, { fresh: true }); }
        catch (error) { if (!existsSync(evidence) || mediaHash(needHeldSync("record", evidence, record.evidence.path)) !== record.evidence.hash) throw error; }
      }
      try {
        putMade(file, target, { fresh: true }); published = true;
        putFile(sidecar, recordText, { fresh: true }); recorded = true;
        writeAttributions(workspace);
      } catch (error) {
        if (recorded) takeAway(sidecar);
        if (published) takeAway(target);
        throw error;
      }
    });
    return { path, recordPath, record };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export function producedRecord(file: string, path: string, source: Omit<MediaProvenance, "file" | "evidence" | "retrievedAt">,
  evidenceText: string, facts: Omit<MediaProvenance["file"], "path" | "hash" | "bytes">): MediaProvenance {
  const bytes = needHeldSync("media", file, path), hash = mediaHash(evidenceText);
  return { ...source, file: { path, hash: mediaHash(bytes), bytes: bytes.length, ...facts }, retrievedAt: new Date().toISOString(), evidence: { path: `${EVIDENCE_DIR}/${hash.slice(7)}.json`, hash } };
}
