// ---------------------------------------------------------------------------
// A series and its episodes, as the gateway takes and answers them (ADR-0098)
// ---------------------------------------------------------------------------
// An episode made by a person, its own record and its series' read and changed, and what a
// series says of its episodes in one call: what waits for a person, and what
// happened. The gateway holds the bodies and the queries it is sent to these
// definitions, its tests its answers, and a client what it receives. Reads no
// file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import placeSchema from "../schemas/v1alpha1/place.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/series-answers.schema.json" with { type: "json" };
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import filmSchema from "../schemas/v1alpha1/film.schema.json" with { type: "json" };
import filmUnits from "../schemas/v1alpha1/film-units.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import journalAnswers from "../schemas/v1alpha1/journal-answers.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import libraryAnswers from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };
import productionAnswers from "../schemas/v1alpha1/production-answers.schema.json" with { type: "json" };
import styleSchema from "../schemas/v1alpha1/style.schema.json" with { type: "json" };

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;

/** Each route's answer, by the definition of series-answers.schema.json that describes it. */
export const SERIES_ROUTES = Object.freeze({
  [`POST ${SERIES}/episodes`]: "EpisodeCreated",
  [`GET ${SERIES}/episodes/:episode/manifest`]: "EpisodeManifestAnswer",
  [`PUT ${SERIES}/episodes/:episode/manifest`]: "EpisodeManifestAnswer",
  [`GET ${SERIES}/manifest`]: "SeriesManifestAnswer",
  [`PUT ${SERIES}/manifest`]: "SeriesManifestAnswer",
  [`GET ${CHANNEL}/sheet-approval`]: "SheetApproval",
  [`PUT ${CHANNEL}/sheet-approval`]: "SheetApproval",
  [`GET ${SERIES}/sheet-approval`]: "SheetApproval",
  [`PUT ${SERIES}/sheet-approval`]: "SheetApproval",
  [`GET ${SERIES}/waiting`]: "SeriesWaiting",
  [`GET ${SERIES}/journal`]: "SeriesJournal",
  [`GET ${CHANNEL}/journal`]: "ChannelJournal",
});

/** What each route takes, in its body or its query, by its definition. */
export const SERIES_REQUESTS = Object.freeze({
  [`POST ${SERIES}/episodes`]: "EpisodeCreation",
  [`PUT ${SERIES}/episodes/:episode/manifest`]: "EpisodeManifestChange",
  [`PUT ${SERIES}/manifest`]: "SeriesManifestChange",
  [`PUT ${CHANNEL}/sheet-approval`]: "SheetApprovalChange",
  [`PUT ${SERIES}/sheet-approval`]: "SheetApprovalChange",
  [`GET ${SERIES}/waiting`]: "SeriesWaitingQuery",
  [`GET ${SERIES}/journal`]: "SeriesJournalQuery",
  [`GET ${CHANNEL}/journal`]: "ChannelJournalQuery",
});

/** How each route refuses, by its definition. A channel's `/manifest` refuses always, by the series' (SeriesManifestRefusal, `bad-unit`): it has no approach. */
export const SERIES_REFUSALS = Object.freeze({
  [`POST ${SERIES}/episodes`]: "EpisodeCreationRefusal",
  [`GET ${SERIES}/episodes/:episode/manifest`]: "EpisodeManifestRefusal",
  [`PUT ${SERIES}/episodes/:episode/manifest`]: "EpisodeManifestRefusal",
  [`GET ${SERIES}/manifest`]: "SeriesManifestRefusal",
  [`PUT ${SERIES}/manifest`]: "SeriesManifestRefusal",
  [`GET ${CHANNEL}/sheet-approval`]: "SheetApprovalRefusal",
  [`PUT ${CHANNEL}/sheet-approval`]: "SheetApprovalRefusal",
  [`GET ${SERIES}/sheet-approval`]: "SheetApprovalRefusal",
  [`PUT ${SERIES}/sheet-approval`]: "SheetApprovalRefusal",
  [`GET ${SERIES}/waiting`]: "SeriesRefusal",
  [`GET ${SERIES}/journal`]: "SeriesRefusal",
  [`GET ${CHANNEL}/journal`]: "SeriesRefusal",
});

/** Every definition a document can be held to. */
export const SERIES_DEFINITIONS = Object.freeze([
  ...new Set([...Object.values(SERIES_ROUTES), ...Object.values(SERIES_REQUESTS), ...Object.values(SERIES_REFUSALS), "WaitingStage"]),
]);

/** How many stages a page of what waits holds when the query says nothing, and at most; and how many episodes one call reads at most. */
export const SERIES_WAITING_LIMITS = Object.freeze({
  default: schema.$defs.SeriesWaitingQuery.properties.limit.default,
  most: schema.$defs.SeriesWaitingQuery.properties.limit.maximum,
  episodes: schema.$defs.SeriesWaiting.properties.episodesRead.maximum,
});

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(placeSchema);
for (const each of [gatewayError, journalEvent, agentSession, filmSchema, styleSchema, filmUnits, libraryAnswers, productionAnswers, journalAnswers, schema]) ajv.addSchema(each);

/** `/waiting/0/kind` as `$.waiting[0].kind`. */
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
 * `definition` named (one of SERIES_DEFINITIONS). `code` is the rule broken.
 */
export function validateSeriesAnswer(definition, doc) {
  if (!SERIES_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of a series and its episodes: one of ${SERIES_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
