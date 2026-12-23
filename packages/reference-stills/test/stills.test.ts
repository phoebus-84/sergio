import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStills, stillExtension, type StillsProvider } from "../src/index.js";
import { FAKE_HOST, fakeFetch, fakePicture, fakeStills, waitingStills } from "../src/testing.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "stills-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const stills = (registry: readonly StillsProvider[] = [fakeStills], fetch = fakeFetch()) => createStills({ userAgent: "test/1", fetch, minIntervalMs: 0, sleep: async () => {}, registry });

describe("searching stills", () => {
  it("finds by words, film, director, cinematographer and year, each with its page, its preview and the credits", async () => {
    const ids = async (query: Parameters<ReturnType<typeof stills>["search"]>[0]) => (await stills().search(query)).stills.map((still) => still.id);
    expect(await ids({ words: "lamp" })).toEqual(["ferry-1"]);
    expect(await ids({ film: "night ferry" })).toEqual(["ferry-1", "ferry-2"]);
    expect(await ids({ director: "lenz" })).toEqual(["salt-1"]);
    expect(await ids({ cinematographer: "vail", year: 1975 })).toEqual(["ferry-1", "ferry-2"]);
    const { stills: [found] } = await stills().search({ words: "lamp" });
    expect(found).toMatchObject({ provider: "fake-stills", pageUrl: `https://${FAKE_HOST}/films/ferry-1`, previewUrl: expect.any(String), film: { title: "The Night Ferry", director: "Ada Rowe", cinematographer: "Tom Vail", year: 1975 } });
  });

  it("says what a provider did not look at, and does not ask one that can look for nothing given", async () => {
    expect((await stills().search({ film: "salt", genre: "western" })).asked).toEqual([{ provider: "fake-stills", ignored: ["genre"] }]);
    const none = await stills().search({ genre: "western" });
    expect(none).toMatchObject({ stills: [], asked: [], notAsked: [{ provider: "fake-stills", why: expect.stringContaining("searched by words, film") }] });
    await expect(stills().search({ words: "  " })).rejects.toMatchObject({ code: "empty-query" });
  });

  it("goes on when one provider fails, or answers what is no still, and says so", async () => {
    const broken: StillsProvider = { ...fakeStills, id: "broken", label: "Broken", search: async () => { throw new Error("it is down"); } };
    const odd: StillsProvider = { ...fakeStills, id: "odd", label: "Odd", search: async () => [{ provider: "odd", id: "1", film: { title: "X" }, pageUrl: "javascript:alert(1)" }] };
    const found = await stills([broken, odd, fakeStills]).search({ words: "lamp" });
    expect(found.stills.map((still) => still.id)).toEqual(["ferry-1"]);
    expect(found.errors.map((e) => e.provider)).toEqual(["broken", "odd"]);
  });
});

describe("saving a still", () => {
  it("reads it again, downloads it and measures it", async () => {
    const got = await stills().save("fake-stills", "ferry-2", { dir, name: "wet-glass" });
    expect(got).toMatchObject({ width: 1920, height: 1080, mime: "image/png", still: { film: { title: "The Night Ferry" } } });
    expect(readFileSync(got.file)).toEqual(fakePicture(1920, 1080, "ferry-2"));
    expect(stillExtension(got.mime)).toBe(".png");
  });

  it("downloads from no host but the provider's, no more than the limit, and only a picture; nothing is left of a refusal", async () => {
    const asked: string[] = [];
    const elsewhere: StillsProvider = { ...fakeStills, item: async (id, http) => ({ ...(await fakeStills.item(id, http)), imageUrl: "https://127.0.0.1/secret.png" }) };
    await expect(stills([elsewhere], fakeFetch(asked)).save("fake-stills", "ferry-1", { dir, name: "a" })).rejects.toThrow(/allowlist/);
    expect(asked).toEqual([]);
    await expect(stills().save("fake-stills", "ferry-1", { dir, name: "a", maxBytes: 10 })).rejects.toMatchObject({ code: "too-large" });
    const page = (async () => new Response("<html>sign in</html>", { headers: { "content-type": "image/png" } })) as typeof fetch;
    await expect(stills([fakeStills], page).save("fake-stills", "ferry-1", { dir, name: "a" })).rejects.toMatchObject({ code: "wrong-type" });
    await expect(stills().save("fake-stills", "ferry-1", { dir, name: "../a" })).rejects.toThrow(/not a file name/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("a provider that cannot be asked yet", () => {
  it("is declared, is never asked, and says what must be found out first", async () => {
    const own = stills([waitingStills]);
    expect(own.providers()).toEqual([expect.objectContaining({ id: "waiting-stills", ready: false, unverified: waitingStills.unverified })]);
    const found = await own.search({ film: "anything" });
    expect(found).toMatchObject({ stills: [], asked: [], errors: [], notAsked: [{ provider: "waiting-stills", why: expect.stringMatching(/cannot be asked yet.*terms.*robots/) }] });
    await expect(own.save("waiting-stills", "1", { dir, name: "a" })).rejects.toMatchObject({ code: "not-ready" });
  });
});

describe("a provider's own pace", () => {
  /** A clock nobody waits for: sleeping moves it. */
  const made = (more: { minIntervalMs?: number } = {}, answers: (url: string, n: number) => Response | Promise<Response> = (url) => fakeFetch()(url)) => {
    let time = 0;
    const sent: { url: string; at: number }[] = [];
    const now = () => time;
    const options = {
      userAgent: "test/1", now, sleep: async (ms: number) => { time += ms; }, ...more,
      fetch: (async (url: string) => { sent.push({ url, at: time }); return answers(url, sent.length); }) as typeof fetch,
    };
    return { options, sent, gaps: () => sent.slice(1).map(({ at }, i) => at - sent[i]!.at), pass: (ms: number) => { time += ms; } };
  };
  const slow: StillsProvider = { ...fakeStills, minIntervalMs: 1000, search: async (query, options, http) => { await http.json(`https://${FAKE_HOST}/search`, { cache: false }); return fakeStills.search(query, options, http); } };
  const list = (url: string) => (url.endsWith("/search") ? Response.json([]) : fakeFetch()(url));

  it("is held between a search, a save and another search, and nobody waits when the time has passed", async () => {
    const clock = made({}, list);
    const own = createStills({ ...clock.options, registry: [slow] });
    await own.search({ words: "lamp" });
    await own.save("fake-stills", "ferry-1", { dir, name: "a" });
    await own.search({ words: "lamp" });
    clock.pass(5000);
    await own.search({ words: "lamp" });
    expect(clock.gaps()).toEqual([1000, 1000, 5000]);
  });

  it("is one for two that ask at once in a process, and for a retry and a redirect", async () => {
    const clock = made({}, list);
    const two = [createStills({ ...clock.options, registry: [slow] }), createStills({ ...clock.options, registry: [slow] })];
    await Promise.all([two[0]!, two[1]!, two[0]!].map((one) => one.search({ words: "lamp" })));
    expect(clock.sent).toHaveLength(3);
    expect(Math.min(...clock.gaps())).toBeGreaterThanOrEqual(1000);

    const moved = made({}, (url, n) => (n === 1 ? new Response(null, { status: 503, headers: { "retry-after": "0" } })
      : n === 2 ? new Response(null, { status: 302, headers: { location: `https://${FAKE_HOST}/large/ferry-2.png` } }) : fakeFetch()(url)));
    await createStills({ ...moved.options, registry: [slow] }).save("fake-stills", "ferry-1", { dir, name: "b" });
    expect(moved.sent.map(({ url }) => url.split("/").at(-1))).toEqual(["ferry-1.png", "ferry-1.png", "ferry-2.png"]);
    expect(Math.min(...moved.gaps())).toBeGreaterThanOrEqual(1000);
  });

  it("may be made slower by whoever asks, and never faster", async () => {
    for (const [minIntervalMs, gap] of [[0, 1000], [4000, 4000]] as const) {
      const clock = made({ minIntervalMs }, list);
      const own = createStills({ ...clock.options, registry: [slow] });
      for (let n = 0; n < 3; n++) await own.search({ words: "lamp" });
      expect(clock.gaps()).toEqual([gap, gap]);
    }
  });
});
