// What is asked goes only where its provider says, over https, and a key stays with its host.

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive } from "../src/archive.js";
import { PublicFetchError } from "@av/public-fetch";
import { createHttp, type ArchiveHttp } from "../src/http.js";
import { licenceFromName } from "../src/licence.js";
import { createMapillary } from "../src/mapillary-api.js";
import { PROVIDERS } from "../src/providers/index.js";
import type { ArchiveItem, MediaType, Provider } from "../src/types.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "archive-hosts-")); dirs.push(dir); return dir; };

const KEY = "a-secret-key-0123456789";
type Asked = { url: string; method: string; headers: Record<string, string>; body?: unknown };
/** A web that answers by address; what it was asked, in order. */
function web(answer: (url: string) => Response) {
  const asked: Asked[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    asked.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, ...(init.body ? { body: init.body } : {}) });
    const response = answer(url);
    // As fetch does: followed here, out of sight, unless it is told not to.
    const location = response.headers.get("location");
    return location && init.redirect === "follow" ? fetch(new URL(location, url).href, init) : response;
  }) as typeof globalThis.fetch;
  return { fetch, asked, hosts: () => asked.map(({ url }) => new URL(url).host) };
}
const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const quiet = { userAgent: "test", minIntervalMs: 0, sleep: async () => undefined };
const refused = { code: "host-refused" };

const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(200)]);
const record = (over: Partial<ArchiveItem> = {}): ArchiveItem => ({ provider: "fake", id: "1", mediaType: "audio", title: "Wind", landingUrl: "https://fake.example/1", fileUrl: "https://files.example/a.mp3",
  licence: licenceFromName("CC0")!, attribution: "Wind", raw: {}, ...over });
const fake = (over: Partial<Provider> = {}): Provider => ({ id: "fake", label: "Fake", mediaTypes: ["audio"], hosts: ["api.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true,
  search: async (_q, _o, http) => { await http.json("https://api.example/search"); return [record()]; },
  item: async () => record(), ...over });

describe("every provider", () => {
  it.each(PROVIDERS.map((p) => [p.id, p] as const))("%s names the hosts it is asked at, and those its files are on", (_id, provider) => {
    expect(provider.hosts.length).toBeGreaterThan(0);
    const files = provider.downloadHosts;
    if (files !== "any-public") expect(files.length).toBeGreaterThan(0);
    for (const host of [...provider.hosts, ...(files === "any-public" ? [] : files)]) expect(host).toMatch(/^\.?([a-z0-9-]+\.)+[a-z]+$/);
  });

  it("downloads from any public host only where it gathers what others keep", () => {
    expect(PROVIDERS.filter((p) => p.downloadHosts === "any-public").map((p) => p.id)).toEqual(["openverse", "illustrations"]);
  });

  it("does not load when it names none", () => {
    for (const missing of [{ hosts: undefined }, { hosts: [] }, { downloadHosts: undefined }, { downloadHosts: [] }, { downloadHosts: "anywhere" }]) {
      expect(() => createArchive({ ...quiet, registry: [fake(missing as never)] }), JSON.stringify(missing)).toThrow(/Fake.*hosts/);
    }
  });

  // Whatever a provider asks first is answered with a redirect: nothing after it may leave its hosts.
  it.each(PROVIDERS.map((p) => [p.id, p] as const))("%s is asked nowhere else, whatever sends it there", async (_id, provider) => {
    const key = provider.keyEnv ? { env: { [provider.keyEnv]: KEY } } : { env: {} };
    for (const location of ["https://elsewhere.example/x", "http://127.0.0.1/x", `http://${provider.hosts[0]}/x`, "https://169.254.169.254/x"]) {
      for (const mediaType of provider.mediaTypes as MediaType[]) {
        const { fetch, asked } = web(() => to(location));
        const found = await createArchive({ ...quiet, ...key, registry: [provider], fetch }).search("storm", { mediaType });
        expect(found.candidates).toEqual([]);
        expect(asked.length).toBeGreaterThan(0);
        for (const { url } of asked) expect([new URL(url).protocol, provider.hosts.includes(new URL(url).hostname)], url).toEqual(["https:", true]);
        // The Met leaves out an object that fails; its search itself is refused as the others'.
        expect(found.errors).toEqual([{ provider: provider.id, message: expect.stringContaining(new URL(location).hostname) }]);
      }
    }
  });
});

describe("a search", () => {
  const json = (answer: (url: string) => Response, url = "https://api.example/a", options?: Parameters<ArchiveHttp["json"]>[1]) => {
    const w = web(answer);
    return { ...w, asking: createHttp({ ...quiet, fetch: w.fetch }).json(url, options) };
  };

  it("that names no hosts is asked only of the one it starts at", async () => {
    const within = json((url) => (url.endsWith("/a") ? to("/b") : Response.json({ ok: 1 })));
    await expect(within.asking).resolves.toEqual({ ok: 1 });
    const out = json(() => to("https://other.example/b"));
    await expect(out.asking).rejects.toMatchObject({ ...refused, message: expect.stringContaining("other.example") });
    expect(out.hosts()).toEqual(["api.example"]);
  });

  it("is over https, first address and every hop, wherever it may go", async () => {
    for (const allowedHosts of [undefined, ["api.example"], "any-public" as const]) {
      const first = json(() => Response.json({}), "http://api.example/a", { allowedHosts });
      await expect(first.asking).rejects.toMatchObject({ ...refused, message: expect.stringContaining("https") });
      expect(first.asked).toEqual([]);
      const hop = json(() => to("http://api.example/b"), undefined, { allowedHosts });
      await expect(hop.asking).rejects.toMatchObject(refused);
      expect(hop.asked).toHaveLength(1);
    }
  });

  it("follows five hops at most", async () => {
    const hops = (n: number) => json((url) => { const at = Number(new URL(url).pathname.slice(1)); return at < n ? to(`/${at + 1}`) : Response.json({ at }); }, "https://api.example/0");
    await expect(hops(5).asking).resolves.toEqual({ at: 5 });
    const endless = hops(6);
    await expect(endless.asking).rejects.toThrow(/redirect/);
    expect(endless.asked).toHaveLength(6);
  });

  it("sent as a POST is followed as fetch follows one", async () => {
    for (const [status, method, body] of [[301, "GET"], [302, "GET"], [303, "GET"], [307, "POST", '{"q":1}'], [308, "POST", '{"q":1}']] as const) {
      const post = json((url) => (url.endsWith("/a") ? to("/b", status) : Response.json({})), undefined, { method: "POST", body: { q: 1 } });
      await post.asking;
      expect([post.asked[1]!.method, post.asked[1]!.body, "Content-Type" in post.asked[1]!.headers], String(status)).toEqual([method, body, method === "POST"]);
    }
  });

  it("from a cache is held too: what may not be asked is not answered", async () => {
    const w = web(() => Response.json({ ok: 1 }));
    const http = createHttp({ ...quiet, fetch: w.fetch, cacheDir: temp() });
    await http.json("https://api.example/a");
    await expect(http.json("https://api.example/a", { allowedHosts: ["other.example"] })).rejects.toMatchObject(refused);
  });

  it("says nothing of an answer it could not read", async () => {
    const error = await json(() => new Response("inside: secret page")).asking.catch((e: Error) => e);
    expect((error as Error).message).not.toContain("inside");
  });
});

describe("a download", () => {
  const fetching = (answer: (url: string) => Response, over: Partial<Provider> = {}) => {
    const w = web(answer);
    const dir = temp();
    return { ...w, dir, got: createArchive({ ...quiet, fetch: w.fetch, registry: [fake(over)] }).fetch("fake", "1", { dir, name: "wind" }) };
  };
  const file = () => new Response(mp3, { headers: { "content-type": "audio/mpeg" } });

  it("goes only to the hosts named, and leaves nothing when it is sent elsewhere", async () => {
    await expect(fetching(file).got).resolves.toMatchObject({ mime: "audio/mpeg" });
    for (const f of [fetching(() => to("https://elsewhere.example/a.mp3")), fetching(file, { item: async () => record({ fileUrl: "https://elsewhere.example/a.mp3" }) })]) {
      await expect(f.got).rejects.toMatchObject({ ...refused, message: expect.stringContaining("elsewhere.example") });
      expect(f.hosts()).not.toContain("elsewhere.example");
      expect(readdirSync(f.dir)).toEqual([]);
    }
  });

  it("from any public host is still over https and to a public address, every hop", async () => {
    const any = { downloadHosts: "any-public" as const };
    const good = fetching((url) => (url.startsWith("https://files.example") ? to("https://cdn.example/a.mp3") : file()), any);
    await expect(good.got).resolves.toMatchObject({ mime: "audio/mpeg" });
    for (const location of ["http://cdn.example/a.mp3", "https://10.0.0.1/a.mp3", "https://[::1]/a.mp3", "ftp://cdn.example/a.mp3", "https://user:pass@cdn.example/a.mp3"]) {
      const sent = fetching(() => to(location), any);
      await expect(sent.got, location).rejects.toMatchObject(refused);
      expect(sent.asked).toHaveLength(1);
      expect(readdirSync(sent.dir)).toEqual([]);
    }
  });

  it("says of a file too large its address without what is asked in it", async () => {
    const f = fetching(() => new Response(mp3, { headers: { "content-length": String(1e12) } }), { item: async () => record({ fileUrl: `https://files.example/a.mp3?token=${KEY}` }) });
    const error = await f.got.catch((e: Error) => e);
    expect(error).toMatchObject({ code: "too-large" });
    expect((error as Error).message).not.toContain(KEY);
  });
});

describe("a key", () => {
  const hosts = ["api.example", "other.example"];
  const asking = (url: string, headers: Record<string, string> | undefined, location: string, key?: string) => {
    const w = web((at) => (at === url ? to(location) : Response.json({ said: KEY })));
    return { ...w, answer: createHttp({ ...quiet, fetch: w.fetch }).json(url, { headers, allowedHosts: hosts, ...(key ? { key } : {}) }) };
  };

  it("in the address is not taken to another host, though it is one of the provider's", async () => {
    for (const [url, key] of [[`https://api.example/a?api_key=${KEY}`], [`https://api.example/a?license=${KEY}`, KEY], [`https://api.example/${KEY}/a`, KEY]]) {
      const w = asking(url!, undefined, "https://other.example/b", key);
      const error = await w.answer.catch((e: Error) => e);
      expect(error).toMatchObject(refused);
      expect((error as Error).message).not.toContain(KEY);
      expect(w.hosts()).toEqual(["api.example"]);
      await expect(asking(url!, undefined, "/b", key).answer).resolves.toBeTruthy();
    }
  });

  it("in a header is left behind, whatever the header is called, and what is not a key goes on", async () => {
    for (const name of ["Authorization", "X-Api-Key", "xi-api-key"]) {
      const w = asking("https://api.example/a", { [name]: KEY, "Accept-Version": "v1" }, "https://other.example/b");
      await w.answer;
      expect(w.asked.map(({ headers }) => headers[name])).toEqual([KEY, undefined]);
      expect(w.asked[1]!.headers).toMatchObject({ "Accept-Version": "v1", "User-Agent": "test" });
      const same = asking("https://api.example/a", { [name]: KEY }, "/b");
      await same.answer;
      expect(same.asked[1]!.headers[name]).toBe(KEY);
    }
  });

  it("in a header is not given back to its host by a second hop", async () => {
    const w = web((url) => (url.endsWith("/a") ? to("https://other.example/b") : url.endsWith("/b") ? to("https://api.example/c") : Response.json({})));
    await createHttp({ ...quiet, fetch: w.fetch }).json("https://api.example/a", { headers: { Authorization: KEY }, allowedHosts: hosts });
    expect(w.asked.map(({ headers }) => headers.Authorization)).toEqual([KEY, undefined, undefined]);
  });

  it("in a header is not taken away by the address its host sends to", async () => {
    const w = asking("https://api.example/a", { Authorization: `Bearer ${KEY}` }, `https://other.example/b?was=${KEY}`);
    await expect(w.answer).rejects.toMatchObject(refused);
    expect(w.hosts()).toEqual(["api.example"]);
  });

  it("in a header of a download is left behind too", async () => {
    const w = web((url) => (url.endsWith("/a") ? to("https://other.example/b") : new Response(mp3)));
    await createHttp({ ...quiet, fetch: w.fetch }).download("https://api.example/a", join(temp(), "a"), { headers: { "X-Api-Key": KEY, Referer: "https://api.example/" }, allowedHosts: hosts });
    expect(w.asked.map(({ headers }) => [headers["X-Api-Key"], headers.Referer])).toEqual([[KEY, "https://api.example/"], [undefined, "https://api.example/"]]);
  });

  it("in the address of a download is not taken to another host", async () => {
    for (const [url, key] of [[`https://api.example/a?token=${KEY}`], [`https://api.example/a?license=${KEY}`, KEY]]) {
      const w = web(() => to(`https://other.example/b?was=${KEY}`));
      const dir = temp();
      await expect(createHttp({ ...quiet, fetch: w.fetch }).download(url!, join(dir, "a"), { allowedHosts: hosts, ...(key ? { key } : {}) })).rejects.toMatchObject(refused);
      expect(w.hosts()).toEqual(["api.example"]);
      expect(readdirSync(dir)).toEqual([]);
    }
  });

  it("of a provider is known by its value, whatever the provider calls it", async () => {
    const answer = { search: (url: string) => (url.startsWith("https://other.example") ? Response.json({}) : to("https://other.example/b")) };
    const provider = fake({
      keyEnv: "FAKE_KEY", hosts, downloadHosts: hosts,
      search: async (_q, _o, http, key) => { await http.json(`https://api.example/s?licence=${key}`); return [record()]; },
      item: async (_id, _http, key) => record({ fileUrl: `https://api.example/a.mp3?licence=${key}` }),
    });
    const w = web(answer.search);
    const archive = createArchive({ ...quiet, env: { FAKE_KEY: KEY }, registry: [provider], fetch: w.fetch });
    expect((await archive.search("wind", { mediaType: "audio" })).errors).toEqual([{ provider: "fake", message: expect.stringContaining("not the host the key is for") }]);
    await expect(archive.fetch("fake", "1", { dir: temp(), name: "wind" })).rejects.toMatchObject(refused);
    expect(w.hosts()).toEqual(["api.example", "api.example"]);
  });

  it("is taken out of an answer that writes it another way, and out of what is cached", async () => {
    const key = "ab/cd~efgh";
    const cacheDir = temp();
    const w = web(() => new Response(`{"a":"ab\\/cd~efgh","b":["\\u0061b/cd~efgh"],"c":{"ab/cd~efgh":"https://x.example/?k=ab%2fcd%7Eefgh"},"n":12,"none":null}`));
    const http = createHttp({ ...quiet, fetch: w.fetch, cacheDir });
    await expect(http.json("https://api.example/a", { key })).resolves.toEqual({ a: "[redacted]", b: ["[redacted]"], c: { "[redacted]": "https://x.example/?k=[redacted]" }, n: 12, none: null });
    const kept = readdirSync(cacheDir).map((file) => readFileSync(join(cacheDir, file), "utf-8")).join();
    expect(kept).toContain("[redacted]");
    expect(kept).not.toMatch(/efgh/);
  });

  it("that is a number is taken out where it is one", async () => {
    const w = web(() => Response.json({ client: 12345678, n: 123456789 }));
    await expect(createHttp({ ...quiet, fetch: w.fetch }).json("https://api.example/a?client_id=12345678")).resolves.toEqual({ client: "[redacted]", n: 123456789 });
  });

  it("is never in what is kept of an answer, however it was sent", async () => {
    const w = web(() => Response.json({ said: KEY }));
    const http = createHttp({ ...quiet, fetch: w.fetch });
    await expect(http.json("https://api.example/a", { headers: { "X-Api-Key": KEY }, key: KEY })).resolves.toEqual({ said: "[redacted]" });
  });

  // Each provider with a key, its search sent on to another of its own hosts or to one of its files'.
  it.each(PROVIDERS.filter((p) => p.keyEnv).map((p) => [p.id, p] as const))("of %s is sent to its host alone", async (_id, provider) => {
    const widened = { ...provider, hosts: [...provider.hosts, "other.example"] };
    const { fetch, asked } = web(() => to("https://other.example/x"));
    await createArchive({ ...quiet, env: { [provider.keyEnv!]: KEY }, registry: [widened], fetch }).search("41.9,12.4", { mediaType: provider.mediaTypes[0]! });
    const holds = asked.filter((a) => JSON.stringify(a).includes(KEY)).map(({ url }) => new URL(url).hostname);
    expect(holds.length).toBeGreaterThan(0);
    expect(holds.every((host) => provider.hosts.includes(host))).toBe(true);
  });

  it("is not sent with a download's accounting to another host, nor over http", async () => {
    for (const url of ["https://other.example/x", "http://api.example/x"]) {
      const w = web(() => new Response("ok"));
      const provider = fake({ beforeDownload: (_item, http) => http.notify!(url, { method: "PATCH", headers: { Authorization: KEY } }) });
      await expect(createArchive({ ...quiet, fetch: w.fetch, registry: [provider] }).fetch("fake", "1", { dir: temp(), name: "x" })).rejects.toMatchObject(refused);
      expect(w.asked).toEqual([]);
    }
  });
});

describe("Mapillary beyond one item", () => {
  it("is asked at its own hosts, its token at one of them", async () => {
    const w = web((url) => (url.includes("nominatim") ? to("https://graph.mapillary.com/x") : to("https://nominatim.openstreetmap.org/x")));
    const mapillary = createMapillary({ ...quiet, env: {}, token: KEY, fetch: w.fetch });
    await expect(mapillary.place("Rome")).rejects.toMatchObject(refused);
    await expect(mapillary.one("1")).rejects.toMatchObject(refused);
    expect(w.hosts()).toEqual(["nominatim.openstreetmap.org", "graph.mapillary.com"]);
  });
});

describe("the client as it is made", () => {
  it("connects only to public addresses", async () => {
    const http = createHttp({ userAgent: "test", minIntervalMs: 0 });
    for (const host of ["localhost", "127.0.0.1"]) await expect(http.json(`https://${host}/`)).rejects.toMatchObject({ name: "ArchiveError", ...refused });
  });

  it("says at once why a name does not resolve, and asks again only when that may pass", async () => {
    for (const [code, times] of [["ENOTFOUND", 1], ["EAI_AGAIN", 4]] as const) {
      let asked = 0;
      const fetch = (async () => { asked++; throw new PublicFetchError("unresolved", "api.example: its name did not resolve", { cause: { code } }); }) as unknown as typeof globalThis.fetch;
      await expect(createHttp({ ...quiet, fetch }).json("https://api.example/a")).rejects.toMatchObject({ name: "ArchiveError", code: "http", message: expect.stringContaining("did not resolve") });
      expect(asked, code).toBe(times);
    }
  });

  it("asks once of a server whose status is none, and says it", async () => {
    const w = web(() => ({ status: 999, ok: false, statusText: "", headers: new Headers(), body: null }) as Response);
    await expect(createHttp({ ...quiet, fetch: w.fetch }).json("https://api.example/a")).rejects.toMatchObject({ code: "bad-response", message: expect.stringContaining("999") });
    expect(w.asked).toHaveLength(1);
  });
});
