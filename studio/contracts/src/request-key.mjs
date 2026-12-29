// ---------------------------------------------------------------------------
// The key of a request that starts paid or long work, or makes a unit
// (ADR-0103, ADR-0125)
// ---------------------------------------------------------------------------
// A client makes one key for one piece of work and sends it in a header with
// the request that starts it. The gateway keeps it with the answer it gave: a
// repeat, whoever sent it (a browser's network stack, a proxy, a client that
// tries again), gets that answer and starts nothing.
//
// Here is what both sides say alike: the headers, what a key may be, and the
// routes that take one. What a key is and how one is refused are RequestKey
// and RequestKeyRefusal of gateway-error.schema.json. Reads no file and loads
// no validator: a page imports it.
// ---------------------------------------------------------------------------

/** The header a client sends its key in. */
export const REQUEST_KEY_HEADER = "Idempotency-Key";

/** The header, `true`, of an answer that is an earlier request's, given again. */
export const REPLAYED_HEADER = "Idempotency-Replayed";

/** Whether `key` is one the gateway takes: RequestKey of gateway-error.schema.json. */
export const isRequestKey = (key) => typeof key === "string" && /^[A-Za-z0-9._:-]{16,128}$/.test(key);

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;

/**
 * The routes that make a unit. A key is one making's, wherever it is asked for:
 * the same key with another name, parent or kind is refused (ADR-0125).
 */
export const UNIT_MAKING_ROUTES = Object.freeze([
  "POST /api/channels",
  `POST ${CHANNEL}/series`,
  `POST ${SERIES}/episodes`,
  `POST ${UNIT}/init`,
  "POST /api/films",
  "POST /api/films/:film/scenes",
  "POST /api/films/:film/scenes/:scene/shots",
]);

/** The routes that take a key: each where a repeat is a second piece of paid or long work, or a second unit. */
export const REQUEST_KEY_ROUTES = Object.freeze([
  ...UNIT_MAKING_ROUTES,
  `POST ${UNIT}/agent/messages`,
  `POST ${UNIT}/reviews`,
  `POST ${UNIT}/reviews/:threadId/messages`,
  `POST ${UNIT}/stages/:stage/execute`,
  `POST ${UNIT}/execute`,
  `POST ${UNIT}/tool-runs`,
  "POST /api/films/:film/units/:scene/:shot/cut/render",
  `POST ${UNIT}/cut/render`,
  `POST ${CHANNEL}/music/render`,
  `POST ${SERIES}/music/render`,
  `POST ${UNIT}/music/render`,
  "POST /api/films/:film/footage",
  `POST ${UNIT}/footage`,
]);

const isOf = (routes) => {
  const patterns = routes.map((route) => new RegExp(`^${route.replace(/:[a-zA-Z]+/g, "[^/]+")}$`));
  return (method, path) => {
    const request = `${method.toUpperCase()} ${path.split(/[?#]/, 1)[0]}`;
    return patterns.some((pattern) => pattern.test(request));
  };
};

/** Whether a request is of a route that takes a key: its method, and its path with or without a query. */
export const takesRequestKey = isOf(REQUEST_KEY_ROUTES);

/** Whether a request is of a route that makes a unit, in the same way. */
export const makesUnit = isOf(UNIT_MAKING_ROUTES);

/** A new key, for one piece of work. Not `crypto.randomUUID`, which a page served over plain http from another machine has not. */
export const newRequestKey = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
