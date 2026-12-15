// The episode view's stale stages come from the unit's status (#212). It
// asked a staleness route that always answered that nothing was stale, so no
// stage was ever shown stale. That route is gone.

import { expect, test, vi } from "vitest";

vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({ baseUrl: "http://127.0.0.1:5198" }),
  onGatewayEvent: () => () => {},
}));

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
});
const { episode } = await import("$lib/episode-store.svelte.ts");

test("a stage the unit's status says is stale is shown stale, with no staleness route asked", async () => {
  const asked: string[] = [];
  const client = {
    baseUrl: "http://127.0.0.1:5198",
    async getEpisode() {
      return { slug: "ep1", title: null, status: "running", pipeline: "narrated", scenes: [], stages: [
        { id: "script", name: "Script", status: "completed", dependsOn: [] },
        { id: "narration", name: "Narration", status: "completed", dependsOn: ["script"] },
      ] };
    },
    async fetchJSON(path: string) {
      asked.push(path);
      if (path.endsWith("/status")) {
        return { ok: true, data: { pipeline: "narrated", source: "journal", stages: [
          { stageId: "script", state: "completed" },
          { stageId: "narration", state: "stale", stateReason: "script re-ran" },
        ] } };
      }
      throw new Error("404");
    },
  };
  await episode.loadFromGateway(client as never, "chan", "ser", "ep1");
  expect(episode.state).toMatchObject({ phase: "ready" });
  const shown = (episode.state as { episode: { stages: { id: string; stale: boolean }[]; staleCount: number; staleness: { stale: string[] }; title: string } }).episode;
  expect(shown.stages.map((s) => [s.id, s.stale])).toEqual([["script", false], ["narration", true]]);
  expect(shown.staleCount).toBe(1);
  expect(shown.staleness.stale).toEqual(["narration"]);
  expect(shown.title).toBe("ep1");
  expect(asked.some((p) => p.endsWith("/staleness"))).toBe(false);
});
