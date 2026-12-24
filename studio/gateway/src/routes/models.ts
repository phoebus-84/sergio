// ---------------------------------------------------------------------------
// The models the studio can reach, whoever runs them (ADR-0091)
// ---------------------------------------------------------------------------
//   GET /api/models   ?channel=&provider=&input=&output=&role=&series=&episode=&pipeline=&stage=
//
// What pva_list_models answers, by the same function: the providers'
// declarations, and the library's ComfyUI workflows; with `channel`, that
// channel's or film's own, which hide the others of the same name; with
// `channel` and `role` (and `series`, `episode`), `choice`: the model that
// would do that work in that unit now, by whose choice, what else would do and
// which tools follow it (ADR-0096); with `pipeline`, `stage` and `role`, each
// is said proven in that stage or on trial (ADR-0102). It asks no
// provider and writes nothing, so either credential reads it. The answer and
// the query are in model-profile.schema.json. Loaded at the first request, as
// the agent's tools are.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { statSync } from "node:fs";
import { join } from "node:path";
import { SELF, episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import type { ModelList, ModelQuery } from "../contracts/types.js";
import { refuse } from "../errors/index.js";
import { channelNotFound } from "../workspace/service.js";

export function registerModelRoutes(app: FastifyInstance, { root }: { root: string }): void {
  app.get("/api/models", {
    schema: {
      description: "The models the studio can reach, whoever runs them: what each takes and makes, its parameters, its price and where it runs (ModelList in model-profile.schema.json). `provider`, `input`, `output` and `role` (a kind of work, by its id) narrow it, and `roles` lists every kind; `channel` adds a channel's or a film's own ComfyUI workflows. With `channel` and `role`, and `series` and `episode` for a unit (a film's scene and shot; `_` for the level itself), `choice` is the model that would do that work there now, by which rule, what else would do and which tools follow the choice. With `pipeline`, `stage` and `role`, each model and the choice say whether they are proven in that stage or on trial (`standing`). No provider is asked.",
      tags: ["models"],
    } as never,
  }, async (request, reply) => {
    const query = { ...(request.query as Record<string, unknown>) };
    const found = validateModelProfile("ModelQuery", query);
    if (found.length > 0) {
      return refuse(reply, 400, "BAD_REQUEST", "The models are asked for by channel, provider, input, output and role, each once; a unit's choice by channel, role, series and episode; where they are proven by pipeline, stage and role.", { problems: found.map(({ path, message }) => ({ path, message })) });
    }
    const { channel, series, episode, role } = query as ModelQuery;
    const folder = (path: string) => {
      try {
        return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
      } catch {
        return false; // a link that leads back to itself, or a place that cannot be opened: no unit
      }
    };
    if (channel !== undefined && !folder(join(root, channel))) {
      const missing = channelNotFound(channel);
      return refuse(reply, missing.statusCode, missing.code, missing.message, missing.details);
    }
    // A name misspelt would be answered with what is chosen above it.
    if (channel !== undefined && series !== undefined
      && ((series !== SELF && !folder(seriesPath(root, channel, series))) || (episode !== undefined && episode !== SELF && !folder(episodePath(root, channel, series, episode))))) {
      const unit = [channel, series, ...(episode === undefined ? [] : [episode])].join("/");
      return refuse(reply, 404, "UNIT_NOT_FOUND", `There is no ${unit} in the library.`, { role });
    }
    const { NoSuchStage, readModels } = await import("@studio/agent/mcp/models.mjs");
    try {
      const answer: ModelList = await readModels(root, query as ModelQuery);
      return answer;
    } catch (error) {
      if (!(error instanceof NoSuchStage)) throw error;
      return error.code === "none" ? refuse(reply, 404, "NOT_FOUND", `${error.message}.`, { role }) : refuse(reply, 400, "BAD_REQUEST", `${error.message}.`, { role });
    }
  });
}
