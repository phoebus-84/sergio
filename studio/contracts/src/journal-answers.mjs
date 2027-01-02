// ---------------------------------------------------------------------------
// What the gateway answers when a client reads a journal (ADR-0063, #228)
// ---------------------------------------------------------------------------
// A unit's journal, a page at a time, and a film's, its scenes' and its
// shots' journals as one list, newest first, each entry with its unit and,
// where the engine keeps what was there, what a client asks to put it back.
// The gateway's tests hold its answers to these definitions, and a client
// holds what it receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/journal-answers.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of journal-answers.schema.json that describes it. */
export const JOURNAL_ROUTES = Object.freeze({
  [`GET ${UNIT}/journal`]: "UnitJournal",
  "GET /api/films/:film/journal": "FilmJournal",
  // A full journal set aside by a person (ADR-0142).
  [`POST ${UNIT}/journal/aside`]: "JournalSetAside",
});

/** The query each route takes, by its definition. */
export const JOURNAL_QUERIES = Object.freeze({
  [`GET ${UNIT}/journal`]: "JournalQuery",
  "GET /api/films/:film/journal": "FilmJournalQuery",
});

/** The definitions that are a route's whole answer: each route's, and how both refuse. */
export const JOURNAL_ANSWERS = Object.freeze([...Object.values(JOURNAL_ROUTES), "JournalRefusal"]);

/** Every definition a document can be held to: the answers, the queries, and the parts a client keeps on their own. */
export const JOURNAL_DEFINITIONS = Object.freeze([...JOURNAL_ANSWERS, ...Object.values(JOURNAL_QUERIES), "JournalAsideRequest", "FilmJournalEntry", "Undo"]);

/** How many events a page holds: at least, at most, and when the query says nothing. */
export const JOURNAL_PAGE_LIMIT = Object.freeze({
  least: schema.$defs.Limit.minimum,
  most: schema.$defs.Limit.maximum,
  default: schema.$defs.Limit.default,
});

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(gatewayError);
ajv.addSchema(journalEvent);
ajv.addSchema(agentSession);
ajv.addSchema(schema);

// Whether a line is an event is asked of every line a reader indexes, and
// only the answer is used: an instance that stops at the first problem.
const lines = new Ajv2020({ allErrors: false, strict: true, ownProperties: true });
addFormats(lines);
lines.addSchema(journalEvent);
const journalLine = lines.getSchema(`${journalEvent.$id}#/$defs/JournalEvent`);

/**
 * Whether a parsed line of a journal is an event this version of the
 * contracts reads: held by journal-event.schema.json. What a reader serves;
 * anything else it counts.
 */
export function isJournalEvent(doc) {
  return journalLine(doc) === true;
}

/** `/entries/0/event/id` as `$.entries[0].event.id`. */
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
 * `definition` named (one of JOURNAL_DEFINITIONS). `code` is the rule broken.
 */
export function validateJournalAnswer(definition, doc) {
  if (!JOURNAL_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of what the gateway answers about a journal: one of ${JOURNAL_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
