// ---------------------------------------------------------------------------
// The archives a person can search (ADR-0109)
// ---------------------------------------------------------------------------
//   GET /api/archives
//
// Every provider of media and of stills, from its own declaration, by the
// function the tools' client is made by: what a search would ask now. It asks
// no provider and writes nothing, so either credential reads it. The answer is
// ArchiveList in archives.schema.json. The small picture of a search's result
// is previews/previews.ts's, served by the library's mount (routes/library.ts).
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import type { ArchiveList } from "../contracts/types.js";

export function registerArchiveRoutes(app: FastifyInstance, { envFile }: { envFile: () => string | null }): void {
  app.get("/api/archives", {
    schema: {
      description: "The archives a person can search: every provider of media and of stills of films, with the kinds of media it has, the key it needs and whether it is set, the licences it can give, what a search of it is asked by, and what its results are for (ArchiveList in archives.schema.json). The same for every unit. No provider is asked.",
      tags: ["archives"],
    } as never,
  }, async (): Promise<ArchiveList> => {
    const { listArchives } = await import("@studio/agent/mcp/archives.mjs");
    return listArchives(envFile() ?? undefined);
  });
}
