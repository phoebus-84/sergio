import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStills, filmGrab, PROVIDERS, stillExtension, type StillsProvider } from "../src/index.js";
import { FAKE_HOST, fakeFetch, fakePicture, fakeStills } from "../src/testing.js";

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

describe("film-grab, which is unfinished", () => {
  it("is declared, is never asked, and says what must be found out first", async () => {
    expect(PROVIDERS).toEqual([filmGrab]);
    const asked: string[] = [];
    const own = createStills({ userAgent: "test/1", fetch: fakeFetch(asked) });
    expect(own.providers()).toEqual([expect.objectContaining({ id: "film-grab", ready: false, unverified: filmGrab.unverified })]);
    const found = await own.search({ film: "anything" });
    expect(found).toMatchObject({ stills: [], asked: [], errors: [], notAsked: [{ provider: "film-grab", why: expect.stringMatching(/cannot be asked yet.*terms.*robots/) }] });
    await expect(own.save("film-grab", "1", { dir, name: "a" })).rejects.toMatchObject({ code: "not-ready" });
    expect(asked).toEqual([]);
  });
});
