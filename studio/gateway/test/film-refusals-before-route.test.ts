// A film route's refusal, whether the route builds it (ADR-0063, #193) or the
// gateway refuses the request before the route runs (a body that does not
// parse, one too large, no credential), is the gateway's one error,
// `{ error, message, correlationId, details?, retryable? }`
// (gateway-error.schema.json, ADR-0078), which FilmRefusal narrows. Before
// #186 the two were shapes of their own; this holds what they answer through
// the real gateway. A unit the layout cannot place (a shot named without its
// scene) is the route's own refusal, `bad-unit`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const FILM = "a-film-refused";
const roots: string[] = [];
let gateway: GatewayInstance | undefined;
afterEach(async () => {
  await gateway?.stop();
  gateway = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

async function filmGateway() {
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", "");
  const configDir = await mkdtemp(join(tmpdir(), "gw-film-refusals-config-"));
  const libraryRoot = await mkdtemp(join(tmpdir(), "gw-film-refusals-library-"));
  roots.push(configDir, libraryRoot);
  vi.stubEnv("AVG_LIBRARY_ROOT", libraryRoot);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(configDir, "gateway-token");
  config.operatorKey.file = join(configDir, "operator-key");
  config.libraryRoots = [libraryRoot];
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  gateway = await createGateway(config, token);
  const app = gateway.app;
  const auth = { authorization: `Bearer ${operator}` };
  expect((await app.inject({ method: "POST", url: "/api/films", headers: auth, payload: { slug: FILM, title: "A film refused" } })).statusCode).toBe(201);
  return { app, auth };
}

/**
 * The gateway's own refusal: the one error every route answers (ADR-0078),
 * which a FilmRefusal is too. It was a shape of its own, which FilmRefusal
 * refused, until #186.
 */
function envelope(body: Record<string, unknown>, error: string) {
  expect(body).toMatchObject({ error, message: expect.any(String), correlationId: expect.any(String) });
  expect(validateGatewayError(body)).toEqual([]);
  expect(validateFilmUnits("FilmRefusal", body)).toEqual([]);
}

describe("a film route's request refused before the route runs", () => {
  it("answers a body that does not parse 400, in the gateway's envelope", async () => {
    const { app, auth } = await filmGateway();
    const res = await app.inject({ method: "POST", url: "/api/films", headers: { ...auth, "content-type": "application/json" }, payload: "{not json" });
    expect(res.statusCode).toBe(400);
    envelope(res.json(), "BAD_REQUEST");
  });

  it("answers a body larger than the route takes 413, in the gateway's envelope with the limit", async () => {
    const { app, auth } = await filmGateway();
    const huge = JSON.stringify({ slug: "big", title: "x".repeat(12 * 1024 * 1024) });
    const res = await app.inject({ method: "POST", url: "/api/films", headers: { ...auth, "content-type": "application/json" }, payload: huge });
    expect(res.statusCode).toBe(413);
    envelope(res.json(), "PAYLOAD_TOO_LARGE");
    expect(res.json().details).toEqual({ limit: expect.any(Number) });
  });

  it("answers a request with no credential 401, in the gateway's envelope", async () => {
    const { app } = await filmGateway();
    const res = await app.inject({ method: "GET", url: `/api/films/${FILM}/units/_/_/manifest` });
    expect(res.statusCode).toBe(401);
    envelope(res.json(), "UNAUTHORIZED");
  });

  it("answers a shot named without its scene as the route refuses it, FilmRefusal bad-unit, not the layout's 400 envelope", async () => {
    // The layout's UnitNameError reaches the gateway's handler (400, details.reason)
    // only from a route that does not place the unit itself; a film route does.
    const { app, auth } = await filmGateway();
    const res = await app.inject({ method: "GET", url: `/api/films/${FILM}/units/_/010-sky/manifest`, headers: auth });
    expect(res.statusCode).toBe(400);
    expect(validateFilmUnits("FilmRefusal", res.json())).toEqual([]);
    expect(res.json().error).toBe("bad-unit");
  });

  it("answers what the route itself refuses as FilmRefusal, beside them", async () => {
    const { app, auth } = await filmGateway();
    const res = await app.inject({ method: "GET", url: `/api/films/${FILM}/units/010-gone/_/manifest`, headers: auth });
    expect(res.statusCode).toBe(404);
    expect(validateFilmUnits("FilmRefusal", res.json())).toEqual([]);
    expect(res.json().error).toBe("no-unit");
  });
});
