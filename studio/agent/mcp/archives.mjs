// The door the gateway imports ../src/archives.ts through, for GET
// /api/archives and the previews of a search's results (ADR-0109): its types
// are archives.d.mts, as operator.mjs's are, so that the gateway's compiler
// never reads the agent's sources.
export { listArchives, savePreview } from "../src/archives.ts";
