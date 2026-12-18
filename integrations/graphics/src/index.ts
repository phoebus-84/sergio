// ---------------------------------------------------------------------------
// pva_render_graphics: a still graphic for a unit (ADR-0074, step 1)
// ---------------------------------------------------------------------------
// Moved unchanged from studio/agent/src/capability-tools.ts. The unit the
// parameters name is the one service it uses.
// ---------------------------------------------------------------------------

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { defineIntegration, UNIT_PARAMS, type StudioServices } from "@av/integration";

const parameters = Type.Object({
  ...UNIT_PARAMS,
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
      parameters,
      async execute(params: Static<typeof parameters>, services: StudioServices) {
        try {
          // For MVP, generate simple PNG via ffmpeg drawtext
          const dir = services.unit.of(params).dir;
          const gfxDir = join(dir, "artifacts", "graphics");
          mkdirSync(gfxDir, { recursive: true });
          const outPath = join(gfxDir, `${params.contentKind}.png`);

          const fontSize = params.contentKind === "title-card" ? 96 : 48;
          const { execSync } = await import("node:child_process");
          execSync(
            `ffmpeg -y -f lavfi -i "color=c=black:s=${params.width ?? 1920}x${params.height ?? 1080}:d=1" ` +
            `-vf "drawtext=text='${params.text.replace(/'/g, "\\'")}':fontsize=${fontSize}:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2" ` +
            `-frames:v 1 "${outPath}" 2>/dev/null`,
          );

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
