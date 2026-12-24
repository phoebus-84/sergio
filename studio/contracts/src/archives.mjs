// ---------------------------------------------------------------------------
// The archives a person can search, and what a search of them answers (ADR-0109)
// ---------------------------------------------------------------------------
// The list of the providers, the `details` of the two tools that search them,
// and how the preview of a result is refused. The gateway's and the agent's
// tests hold their answers to these definitions; a client holds what it
// receives to them. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import identity from "../schemas/v1alpha1/identity.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import toolRuns from "../schemas/v1alpha1/tool-runs.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/archives.schema.json" with { type: "json" };

/** Each route's answer, by the definition of archives.schema.json that describes it. */
export const ARCHIVE_ROUTES = Object.freeze({ "GET /api/archives": "ArchiveList" });

/** What each tool that searches them answers in its `details`. */
export const ARCHIVE_TOOLS = Object.freeze({ pva_search_media: "MediaSearch", pva_search_reference_pictures: "ReferenceSearch" });

/** Every definition a document can be held to. */
export const ARCHIVE_DEFINITIONS = Object.freeze([...Object.values(ARCHIVE_ROUTES), ...Object.values(ARCHIVE_TOOLS), "PreviewRefusal"]);

/** What the path of a preview begins with: a name of the gateway's mount, and no folder of the library. */
export const PREVIEW_PREFIX = "/library/.archive-previews/";

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
for (const known of [identity, agentSession, gatewayError, journalEvent, toolRuns, schema]) ajv.addSchema(known);

/** `/archives/0/use` as `$.archives[0].use`. */
const pathOf = (pointer) => `$${pointer
  .split("/")
  .slice(1)
  .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
  .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
  .join("")}`;

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of ARCHIVE_DEFINITIONS). `code` is the rule broken.
 */
export function validateArchives(definition, doc) {
  if (!ARCHIVE_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the archives: one of ${ARCHIVE_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
