import { beforeEach, expect, test, vi } from "vitest";

/* The store asks the gateway for a page of a unit's journal; here the
   gateway answers like the journal's route (#228), or refuses like it. */
const requests: string[] = [];
let answer: () => unknown = () => ({});

vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({
    fetchJSON: async (url: string) => {
      requests.push(url);
      return answer();
    },
  }),
}));

const { journal, JOURNAL_PAGE } = await import("$lib/journal-store.svelte.ts");

const event = (id: string, type: string) => ({
  id, type, timestamp: "2026-01-01T10:00:00.000Z", actor: "runtime", schemaVersion: "v1alpha1",
  episodeRef: { channel: "acme", series: "s", episode: "e" }, data: {},
});

beforeEach(() => {
  requests.length = 0;
  journal.clear();
});

test("reads a bounded page, and keeps the count of lines that are no event and whether there are older ones", async () => {
  answer = () => ({
    unit: "acme/s/e", events: [event("evt_1", "stage-leased"), event("evt_2", "stage-failed")], earlier: "evt_1", malformed: 2,
  });
  await journal.load("acme/s/e");
  expect(requests).toEqual([`/api/channels/acme/series/s/episodes/e/journal?limit=${JOURNAL_PAGE}`]);
  expect(JOURNAL_PAGE).toBeLessThanOrEqual(200);
  expect(journal.entries.map((e) => [e.id, e.level])).toEqual([["evt_1", "INFO"], ["evt_2", "ERROR"]]);
  expect(journal.malformed).toBe(2);
  expect(journal.more).toBe(true);
  expect(journal.error).toBeNull();
});

test("a journal the gateway cannot read is an error, not an empty journal", async () => {
  answer = () => ({ unit: "acme/s/e", events: [event("evt_1", "stage-leased")], earlier: null, malformed: 1 });
  await journal.load("acme/s/e");
  answer = () => {
    throw new Error("The journal of acme/s/e cannot be read: EISDIR.");
  };
  await journal.load("acme/s/e");
  expect(journal.error).toMatch(/cannot be read: EISDIR/);
  expect(journal.entries).toEqual([]);
  expect(journal.malformed).toBe(0);
  expect(journal.more).toBe(false);
});
