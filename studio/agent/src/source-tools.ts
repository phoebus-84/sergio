// ---------------------------------------------------------------------------
// Channel sources (avg-dcf.2): material made once and pinned by the episodes
// that use it, library/<channel>/sources/<name>/ (ADR-0035). Its structure is
// free; its README.md says what it holds, how it was made and how to use it,
// for people and for the agent, and its frontmatter says whether it is ready.
// Whoever needs a source first makes it, with the channel's procedure (a
// channel skill) and the same tools as an episode (`source` in place of
// `series` and `episode`).
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { existsSync } from "node:fs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { join } from "node:path";
import { channelPath, sourcePath } from "@studio/contracts/src/layout.mjs";
import { SOURCE_README, listSources } from "@studio/episode";
import { writePlace } from "./trust-guards.js";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A new source's README, to be filled by whoever makes it. */
export function sourceReadme(options: { title: string; procedure?: string; description?: string }): string {
  return `---
kind: source
title: ${JSON.stringify(options.title)}
status: draft
${options.procedure ? `procedure: ${JSON.stringify(options.procedure)}\n` : ""}---

# ${options.title.replace(/\s+/g, " ").trim()}

${options.description ?? "What this source is, in one paragraph."}

## What it holds

Each file or folder, and what it is. Files the studio's compilers read follow
its contracts: \`artifacts/narration/takes.json\` (takes and their timings),
\`assets/images|sounds|video/\`. Everything else is free: say here what it is.

## How it was made

The procedure followed, the choices made and why, what was checked (take
verification, archive licences in ATTRIBUTIONS.md).

## How to use it

How an episode uses it: pin it (\`vpr pin add <channel>/<series>/<episode>
<id> --source channel:<name> --used-by <stages>\`), which takes and pictures to
name, what must not be changed.

## Status

\`draft\` while it is being made; \`ready\` once it is checked and an episode
may pin it. A ready source is never edited in place: a correction is a new
source, or a change the pinning episodes renew.
`;
}

export function registerSourceTools(pi: ExtensionAPI): void {
  const libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  pi.registerTool({
    name: "pva_create_source",
    label: "Create Channel Source",
    description:
      "Create a channel source, library/<channel>/sources/<name>/: material made once (a poem's text, recital, timing, pictures) and pinned by the " +
      "episodes that use it. Writes its README.md (status draft) to fill in. Then make its contents with the usual tools, passing `source` instead of " +
      "`series` and `episode`, following the channel's procedure (its channel skill, see pva_list_skills).",
    parameters: Type.Object({
      channel: Type.String({ description: "Existing channel slug" }),
      name: Type.String({ description: "The source's name, lowercase words joined by - (e.g. harbour-at-dawn)" }),
      title: Type.String({ description: "Human-readable title" }),
      procedure: Type.Optional(Type.String({ description: "The channel skill that makes it (e.g. poem-source)" })),
      description: Type.Optional(Type.String({ description: "What it is, in one paragraph" })),
    }),
    async execute(_id, params) {
      try {
        if (!SLUG.test(params.channel)) throw new Error(`"${params.channel}" is not a channel slug`);
        if (!SLUG.test(params.name)) throw new Error(`"${params.name}" is not a source name (lowercase words joined by -)`);
        if (params.procedure !== undefined && !SLUG.test(params.procedure)) throw new Error(`"${params.procedure}" is not a skill id`);
        if (!existsSync(channelPath(libraryRoot(), params.channel))) throw new Error(`there is no channel ${params.channel}`);
        const dir = sourcePath(libraryRoot(), params.channel, params.name);
        const readme = join(dir, SOURCE_README);
        if (existsSync(readme)) throw new Error(`${params.channel}/sources/${params.name} already exists: use it, or choose another name`);
        const place = await writePlace(libraryRoot(), libraryRoot(), readme);
        await keptInOneGo(libraryRoot(), channelPath(libraryRoot(), params.channel), [join("sources", params.name)], () => putFile(place, sourceReadme({ title: params.title, ...(params.procedure ? { procedure: params.procedure } : {}), ...(params.description ? { description: params.description } : {}) }), { fresh: true }));
        return {
          content: [{ type: "text" as const, text: `✅ ${params.channel}/sources/${params.name} (draft): fill its README.md as you make it; tools take source: "${params.name}"` }],
          details: { path: `sources/${params.name}`, readme: `sources/${params.name}/${SOURCE_README}` } as Record<string, unknown>,
        };
      } catch (error) {
        return { content: [{ type: "text" as const, text: `❌ ${(error as Error).message}` }], details: {} as Record<string, unknown>, isError: true as unknown as boolean };
      }
    },
  });

  pi.registerTool({
    name: "pva_sources",
    label: "List Channel Sources",
    description: "List a channel's sources with their title, status (draft or ready) and the procedure that makes them. Read a source's README.md before using it.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      status: Type.Optional(StringEnum(["draft", "ready"], { description: "Only these" })),
    }),
    async execute(_id, params) {
      try {
        if (!SLUG.test(params.channel)) throw new Error(`"${params.channel}" is not a channel slug`);
        const sources = (await listSources(libraryRoot(), params.channel)).filter((s) => !params.status || s.status === params.status);
        const text = sources.length === 0 ? `${params.channel} has no sources${params.status ? ` (${params.status})` : ""}` : sources.map((s) =>
          `- ${s.name}: ${s.title ?? "(no title)"} — ${s.status ?? "no status"}${s.procedure ? `, made by ${s.procedure}` : ""}${s.problem ? ` ⚠️ ${s.problem}` : ""}`).join("\n");
        return { content: [{ type: "text" as const, text }], details: { sources } as unknown as Record<string, unknown> };
      } catch (error) {
        return { content: [{ type: "text" as const, text: `❌ ${(error as Error).message}` }], details: {} as Record<string, unknown>, isError: true as unknown as boolean };
      }
    },
  });
}
