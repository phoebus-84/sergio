// How long finding by meaning holds the thread that asks, and how long it
// takes, in a channel that holds many files:
//   node --import tsx bench/meaning-stall.mts [files=1500]
// The files and their records are made for it and the model is a stand-in:
// what is measured is the reading, the ranking and the choosing.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerMeaningTools } from "../src/meaning-tools.js";

const files = Number(process.argv[2] ?? 1500);
const library = mkdtempSync(join(tmpdir(), "meaning-stall-"));
process.env.AVG_LIBRARY_ROOT = library;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const vector = () => Float32Array.from({ length: 768 }, () => Math.random() - 0.5);
try {
  for (let k = 0; k < files; k++) {
    const unit = join(library, "channel", "series", "one", "episodes", `e${k % 50}`);
    if (k < 50) for (const folder of ["assets/images", "artifacts/provenance"]) mkdirSync(join(unit, folder), { recursive: true });
    const evidence = JSON.stringify({ id: k });
    writeFileSync(join(unit, "assets/images", `p${k}.png`), `picture ${k}`);
    writeFileSync(join(unit, "artifacts/provenance", `${sha256(evidence)}.json`), evidence);
    writeFileSync(join(unit, "assets/images", `p${k}.source.json`), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "MediaProvenance",
      file: { path: `assets/images/p${k}.png`, hash: `sha256:${sha256(`picture ${k}`)}`, bytes: 9, mime: "image/png", width: 1920, height: 1080 },
      provider: { id: "commons", label: "Commons" }, item: { id: `${k}`, title: `A street in the rain, number ${k}`, creator: "Someone", landingUrl: "https://example.org/x", fileUrl: "https://example.org/x.png" },
      licence: { id: "CC0-1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/", attributionRequired: false, statement: "CC0" },
      attribution: `«A street in the rain, number ${k}» by Someone. CC0`, retrievedAt: "2026-01-02T03:04:05Z", evidence: { path: `artifacts/provenance/${sha256(evidence)}.json`, hash: `sha256:${sha256(evidence)}` },
    }));
  }
  const tools = new Map<string, any>();
  const embedder = { model: "stand-in", dimension: 768, pictures: async (some: readonly string[]) => some.map(vector), text: async (some: readonly string[]) => some.map(vector) };
  registerMeaningTools({ on: () => undefined, registerTool: (tool: { name: string }) => tools.set(tool.name, tool) } as never, { embedder: () => embedder });
  const unit = { channel: "channel", series: "one", episode: "e0" };
  const measured = async (what: string, tool: string, params: object, runs = 5): Promise<any> => {
    const took: number[] = [], stalls: number[] = [];
    let result: any;
    for (let run = 0; run < runs; run++) {
      let last = performance.now(), longest = 0;
      const look = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; };
      const beat = setInterval(look, 1);
      const start = performance.now();
      result = await tools.get(tool).execute("bench", { ...unit, ...params });
      took.push(performance.now() - start);
      await new Promise((on) => setTimeout(on, 5));
      clearInterval(beat);
      stalls.push(longest);
      if (result.isError) throw new Error(result.content[0].text);
    }
    const middle = (numbers: number[]) => numbers.sort((a, b) => a - b)[Math.floor(runs / 2)]!.toFixed(0);
    console.log(`${what}: ${middle(took)} ms, holding the thread ${middle(stalls)} ms at most (median of ${runs}; worst ${Math.max(...stalls).toFixed(0)})`);
    return result.details;
  };
  await measured(`index ${files} files`, "pva_index_media_meaning", {}, 1);
  await measured("index again, nothing changed", "pva_index_media_meaning", {}, 3);
  const { hits } = await measured("find", "pva_find_by_meaning", { description: "a street in the rain", limit: 50 });
  await measured("similar, 50", "pva_find_similar_media", { id: hits[0].media.id, limit: 50 });
  const ids = Array.from({ length: Math.min(500, files) }, (_, k) => `held:series/one/episodes/e${k % 50}/assets/images/p${k}.source.json`);
  await measured(`the 50 most different of ${ids.length}`, "pva_pick_different_media", { ids, keep: 50 });
  // Every file somewhere else: no picture is read again, every vector is copied.
  renameSync(join(library, "channel", "series", "one"), join(library, "channel", "series", "two"));
  unit.series = "two";
  await measured("index, every file moved", "pva_index_media_meaning", {}, 1);
} finally {
  rmSync(library, { recursive: true, force: true });
}
