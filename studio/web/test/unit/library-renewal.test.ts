// A signed address is asked again before it ends, and what is drawn is given
// the new one, while the view stays open (#221, ADR-0071). It was renewed
// only when a template asked libraryUrl again, which a drawn view never does:
// a video left open past its signature's end had its next range refused.
// The clock is a fake; the gateway is a stand-in; nothing here calls
// libraryUrl to make it happen.

import { afterEach, beforeEach, expect, test, vi } from "vitest";

const BASE = "http://gateway.test";
const asked: string[][] = [];
/** Whether the stand-in gateway refuses to sign (stopped, or the credential changed). */
let refusing = false;
vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({
    baseUrl: BASE,
    token: "",
    fetchJSON: async (_url: string, init: { body: string }) => {
      const { paths, life } = JSON.parse(init.body) as { paths: string[]; life: number };
      asked.push(paths);
      if (refusing) throw new Error("Gateway 401: UNAUTHORIZED");
      const expires = Math.floor(Date.now() / 1000) + life;
      return { expires, signed: paths.map((path) => ({ path, url: `${path}?exp=${expires}&sig=${"s".repeat(43)}` })) };
    },
  }),
}));

const signing = await import("$lib/library-signing.svelte.ts");

/** An element of the document: its `src` attribute, and for a media element its place and whether it plays. */
class Drawn extends EventTarget {
  attributes = new Map<string, string>();
  currentTime = 0;
  paused = true;
  ended = false;
  constructor(readonly tagName: string, src: string) { super(); this.attributes.set("src", src); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    // As a browser does: a new src loads the element again from its start, paused.
    this.currentTime = 0;
    this.paused = true;
  }
  play() { this.paused = false; return Promise.resolve(); }
}

let drawn: Drawn[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  asked.length = 0;
  refusing = false;
  drawn = [];
  vi.stubGlobal("document", { querySelectorAll: () => drawn });
});
afterEach(() => {
  signing.forgetLibrarySignatures();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const RENDER = "/library/tide/output/render.mp4";
const POSTER = "/library/tide/output/poster.jpg";

test("before a signature ends, it is asked again and every element drawn with it is given the new address", async () => {
  const first = await signing.signLibraryUrls([RENDER, POSTER]);
  expect(asked).toHaveLength(1);
  const video = new Drawn("VIDEO", first.get(RENDER)!);
  const poster = new Drawn("IMG", first.get(POSTER)!);
  const other = new Drawn("IMG", `${BASE}/library/tide/elsewhere.jpg?exp=1&sig=${"x".repeat(43)}`);
  drawn = [video, poster, other];
  video.currentTime = 42;
  video.paused = false;

  // Until RENEW_BEFORE_SECONDS before its end, nothing is asked.
  await vi.advanceTimersByTimeAsync((signing.SIGNATURE_LIFE_SECONDS - signing.RENEW_BEFORE_SECONDS) * 1000 - 1000);
  expect(asked).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(2000);
  expect(asked).toHaveLength(2);
  expect(asked[1]!.sort()).toEqual([POSTER, RENDER]);
  const renewedVideo = video.getAttribute("src")!;
  expect(renewedVideo).not.toBe(first.get(RENDER));
  expect(renewedVideo).toMatch(new RegExp(`^${BASE}${RENDER}\\?exp=`));
  expect(poster.getAttribute("src")).not.toBe(first.get(POSTER));
  expect(other.getAttribute("src")).toContain("elsewhere.jpg?exp=1&");
  // The next draw of the path answers the new address, with nothing asked.
  expect(signing.libraryUrl(RENDER)).toBe(renewedVideo);
  expect(asked).toHaveLength(2);

  // The video, loaded again from its start by its new src, is put back where it was, playing.
  expect(video.currentTime).toBe(0);
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(video.currentTime).toBe(42);
  expect(video.paused).toBe(false);

  // And the next renewal is set for the new signature's end.
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000);
  expect(asked).toHaveLength(3);
});

test("a paused video is put back where it was, and stays paused", async () => {
  const first = await signing.signLibraryUrls([RENDER]);
  const video = new Drawn("VIDEO", first.get(RENDER)!);
  drawn = [video];
  video.currentTime = 7;
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000);
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(video.currentTime).toBe(7);
  expect(video.paused).toBe(true);
});

// A renewal the gateway refuses is tried again once a RETRY_AFTER_MS, not at
// once: it looped as fast as the request could fail while the gateway was down.
test("a refused renewal is asked again once a while, and resumes when the gateway answers", async () => {
  const first = await signing.signLibraryUrls([RENDER]);
  const video = new Drawn("VIDEO", first.get(RENDER)!);
  drawn = [video];
  refusing = true;
  // To the renewal, then five retry periods more.
  await vi.advanceTimersByTimeAsync((signing.SIGNATURE_LIFE_SECONDS - signing.RENEW_BEFORE_SECONDS) * 1000);
  expect(asked).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5 * signing.RETRY_AFTER_MS);
  expect(asked.length).toBeLessThanOrEqual(2 + 5);
  expect(asked.length).toBeGreaterThanOrEqual(2 + 4);
  refusing = false;
  const before = asked.length;
  await vi.advanceTimersByTimeAsync(signing.RETRY_AFTER_MS);
  expect(asked).toHaveLength(before + 1);
  expect(video.getAttribute("src")).not.toBe(first.get(RENDER));
  // Renewed: nothing more is asked until the new signature nears its end.
  await vi.advanceTimersByTimeAsync(10 * signing.RETRY_AFTER_MS);
  expect(asked).toHaveLength(before + 1);
});

test("a signature that ran out while the gateway refused is renewed when it answers again", async () => {
  const first = await signing.signLibraryUrls([RENDER]);
  const video = new Drawn("VIDEO", first.get(RENDER)!);
  drawn = [video];
  refusing = true;
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000 + 10 * 60 * 1000);
  // Fifteen minutes of refusals: one ask a retry period at most.
  expect(asked.length).toBeLessThanOrEqual(2 + (15 * 60 * 1000) / signing.RETRY_AFTER_MS);
  refusing = false;
  await vi.advanceTimersByTimeAsync(signing.RETRY_AFTER_MS);
  expect(video.getAttribute("src")).toMatch(new RegExp(`^${BASE}${RENDER}\\?exp=`));
  expect(video.getAttribute("src")).not.toBe(first.get(RENDER));
  expect(signing.libraryUrl(RENDER)).toBe(video.getAttribute("src"));
});

// A path no element shows and nothing has asked for a signature's life is
// forgotten, not renewed for as long as the tab is open.
test("a signature no element shows and nothing asked for a while is forgotten at its renewal", async () => {
  const OLD = "/library/tide/output/old-take.wav";
  const first = await signing.signLibraryUrls([RENDER, OLD]);
  drawn = [new Drawn("VIDEO", first.get(RENDER)!)];
  // The first renewal comes within a signature's life of the ask: both are renewed.
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000);
  expect(asked[1]!.sort()).toEqual([OLD, RENDER].sort());
  // The next: OLD is shown by nothing and was not asked since; only RENDER is renewed.
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000);
  expect(asked[2]).toEqual([RENDER]);
});

test("a poster is given its new address too", async () => {
  const first = await signing.signLibraryUrls([RENDER, POSTER]);
  const video = new Drawn("VIDEO", first.get(RENDER)!);
  video.setAttribute("poster", first.get(POSTER)!);
  drawn = [video];
  await vi.advanceTimersByTimeAsync(signing.SIGNATURE_LIFE_SECONDS * 1000);
  expect(video.getAttribute("poster")).toMatch(new RegExp(`^${BASE}${POSTER}\\?exp=`));
  expect(video.getAttribute("poster")).not.toBe(first.get(POSTER));
});
