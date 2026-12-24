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
// caption in the narration manifest. A series' spec gives its narration whole
// and its pictures by their ids, and a shot's plan is prose.
// ---------------------------------------------------------------------------

import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { loadNarrationManifest } from "@studio/adapters";
import { promptsByScene } from "../workspace/scene-spine.js";

export interface PlanText {
  path: string;
  text: string;
}

const ART_DIRECTION = "artifacts/art-direction.json";
const NARRATION = "artifacts/narration";
const TAKES = `${NARRATION}/takes.json`;

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch {
    return null; // none, or none that can be read: the stage that reads it says so
  }
}

/** The words of each of a unit's takes, as they are spoken. */
async function takes(dir: string): Promise<Map<string, PlanText>> {
  const found = new Map<string, PlanText>();
  const doc = await readJson(join(dir, TAKES)) as { takes?: unknown } | null;
  for (const take of Array.isArray(doc?.takes) ? doc.takes as { id?: unknown; text?: unknown; spokenText?: unknown }[] : []) {
    const text = take?.spokenText ?? take?.text;
    if (typeof take?.id === "string" && typeof text === "string") found.set(take.id, { path: TAKES, text });
  }
  return found;
}

async function captions(dir: string): Promise<Map<string, PlanText>> {
  const manifest = await loadNarrationManifest(dir).catch(() => null);
  return new Map((manifest?.entries ?? []).flatMap(({ segmentId, text }) => (text ? [[segmentId, { path: `${NARRATION}/narration-manifest.json`, text }] as const] : [])));
}

/** What the plans of the unit at `dir` say for each of these assets; one they do not name is not there. */
export async function planTexts(dir: string, assets: readonly string[]): Promise<Map<string, PlanText>> {
  const found = new Map<string, PlanText>();
  const under = (folder: string) => assets.filter((asset) => posix.dirname(asset) === folder);
  const pictures = under("assets/images");
  if (pictures.length > 0) {
    const prompts = promptsByScene(await readJson(join(dir, ART_DIRECTION)));
    for (const asset of pictures) {
      const text = prompts.get(posix.basename(asset));
      if (text !== undefined) found.set(asset, { path: ART_DIRECTION, text });
    }
  }
  const lines = under(NARRATION);
  if (lines.length > 0) {
    const [said, shown] = [await takes(dir), await captions(dir)];
    for (const asset of lines) {
      const text = said.get(posix.basename(asset)) ?? shown.get(posix.basename(asset));
      if (text) found.set(asset, text);
    }
  }
  return found;
}
