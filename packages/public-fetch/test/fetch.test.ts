import { describe, expect, it } from "vitest";
import { fetchFrom, fetchPublic, type FetchOptions } from "../src/index.js";

const KEY = "a-secret-key-0123456789";
type Asked = { url: string; method: string; body?: unknown; headers: Record<string, string>; redirect?: string };
function web(answer: (url: string) => Response) {
  const asked: Asked[] = [];
  const fetch = (async (url: string, init: RequestInit) => { asked.push({ url, ...init } as Asked); return answer(url); }) as typeof globalThis.fetch;
  return { asked, fetch };
}
const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const refused = { name: "PublicFetchError", code: "host-refused" };
const HOSTS = ["api.example", ".cdn.example"];
const START = "https://api.example/a";
/** Asked both ways: anywhere, and of its hosts. */
const both = (w: ReturnType<typeof web>, options: Partial<FetchOptions> = {}, url = START) =>
  [() => fetchPublic(url, { maxBytes: 1000, fetch: w.fetch, ...options }), () => fetchFrom(HOSTS, url, { maxBytes: 1000, fetch: w.fetch, ...options })];

describe("where it asks", () => {
  it("goes on to another host, over https alone, and checks each redirect before it is asked", async () => {
    for (const ask of both(web((url) => (url === START ? to("https://files.cdn.example/b") : new Response("ok"))))) expect(await (await ask()).text()).toBe("ok");
    for (const location of ["http://files.cdn.example/b", "https://10.0.0.1/b", "https://[::ffff:127.0.0.1]/b", "https://2130706433/b", "https://me:pass@files.cdn.example/b", "file:///etc/hosts", "https://"]) {
      const w = web(() => to(location));
      for (const ask of both(w)) await expect(ask(), location).rejects.toMatchObject(refused);
      expect(w.asked.map(({ url }) => url), location).toEqual([START, START]);
      expect(w.asked.every(({ redirect }) => redirect === "manual")).toBe(true);
    }
  });

  it("asks only the hosts named, by their whole name and at their own port", async () => {
    for (const url of ["https://elsewhere.example/", "https://notapi.example/", "https://cdn.example/", "https://evilcdn.example/", "https://api.example.evil.example/", "https://api.example:8443/", "http://api.example/", "nothing"]) {
      const w = web(() => new Response("ok"));
      await expect(fetchFrom(HOSTS, url, { maxBytes: 10, fetch: w.fetch }), url).rejects.toMatchObject(refused);
      expect(w.asked).toEqual([]);
    }
    await expect(fetchFrom([], START, { maxBytes: 10, fetch: web(() => new Response("ok")).fetch })).rejects.toMatchObject(refused);
  });

  it("is not sent on to a host that is not named, public and over https though it is", async () => {
    const w = web((url) => (url === START ? to("https://elsewhere.example/b") : new Response("ok")));
    await expect(fetchFrom(HOSTS, START, { maxBytes: 10, fetch: w.fetch })).rejects.toMatchObject({ ...refused, message: expect.stringContaining("elsewhere.example") });
    expect(w.asked.map(({ url }) => url)).toEqual([START]);
  });

  it("refuses at once an answer whose status is none, and says it", async () => {
    const w = web(() => ({ status: 999, ok: false, statusText: "", headers: new Headers(), body: null }) as Response);
    await expect(fetchPublic(START, { maxBytes: 10, fetch: w.fetch })).rejects.toMatchObject({ name: "PublicFetchError", code: "bad-status", message: expect.stringMatching(/api\.example.*999/) });
    expect(w.asked).toHaveLength(1);
  });

  it("follows as many redirects as it may, none when that is none", async () => {
    const steps = (n: number) => web((url) => { const at = Number(new URL(url).pathname.slice(1)); return at < n ? to(`/${at + 1}`) : new Response(String(at)); });
    const from = (n: number, maxRedirects?: number) => fetchPublic("https://api.example/0", { maxBytes: 10, fetch: steps(n).fetch, ...(maxRedirects === undefined ? {} : { maxRedirects }) });
    expect(await (await from(5)).text()).toBe("5");
    await expect(from(6)).rejects.toMatchObject({ code: "too-many-redirects" });
    await expect(from(1, 0)).rejects.toMatchObject({ code: "too-many-redirects" });
  });

  it("asks again as fetch does", async () => {
    for (const [status, method, then, body] of [[302, "POST", "GET"], [303, "PUT", "GET"], [302, "PUT", "PUT", "{}"], [307, "POST", "POST", "{}"]] as const) {
      const w = web((url) => (url === START ? to("/b", status) : new Response("ok")));
      await fetchPublic(START, { maxBytes: 10, method, body: "{}", headers: { "Content-Type": "application/json" }, fetch: w.fetch });
      expect([w.asked[1]!.method, w.asked[1]!.body, "Content-Type" in w.asked[1]!.headers]).toEqual([then, body, body !== undefined]);
    }
  });
});

describe("a key", () => {
  const away = () => web((url) => (url.startsWith(START) ? to("https://files.cdn.example/b") : new Response("ok")));

  it("in a header stays behind, by any name, and what is plain goes on", async () => {
    const w = away();
    for (const ask of both(w, { headers: { Authorization: `Key ${KEY}`, "xi-api-key": KEY, Accept: "*/*", "X-Client": "me" }, plainHeaders: ["x-client"] })) await ask();
    expect(w.asked[1]!.headers).toEqual({ Accept: "*/*", "X-Client": "me" });
    expect(w.asked[3]!.headers).toEqual(w.asked[1]!.headers);
    const same = web((url) => (url === START ? to("/b") : new Response("ok")));
    await fetchPublic(START, { maxBytes: 10, headers: { "xi-api-key": KEY }, fetch: same.fetch });
    expect(same.asked[1]!.headers).toEqual({ "xi-api-key": KEY });
  });

  it("in the address, the body or the next address is not sent to another host, nor said", async () => {
    const cases: [ReturnType<typeof web>, Partial<FetchOptions>, string?][] = [
      [away(), { keys: [KEY] }, `${START}?anything=${KEY}`],
      [web(() => to("https://files.cdn.example/b", 307)), { keys: [KEY], method: "POST", body: JSON.stringify({ KEY }) }],
      [web(() => to(`https://files.cdn.example/${KEY}`)), { headers: { Authorization: `Bearer ${KEY}` } }],
    ];
    for (const [w, options, url] of cases) {
      const error = await fetchPublic(url ?? START, { maxBytes: 10, fetch: w.fetch, ...options }).catch((e: Error) => e);
      expect(error).toMatchObject(refused);
      expect((error as Error).message).not.toContain(KEY);
      expect(w.asked).toHaveLength(1);
    }
  });
});

describe("a key, however it is written", () => {
  const ODD = "a/b~c(d) è%+9";
  const refusedWith = async (location: string, key = ODD) => {
    const w = web(() => to(location));
    const error = await fetchPublic(START, { maxBytes: 10, fetch: w.fetch, keys: [key] }).catch((e: Error) => e);
    expect(error, location).toMatchObject(refused);
    expect(w.asked, location).toHaveLength(1);
  };

  it("is not sent to another port of its host", async () => {
    const w = web((url) => (url === START ? to("https://api.example:8443/b") : new Response("ok")));
    await fetchPublic(START, { maxBytes: 10, headers: { "X-Key": KEY }, fetch: w.fetch });
    expect(w.asked.map(({ headers }) => headers["X-Key"])).toEqual([KEY, undefined]);
  });

  it("is seen in the next address as encodeURIComponent writes it", () => refusedWith(`https://files.cdn.example/?k=${encodeURIComponent("ab/cd/efgh")}`, "ab/cd/efgh"));

  it("is seen in any other spelling of an address", async () => {
    const every = [...Buffer.from(ODD)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
    for (const spelt of ["a%2fb%7Ec%28d%29+%c3%a8%25%2B9", "a/b~c(d)%20%C3%A8%25%2b9", every, every.toUpperCase(), every.replaceAll("%", "%25"), every.replaceAll("%", "%2525")]) {
      await refusedWith(`https://files.cdn.example/?k=${spelt}`);
      await refusedWith(`https://files.cdn.example/x/${spelt}/y`);
    }
  });

  it("is not seen where it is not", async () => {
    const w = web((url) => (url === START ? to("https://files.cdn.example/a/b~c?d=1") : new Response("ok")));
    expect((await fetchPublic(START, { maxBytes: 10, fetch: w.fetch, keys: [ODD] })).ok).toBe(true);
  });
});

describe("a size", () => {
  const long = (sent: { bytes: number }) => new ReadableStream<Uint8Array>({ pull(controller) { if (sent.bytes >= 1_000_000) return controller.close(); sent.bytes += 1000; controller.enqueue(new Uint8Array(1000)); } });

  it("is held as it is read, and when it is said first; what fits comes whole", async () => {
    const sent = { bytes: 0 };
    const answer = await fetchPublic(START, { maxBytes: 5000, fetch: web(() => new Response(long(sent))).fetch });
    await expect(answer.arrayBuffer()).rejects.toMatchObject({ name: "PublicFetchError", code: "too-large" });
    expect(sent.bytes).toBeLessThan(20_000);
    await expect(fetchPublic(`${START}?token=${KEY}`, { maxBytes: 5000, fetch: web(() => new Response("x", { headers: { "content-length": "5001" } })).fetch })).rejects.toMatchObject({ code: "too-large", message: expect.not.stringContaining(KEY) });
    const whole = await fetchPublic(START, { maxBytes: 5000, fetch: web(() => new Response(new Uint8Array(5000), { headers: { "content-type": "image/png" } })).fetch });
    expect([(await whole.arrayBuffer()).byteLength, whole.headers.get("content-type"), whole.ok]).toEqual([5000, "image/png", true]);
  });

  it("gives back an answer that failed, or has no body, as it is", async () => {
    expect((await fetchPublic(START, { maxBytes: 1, fetch: web(() => new Response("gone", { status: 404, headers: { "content-length": "4" } })).fetch })).status).toBe(404);
    expect((await fetchPublic(START, { maxBytes: 1, fetch: web(() => new Response(null, { status: 204 })).fetch })).status).toBe(204);
  });
});
