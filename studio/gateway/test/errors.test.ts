import { describe, it, expect } from "vitest";
import { GatewayError, ErrorCode } from "../src/errors/index.js";
import { registerErrorHandler } from "../src/errors/middleware.js";
import Fastify from "fastify";

describe("Errors", () => {
  describe("GatewayError", () => {
    it("assigns a correlationId when none is provided", () => {
      const err = new GatewayError({
        code: ErrorCode.INTERNAL,
        message: "test",
      });
      expect(err.correlationId).toBeTruthy();
      expect(err.correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    });

    it("preserves a provided correlationId", () => {
      const err = new GatewayError({
        code: ErrorCode.PI_DISCONNECTED,
        message: "Pi gone",
        correlationId: "custom-correlation",
      });
      expect(err.correlationId).toBe("custom-correlation");
    });

    it("maps error codes to correct HTTP status codes", () => {
      expect(new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: "" }).statusCode).toBe(401);
      expect(new GatewayError({ code: ErrorCode.NOT_FOUND, message: "" }).statusCode).toBe(404);
      expect(new GatewayError({ code: ErrorCode.VALIDATION, message: "" }).statusCode).toBe(400);
      expect(new GatewayError({ code: ErrorCode.BAD_REQUEST, message: "" }).statusCode).toBe(400);
      expect(new GatewayError({ code: ErrorCode.GATEWAY_NOT_READY, message: "" }).statusCode).toBe(503);
      expect(new GatewayError({ code: ErrorCode.RUNTIME_UNREACHABLE, message: "" }).statusCode).toBe(503);
      expect(new GatewayError({ code: ErrorCode.PI_DISCONNECTED, message: "" }).statusCode).toBe(503);
      expect(new GatewayError({ code: ErrorCode.ADAPTER_UNREACHABLE, message: "" }).statusCode).toBe(503);
      expect(new GatewayError({ code: ErrorCode.INTERNAL, message: "" }).statusCode).toBe(500);
      expect(new GatewayError({ code: ErrorCode.CONFIG_ERROR, message: "" }).statusCode).toBe(500);
    });

    it("serializes to a clean JSON envelope without secrets", () => {
      const err = new GatewayError({
        code: ErrorCode.VALIDATION,
        message: "Missing field: name",
        correlationId: "corr-1",
        details: { field: "name", constraint: "required" },
      });
      const json = err.toJSON();
      expect(json).toEqual({
        error: "VALIDATION",
        message: "Missing field: name",
        correlationId: "corr-1",
        details: { field: "name", constraint: "required" },
      });
      // No stack trace in the API response
      expect(json).not.toHaveProperty("stack");
    });
  });

  describe("registerErrorHandler", () => {
    it("handles GatewayError with proper structured response", async () => {
      const app = Fastify({ logger: false });
      registerErrorHandler(app);

      app.get("/test-gw-error", async () => {
        throw new GatewayError({
          code: ErrorCode.RUNTIME_UNREACHABLE,
          message: "Cannot reach runtime",
          correlationId: "corr-1",
        });
      });

      const response = await app.inject({ method: "GET", url: "/test-gw-error" });
      expect(response.statusCode).toBe(503);
      const body = JSON.parse(response.body);
      expect(body.error).toBe("RUNTIME_UNREACHABLE");
      expect(body.message).toBe("Cannot reach runtime");
      expect(body.correlationId).toBe("corr-1");
    });

    it("wraps unknown errors as INTERNAL", async () => {
      const app = Fastify({ logger: false });
      registerErrorHandler(app);

      app.get("/test-unknown-error", async () => {
        throw new Error("Boom!");
      });

      const response = await app.inject({ method: "GET", url: "/test-unknown-error" });
      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe("INTERNAL");
      expect(body.message).toBe("An unexpected internal error occurred.");
      // Must never leak internal error messages
      expect(body.message).not.toContain("Boom");
    });

    it("handles Fastify validation errors as VALIDATION", async () => {
      const app = Fastify({ logger: false });
      registerErrorHandler(app);

      app.post("/test-validation", {
        schema: {
          body: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
          },
        },
      }, async () => ({ ok: true }));

      const response = await app.inject({
        method: "POST",
        url: "/test-validation",
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe("VALIDATION");
    });

    // A 4xx error's message is passed on; one that said where the library is
    // on the machine said it to the client (#255).
    it("takes the library's place out of any message it passes on", async () => {
      const root = "/srv/studio-library";
      const app = Fastify({ logger: false });
      registerErrorHandler(app, { libraryRoots: [root] });
      app.get("/refused", async () => {
        throw Object.assign(new Error(`cannot open ${root}/kitchen/notes/a.md`), { statusCode: 400 });
      });
      app.get("/gateway-error", async () => {
        throw new GatewayError({ code: ErrorCode.FORBIDDEN, message: `${root}/kitchen is not yours`, details: { where: `${root}/kitchen` } });
      });
      const refused = await app.inject({ method: "GET", url: "/refused" });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().message).toBe("cannot open kitchen/notes/a.md");
      const gateway = await app.inject({ method: "GET", url: "/gateway-error" });
      expect(gateway.json()).toMatchObject({ message: "kitchen is not yours", details: { where: "kitchen" } });
      expect(refused.body + gateway.body).not.toContain(root);
    });

    describe("an error that carries a 4xx status (#243, #198)", () => {
      function appWithLog(bodyLimit?: number) {
        const lines: Array<Record<string, unknown>> = [];
        const stream = { write: (line: string) => { lines.push(JSON.parse(line)); } };
        const app = Fastify({ logger: { level: "info", stream }, ...(bodyLimit ? { bodyLimit } : {}) });
        registerErrorHandler(app);
        app.put("/body", async (request) => ({ got: request.body }));
        return { app, unhandled: () => lines.filter((line) => line.msg === "Unhandled error") };
      }

      it("a body that is not JSON answers 400 BAD_REQUEST and is not logged as unhandled", async () => {
        const { app, unhandled } = appWithLog();
        const res = await app.inject({ method: "PUT", url: "/body", headers: { "content-type": "application/json" }, payload: "{not json" });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ error: "BAD_REQUEST" });
        expect(res.json().correlationId).toBeTruthy();
        expect(unhandled()).toEqual([]);
      });

      it("a body over the limit answers 413 PAYLOAD_TOO_LARGE with the limit", async () => {
        const { app, unhandled } = appWithLog(64);
        const res = await app.inject({ method: "PUT", url: "/body", payload: { text: "x".repeat(100) } });
        expect(res.statusCode).toBe(413);
        expect(res.json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE", details: { limit: 64 } });
        expect(unhandled()).toEqual([]);
      });

      it("a content type no parser takes answers 415", async () => {
        const { app } = appWithLog();
        const res = await app.inject({ method: "PUT", url: "/body", headers: { "content-type": "application/x-nothing" }, payload: "x" });
        expect(res.statusCode).toBe(415);
        expect(res.json().error).toBe("UNSUPPORTED_MEDIA_TYPE");
      });

      it("a plugin's own status is kept, and a 5xx it carries is still INTERNAL", async () => {
        const { app, unhandled } = appWithLog();
        app.get("/range", async () => { throw Object.assign(new Error("Range Not Satisfiable"), { statusCode: 416 }); });
        app.get("/teapot", async () => { throw Object.assign(new Error("odd"), { statusCode: 418 }); });
        app.get("/upstream", async () => { throw Object.assign(new Error("secret detail"), { statusCode: 502 }); });
        expect((await app.inject({ method: "GET", url: "/range" })).json()).toMatchObject({ error: "RANGE_NOT_SATISFIABLE" });
        const teapot = await app.inject({ method: "GET", url: "/teapot" });
        expect([teapot.statusCode, teapot.json().error]).toEqual([418, "BAD_REQUEST"]);
        const upstream = await app.inject({ method: "GET", url: "/upstream" });
        expect([upstream.statusCode, upstream.json().error]).toEqual([500, "INTERNAL"]);
        expect(upstream.body).not.toContain("secret");
        expect(unhandled()).toHaveLength(1);
      });
    });
  });
});
