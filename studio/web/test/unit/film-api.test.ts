import { afterEach, expect, test, vi } from "vitest";

vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({ baseUrl: "http://gateway.test", token: null }),
}));

const { filmApi, FilmApiError } = await import("$lib/film-api");

afterEach(() => {
  vi.unstubAllGlobals();
});

function answering(status: number, body: unknown): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })));
}

test("a refusal's problems are read from its details, where the gateway puts them (ADR-0078)", async () => {
  const problem = { code: "clip-overlap", path: "/tracks/0/clips/1", message: "Two clips overlap.", severity: "error" };
  answering(422, {
    error: "invalid-cut",
    message: "The cut does not hold.",
    correlationId: "c-1",
    details: { problems: [problem] },
  });

  const refused = await filmApi("/api/films/f/units/_/_/cut", { method: "PUT", body: {} }).catch((error: unknown) => error);

  expect(refused).toBeInstanceOf(FilmApiError);
  expect(refused).toMatchObject({ status: 422, code: "invalid-cut", message: "The cut does not hold.", problems: [problem] });
});

test("a refusal with no details has no problems", async () => {
  answering(404, { error: "no-unit", message: "There is no such unit.", correlationId: "c-2" });

  const refused = await filmApi("/api/films/f/units/x/_/cut").catch((error: unknown) => error);

  expect(refused).toMatchObject({ status: 404, code: "no-unit", problems: [] });
});
