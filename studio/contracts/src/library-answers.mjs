// ---------------------------------------------------------------------------
// The library as the gateway serves it (ADR-0063)
// ---------------------------------------------------------------------------
// What a client reads to list a library — its channels and films, a
// channel's series or a film's scenes, their episodes or shots, one of them in
// detail — and to draw a film's tree; and what it answers when a client
// makes a channel or a series (#299). The gateway's tests hold its answers to
// these definitions, and a client holds what it receives to them at its edge.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import filmSchema from "../schemas/v1alpha1/film.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import filmUnits from "../schemas/v1alpha1/film-units.schema.json" with { type: "json" };
import styleSchema from "../schemas/v1alpha1/style.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };

/** Each route's answer, by the definition of library-answers.schema.json that describes it. */
export const LIBRARY_ROUTES = Object.freeze({
  "GET /api/channels": "ChannelList",
  "GET /api/channels/:channel/series": "SeriesList",
  "GET /api/channels/:channel/series/:series/episodes": "EpisodeList",
  "GET /api/channels/:channel/series/:series/episodes/:episode": "EpisodeDetailAnswer",
  "GET /api/films": "FilmList",
  "GET /api/films/:film/tree": "FilmTree",
  "GET /api/films/:film/reviews/waiting": "ReviewsWaiting",
  "POST /api/library/signatures": "LibrarySignatures",
  "POST /api/channels": "ChannelCreated",
  "POST /api/channels/:channel/series": "SeriesCreated",
});

/** The definitions that are a route's whole answer: each route's, and how the listing and the detail refuse what is not there (#200). */
export const LIBRARY_ANSWERS = Object.freeze([...Object.values(LIBRARY_ROUTES), "LibraryRefusal", "UnitCreationRefusal"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(gatewayError);
// A channel or a series made answers the style applied as a film made does (film-units' AppliedStyle, #299).
ajv.addSchema(filmSchema).addSchema(styleSchema).addSchema(filmUnits).addSchema(schema);

/** `/scenes/0/narration` as `$.scenes[0].narration`: the paths the film's checks report. */
function pathOf(pointer) {
  return `$${pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
    .join("")}`;
}

/**
 * Problems of a route's answer, as `{code, path, message}`; none when it is
 * the `answer` named (one of LIBRARY_ANSWERS). `code` is the rule broken.
 */
export function validateLibraryAnswer(answer, doc) {
  if (!LIBRARY_ANSWERS.includes(answer)) {
    throw new Error(`"${answer}" is not an answer of the library: one of ${LIBRARY_ANSWERS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${answer}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
