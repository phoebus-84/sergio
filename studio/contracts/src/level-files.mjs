// ---------------------------------------------------------------------------
// A level's files through the gateway (ADR-0063, #191)
// ---------------------------------------------------------------------------
// What the gateway answers about the files of a channel, a series and an
// episode: their listing, a file made, uploaded, moved, written, deleted, its
// earlier states and their restore, the older `…/file/*` reads and writes,
// an episode's asset attempts, and a file measured to be drawn small. `{level}` in a route stands for each of
// `/api/channels/:channel`, `/api/channels/:channel/series/:series` and
// `/api/channels/:channel/series/:series/episodes/:episode`: the answer is the
// same at the three. The gateway's tests hold its answers to these
// definitions, and a client holds what it receives to them at its edge.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/level-files.schema.json" with { type: "json" };

const EPISODE = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of level-files.schema.json that describes it. */
export const LEVEL_FILES_ROUTES = Object.freeze({
  "GET {level}/files": "LevelListing",
  "POST {level}/files": "FileCreated",
  "POST {level}/upload": "FilesUploaded",
  "POST {level}/move": "FileMoved",
  "PUT {level}/files": "FileWritten",
  "DELETE {level}/files": "FileDeleted",
  "GET {level}/revisions": "RevisionList",
  "POST {level}/revisions/restore": "RevisionRestored",
  "GET /api/channels/:channel/file/*": "FileText",
  "GET /api/channels/:channel/series/:series/file/*": "FileText",
  [`GET ${EPISODE}/file/*`]: "EpisodeFileRead",
  [`PUT ${EPISODE}/file/*`]: "EpisodeFileWritten",
  "PUT /api/channels/:channel/file/*": "LevelFileWritten",
  "PUT /api/channels/:channel/series/:series/file/*": "LevelFileWritten",
  [`GET ${EPISODE}/assets`]: "AssetList",
  [`POST ${EPISODE}/assets/select`]: "AssetSelected",
  // A file measured to be drawn small (#220); `?part=peaks` answers MediaPeaks, `?part=poster` and `?part=sheet` a JPEG,
  // `?part=proxy` MediaProxy, having asked for the proxy (ADR-0111).
  "GET {level}/media/*": "MediaMeasure",
});

/** The definitions that are a route's whole answer. */
export const LEVEL_FILES_ANSWERS = Object.freeze([...new Set(Object.values(LEVEL_FILES_ROUTES))]);

/** Every definition a document can be held to: the answers, one entry of a listing, one stored state, a folder an episode's file read lists, the refusal of what is a person's, and of a record only the engine writes, that of a folder whose 3D set has a job, the peaks of a measured file's sound, and where its proxy stands. */
export const LEVEL_FILES_DEFINITIONS = Object.freeze([...LEVEL_FILES_ANSWERS, "FileEntry", "RevisionMeta", "FolderListing", "FileRefusal", "SetJobRefusal", "EngineRecordRefusal", "MediaProxy", "MediaPeaks"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(gatewayError);
ajv.addSchema(schema);

/** `/entries/0/size` as `$.entries[0].size`. */
function pathOf(pointer) {
  return `$${pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
    .join("")}`;
}

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of LEVEL_FILES_DEFINITIONS). `code` is the rule
 * broken.
 */
export function validateLevelFiles(definition, doc) {
  if (!LEVEL_FILES_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of a level's files: one of ${LEVEL_FILES_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
