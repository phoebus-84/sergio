// ---------------------------------------------------------------------------
// What the plan says for an asset, where a plan says it asset by asset (ADR-0105)
// ---------------------------------------------------------------------------
// The plan stays what the pipeline reads, and an asset's prompt the text last
// sent, or prepared, for it: two files that may differ, and nothing here or in
// a run writes one from the other. This only reads, for a client to show that
// they do.
//
// Only what is written asset by asset can be told: a scene's `prompt` in
// `artifacts/art-direction.json`; a take's words in `takes.json`; a segment's
// caption in the narration's manifest, or its mastering report, which carries
// one (@studio/adapters reads the two in this order). A series' spec gives its
// narration whole and its pictures by their ids, and a shot's plan is prose.
// ---------------------------------------------------------------------------

import { posix } from "node:path";
import { promptsByScene } from "../workspace/scene-spine.js";
import type { UnitFiles } from "./unit-files.js";

export interface PlanText {
  path: string;
  text: string;
}

type Doc = Record<string, unknown>;
const doc = (value: unknown): Doc | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Doc : null);
const docs = (value: unknown): Doc[] => (Array.isArray(value) ? value.map(doc).filter((one) => one !== null) : []);

const ART_DIRECTION = "artifacts/art-direction.json";
const NARRATION = "artifacts/narration";
const TAKES = `${NARRATION}/takes.json`;

/** The words of each of a unit's takes, as they are spoken. */
async function takes(files: UnitFiles): Promise<Map<string, PlanText>> {
  return new Map(docs(doc(await files.json(TAKES))?.takes).flatMap(({ id, text, spokenText }) => {
    const words = spokenText ?? text;
    return typeof id === "string" && typeof words === "string" ? [[id, { path: TAKES, text: words }] as const] : [];
  }));
}

/** The first caption of each segment of the narration. */
async function captions(files: UnitFiles): Promise<Map<string, PlanText>> {
  for (const name of ["narration-manifest.json", "mastering-report.json"]) {
    const path = `${NARRATION}/${name}`;
    const parsed = doc(await files.json(path));
    const manifest = doc(parsed?.manifest) ?? parsed;
    if (docs(manifest?.entries).length === 0) continue;
    const found = new Map<string, PlanText>();
    for (const cue of docs(manifest!.captions)) {
      const id = cue.segmentId ?? cue.segment_id;
      if (typeof id === "string" && typeof cue.text === "string" && cue.text !== "" && !found.has(id)) found.set(id, { path, text: cue.text });
    }
    return found;
  }
  return new Map();
}

/** What the unit's plans say for each of these assets; one they do not name is not there. */
export async function planTexts(files: UnitFiles, assets: readonly string[]): Promise<Map<string, PlanText>> {
  const found = new Map<string, PlanText>();
  const under = (folder: string) => assets.filter((asset) => posix.dirname(asset) === folder);
  const pictures = under("assets/images");
  if (pictures.length > 0) {
    const prompts = promptsByScene(await files.json(ART_DIRECTION));
    for (const asset of pictures) {
      const text = prompts.get(posix.basename(asset));
      if (text !== undefined) found.set(asset, { path: ART_DIRECTION, text });
    }
  }
  const lines = under(NARRATION);
  if (lines.length > 0) {
    const [spoken, shown] = [await takes(files), await captions(files)];
    for (const asset of lines) {
      const text = spoken.get(posix.basename(asset)) ?? shown.get(posix.basename(asset));
      if (text) found.set(asset, text);
    }
  }
  return found;
}
