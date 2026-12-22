// ---------------------------------------------------------------------------
// pva_render_graphics: a still graphic for a unit (ADR-0074, step 1)
// ---------------------------------------------------------------------------
// Moved from studio/agent/src/capability-tools.ts. It works in a unit, and
// the unit's folder is all it needs of the studio.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Type, type Static } from "typebox";
import { defineIntegration, type UnitToolCall } from "@av/integration";

/** Its own parameters; the studio adds those that name the unit before them. */
const parameters = Type.Object({
  contentKind: Type.Union([
    Type.Literal("title-card"),
    Type.Literal("overlay"),
    Type.Literal("lower-third"),
    Type.Literal("end-card"),
  ], { description: "Type of graphic to render" }),
  text: Type.String({ description: "Text content" }),
  width: Type.Optional(Type.Number({ default: 1920 })),
  height: Type.Optional(Type.Number({ default: 1080 })),
});

export default defineIntegration({
  id: "graphics",
  version: "0.1.0",
  tools: [
    {
      name: "pva_render_graphics",
      label: "Render Graphics",
      description: "Render graphics content: title cards, lower thirds, diagrams, overlays.",
      unit: true,
      parameters,
      price: () => null,
      async execute(params: Static<typeof parameters>, call: UnitToolCall) {
        try {
          // For MVP, generate simple PNG via ffmpeg drawtext
          // The unit first: one that cannot be named fails here, before anything is drawn.
          void call.unit.dir;
          // The picture is guarded as a file of the unit right before ffmpeg writes it: a linked folder does not carry it out (#280).
          const outPath = await call.services.paths.inside(join("artifacts", "graphics", `${params.contentKind}.png`));
          mkdirSync(dirname(outPath), { recursive: true });

          const fontSize = params.contentKind === "title-card" ? 96 : 48;
          // No shell, and the text in a file named relative to ffmpeg's folder, so that no path needs escaping: whatever it holds ($(…), quotes, :, %, \, new lines) is drawn, never run or parsed.
          const scratch = mkdtempSync(join(tmpdir(), "pva-graphics-"));
          try {
            const textFile = join(scratch, "text.txt");
            writeFileSync(textFile, params.text);
            execFileSync("ffmpeg", [
              "-y", "-f", "lavfi", "-i", `color=c=black:s=${params.width ?? 1920}x${params.height ?? 1080}:d=1`,
              "-vf", `drawtext=textfile=text.txt:expansion=none:fontsize=${fontSize}:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2`,
              "-frames:v", "1", outPath,
            ], { cwd: scratch, stdio: ["ignore", "ignore", "ignore"] });
          } finally {
            rmSync(scratch, { recursive: true, force: true });
          }

          return {
            content: [{ type: "text" as const, text: `✅ ${params.contentKind} rendered: ${outPath}` }],
            details: { outputPath: outPath },
          };
        } catch (err) {
          return {
            content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
            details: {},
            isError: true,
          };
        }
      },
    },
  ],
});
