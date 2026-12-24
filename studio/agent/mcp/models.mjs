// The door the gateway imports ../src/model-profiles.ts through, for GET
// /api/models (ADR-0091): its types are models.d.mts, as operator.mjs's are,
// so that the gateway's compiler never reads the agent's sources.
export { listModels, readModels } from "../src/model-profiles.ts";
export { NoSuchStage } from "../src/model-pairings.ts";
