// ---------------------------------------------------------------------------
// The models the studio can reach, whoever runs them (ADR-0091)
// ---------------------------------------------------------------------------
//   GET /api/models   ?channel=&provider=&input=&output=&role=
//
// What pva_list_models answers, by the same function: the providers'
// declarations, and the library's ComfyUI workflows; with `channel`, that
// channel's or film's own, which hide the others of the same name. It asks no
// provider and writes nothing, so either credential reads it. The answer and
// the query are in model-profile.schema.json. Loaded at the first request, as
// the agent's tools are.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { statSync } from "node:fs";
import { join } from "node:path";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import type { ModelList, ModelQuery } from "../contracts/types.js";
import { refuse } from "../errors/index.js";
import { guardNamedUnits } from "@studio/contracts/src/unit-address.mjs";
import { channelNotFound } from "../workspace/service.js";

export function registerModelRoutes(app: FastifyInstance, { root }: { root: string }): void {
  app.get("/api/models", {
    schema: {
      description: "The models the studio can reach, whoever runs them: what each takes and makes, its parameters, its price and where it runs (ModelList in model-profile.schema.json). `provider`, `input`, `output` and `role` (a kind of work, by its id) narrow it, and `roles` lists every kind; `channel` adds a channel's or a film's own ComfyUI workflows. No provider is asked.",
      tags: ["models"],
    } as never,
  }, async (request, reply) => {
    const query = { ...(request.query as Record<string, unknown>) };
    const found = validateModelProfile("ModelQuery", query);
    if (found.length > 0) {
      return refuse(reply, 400, "BAD_REQUEST", "The models are asked for by channel, provider, input, output and role, each once.", { problems: found.map(({ path, message }) => ({ path, message })) });
    }
    const { channel } = query as ModelQuery;
    await guardNamedUnits(root, { channel });
    if (channel !== undefined && !statSync(join(root, channel), { throwIfNoEntry: false })?.isDirectory()) {
      const missing = channelNotFound(channel);
      return refuse(reply, missing.statusCode, missing.code, missing.message, missing.details);
    }
    const { listModels } = await import("@studio/agent/mcp/models.mjs");
    const answer: ModelList = listModels(root, query as ModelQuery);
    return answer;
  });
}
