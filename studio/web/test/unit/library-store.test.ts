import { expect, test } from "vitest";
import { library } from "$lib/library-store.svelte.ts";
import { buildFixtureTree, DEFAULT_FIXTURE, EMPTY_FIXTURE } from "$lib/fixtures";

test("initial state is loading", () => {
  expect(library.phase).toBe("loading");
});

test("loadFixture sets ready state", () => {
  const tree = buildFixtureTree(DEFAULT_FIXTURE);
  library.loadFixture(tree);
  expect(library.phase).toBe("ready");
  expect(library.tree.channels.length).toBe(2);
});

test("loadFixture with empty tree sets empty state", () => {
  library.loadFixture(buildFixtureTree(EMPTY_FIXTURE));
  expect(library.phase).toBe("empty");
});

test("loadError sets error state", () => {
  library.loadError("connection refused");
  expect(library.phase).toBe("error");
  expect(library.message).toBe("connection refused");
});

test("select updates selectedEpisode", () => {
  library.loadFixture(buildFixtureTree(DEFAULT_FIXTURE));
  library.select("tech-explainer", "how-it-works", "ep-02-memory");
  expect(library.selectedEpisode).toBe("tech-explainer/how-it-works/ep-02-memory");
});

test("a series that goes away while the library is read is left out, not an error (#200)", async () => {
  const { GatewayClientError } = await import("$contracts/client");
  const client = {
    listChannels: async () => [{ slug: "kitchen", name: "Kitchen" }],
    listSeries: async () => [{ slug: "basics", name: "Basics" }, { slug: "gone", name: "Gone" }],
    listEpisodes: async (_channel: string, series: string) => {
      if (series === "gone") throw new GatewayClientError(404, "SERIES_NOT_FOUND", "There is no series gone.", "c-1");
      return [];
    },
  };

  await library.loadFromGateway(client as never);

  expect(library.phase).toBe("ready");
  expect(library.tree.channels[0]?.series.map((s) => s.slug)).toEqual(["basics"]);
});

test("a refusal that is not a 404 still fails the reading", async () => {
  const { GatewayClientError } = await import("$contracts/client");
  const client = {
    listChannels: async () => [{ slug: "kitchen", name: "Kitchen" }],
    listSeries: async () => { throw new GatewayClientError(500, "INTERNAL", "Something went wrong.", "c-2"); },
    listEpisodes: async () => [],
  };

  await library.loadFromGateway(client as never);

  expect(library.phase).toBe("error");
});
