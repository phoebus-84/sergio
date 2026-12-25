// The layout sheet drawn by nobody: a file for each still, and one of them all.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** @av/remotion-composer with its drawing of a sheet faked: for `vi.mock`. */
export async function withFakeSheet(importOriginal: () => Promise<unknown>) {
  const actual = await importOriginal() as typeof import("@av/remotion-composer");
  return {
    ...actual,
    renderLayoutSheet: async (options: { timeline: any; picks: { frame: number; label: string }[]; outDir: string; kits?: unknown }) => {
      mkdirSync(join(options.outDir, "frames"), { recursive: true });
      const frames = options.picks.map((p, index) => {
        const path = join(options.outDir, "frames", `${String(index).padStart(3, "0")}.jpg`);
        writeFileSync(path, `still ${p.frame}`);
        return { index, frame: p.frame, seconds: p.frame / options.timeline.fps, label: p.label, path, hash: sha256(`still ${p.frame}`) };
      });
      const path = join(options.outDir, "sheet.jpg");
      writeFileSync(path, "sheet");
      return { frames, sheet: { path, hash: sha256("sheet"), columns: 8, rows: 1, width: 2160, height: 1600 }, kits: actual.timelineKits(options.timeline, options.kits as never)! };
    },
  };
}
