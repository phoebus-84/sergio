// ---------------------------------------------------------------------------
// A unit's cut, through the gateway (ADR-0063)
// ---------------------------------------------------------------------------
// What a client sends to the routes of a unit's cut, a film's or a series'
// episode's (ADR-0116), and what they answer (#250, #190). The gateway refuses a body that is not what its
// route's definition says, and its tests hold it and its answers to these
// definitions; a client holds what it sends and receives to them. The cut
// itself is cut-timeline.schema.json; a render's progress is on the event
// stream (gateway-event.schema.json). Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import cutSchema from "../schemas/v1alpha1/cut-timeline.schema.json" with { type: "json" };
import filmSchema from "../schemas/v1alpha1/film.schema.json" with { type: "json" };
import libraryAnswers from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/film-cut.schema.json" with { type: "json" };

const UNIT = "/api/films/:film/units/:scene/:shot";

/** The body a route takes, by the definition of film-cut.schema.json that describes it. */
export const FILM_CUT_BODIES = Object.freeze({
  [`POST ${UNIT}/cut/assemble`]: "CutAssemble",
  // A step of the cut's history taken back, or done again (ADR-0112).
  [`POST ${UNIT}/cut/undo`]: "CutStepBack",
  [`POST ${UNIT}/cut/redo`]: "CutStepBack",
});

/** Each route's answer, by its definition (#190). */
export const FILM_CUT_ROUTES = Object.freeze({
  [`GET ${UNIT}/cut`]: "CutAnswer",
  [`PUT ${UNIT}/cut`]: "CutAnswer",
  [`POST ${UNIT}/cut/accept`]: "CutAnswer",
  [`POST ${UNIT}/cut/undo`]: "CutAnswer",
  [`POST ${UNIT}/cut/redo`]: "CutAnswer",
  [`POST ${UNIT}/cut/assemble`]: "CutAssembled",
  [`GET ${UNIT}/cut/check`]: "CutCheck",
  [`POST ${UNIT}/cut/render`]: "CutRenderStarted",
  "DELETE /api/films/:film/render": "RenderStopping",
});

const EPISODE = "/api/channels/:channel/series/:series/episodes/:episode";

/** The body a route of an episode's cut takes: a film's (ADR-0116). */
export const EPISODE_CUT_BODIES = Object.freeze({
  [`POST ${EPISODE}/cut/assemble`]: "CutAssemble",
  [`POST ${EPISODE}/cut/undo`]: "CutStepBack",
  [`POST ${EPISODE}/cut/redo`]: "CutStepBack",
});

/** Each route of an episode's cut, by its answer's definition: a film's, and the render in progress, which a film's tree says. */
export const EPISODE_CUT_ROUTES = Object.freeze({
  [`GET ${EPISODE}/cut`]: "CutAnswer",
  [`PUT ${EPISODE}/cut`]: "CutAnswer",
  [`POST ${EPISODE}/cut/accept`]: "CutAnswer",
  [`POST ${EPISODE}/cut/undo`]: "CutAnswer",
  [`POST ${EPISODE}/cut/redo`]: "CutAnswer",
  [`POST ${EPISODE}/cut/assemble`]: "CutAssembled",
  [`GET ${EPISODE}/cut/check`]: "CutCheck",
  [`POST ${EPISODE}/cut/render`]: "CutRenderStarted",
  [`DELETE ${EPISODE}/cut/render`]: "RenderStopping",
  [`GET ${EPISODE}/cut/render`]: "CutRendering",
});

/** The definitions that are a route's whole answer. */
export const FILM_CUT_ANSWERS = Object.freeze([...new Set([...Object.values(FILM_CUT_ROUTES), ...Object.values(EPISODE_CUT_ROUTES)])]);

/** Every definition a document can be held to: the bodies, the revision a writer names, and the answers. */
export const FILM_CUT_DEFINITIONS = Object.freeze([...new Set(Object.values(FILM_CUT_BODIES)), "CutRevisionExpected", "CutHistory", ...FILM_CUT_ANSWERS]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(cutSchema).addSchema(filmSchema).addSchema(libraryAnswers).addSchema(schema);

/** `/transition/type` as `$.transition.type`. */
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
 * `definition` named (one of FILM_CUT_DEFINITIONS). `code` is the rule broken.
 */
export function validateFilmCut(definition, doc) {
  if (!FILM_CUT_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the cut's routes: one of ${FILM_CUT_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
