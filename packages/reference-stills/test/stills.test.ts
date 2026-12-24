import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStills, MAX_ANSWER_BYTES, STILL_PREVIEW_WITHIN_MS, stillExtension, type StillsProvider } from "../src/index.js";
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
    const odd: StillsProvider = { ...fakeStills, id: "odd", label: "Odd", search: async () => ({ stills: [{ provider: "odd", id: "1", film: { title: "X" }, pageUrl: "javascript:alert(1)" }] }) };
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

describe("a still's preview", () => {
  const SMALL = `https://${FAKE_HOST}/small/ferry-1.png`;

  it("is the small picture the search gave, asked once and typed by its bytes", async () => {
    const asked: string[] = [];
    const file = join(dir, "p");
    await expect(stills([fakeStills], fakeFetch(asked)).preview("fake-stills", SMALL, { file })).resolves.toMatchObject({ mime: "image/png", width: 480, height: 270 });
    expect(readFileSync(file)).toEqual(fakePicture(480, 270, "ferry-1"));
    expect(asked).toEqual([SMALL]);
    const down: string[] = [];
    const site = (async (url: string) => { down.push(url); return new Response("no", { status: 503 }); }) as typeof fetch;
    await expect(stills([fakeStills], site).preview("fake-stills", SMALL, { file: join(dir, "q") })).rejects.toMatchObject({ code: "http" });
    expect(down).toHaveLength(1);
  });

  it("is waited for no longer than what comes after it may wait", async () => {
    const limits = vi.spyOn(AbortSignal, "timeout");
    try {
      await stills().preview("fake-stills", SMALL, { file: join(dir, "p") });
      expect([limits.mock.calls, STILL_PREVIEW_WITHIN_MS]).toEqual([[[5_000]], 5_000]);
    } finally {
      limits.mockRestore();
    }
  });

  it("comes from no host but the provider's, no more than the limit, and only as a picture; nothing is left of a refusal", async () => {
    const asked: string[] = [];
    const file = join(dir, "p");
    for (const url of ["https://127.0.0.1/small/ferry-1.png", "https://other.example.org/small/ferry-1.png", SMALL.replace("https", "http")]) {
      await expect(stills([fakeStills], fakeFetch(asked)).preview("fake-stills", url, { file })).rejects.toMatchObject({ code: "host-refused" });
    }
    expect(asked).toEqual([]);
    const moved = (async () => new Response(null, { status: 302, headers: { location: "https://other.example.org/x.png" } })) as typeof fetch;
    await expect(stills([fakeStills], moved).preview("fake-stills", SMALL, { file })).rejects.toMatchObject({ code: "host-refused" });
    await expect(stills().preview("fake-stills", SMALL, { file, maxBytes: 10 })).rejects.toMatchObject({ code: "too-large" });
    const page = (async () => new Response("<html>sign in</html>", { headers: { "content-type": "image/png" } })) as typeof fetch;
    await expect(stills([fakeStills], page).preview("fake-stills", SMALL, { file })).rejects.toMatchObject({ code: "wrong-type" });
    await expect(stills([waitingStills]).preview("waiting-stills", SMALL, { file })).rejects.toMatchObject({ code: "not-ready" });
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

  it("is held for previews, those of two asked at once among them, and for the search after them", async () => {
    const clock = made({}, list);
    const two = [createStills({ ...clock.options, registry: [slow] }), createStills({ ...clock.options, registry: [slow] })];
    await two[0]!.search({ words: "lamp" });
    await Promise.all(["ferry-1", "ferry-2", "salt-1"].map((id, i) => two[i % 2]!.preview("fake-stills", `https://${FAKE_HOST}/small/${id}.png`, { file: join(dir, id) })));
    await two[1]!.search({ words: "lamp" });
    expect(clock.sent).toHaveLength(5);
    expect(Math.min(...clock.gaps())).toBeGreaterThanOrEqual(1000);
  });

  it("lets a search and a save go before the previews that wait, whoever asked for them", async () => {
    const clock = made({}, list);
    const two = [createStills({ ...clock.options, registry: [slow] }), createStills({ ...clock.options, registry: [slow] })];
    const previews = Array.from({ length: 30 }, (_, i) => two[0]!.preview("fake-stills", `https://${FAKE_HOST}/small/s-${i}.png`, { file: join(dir, String(i)) }));
    await Promise.all([two[1]!.search({ words: "lamp" }), two[1]!.save("fake-stills", "ferry-1", { dir, name: "a" })]);
    const names = clock.sent.map(({ url }) => url.split("/").at(-1));
    expect(names).toEqual(expect.arrayContaining(["search", "ferry-1.png"]));
    expect(Math.max(names.indexOf("search"), names.indexOf("ferry-1.png"))).toBeLessThanOrEqual(2);
    await Promise.all(previews);
    expect(clock.sent).toHaveLength(32);
    expect(Math.min(...clock.gaps())).toBeGreaterThanOrEqual(1000);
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

  it("is kept when the process was busy and every wait ends at once, for one that asks and for several", async () => {
    for (const several of [true, false]) {
      let time = 0;
      let sleepers: { due: number; wake: () => void }[] = [];
      const left: number[] = [];
      const pass = async (ms: number) => {
        time += ms;
        const due = sleepers.filter((one) => one.due <= time);
        sleepers = sleepers.filter((one) => one.due > time);
        for (const one of due) one.wake();
        for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve));
      };
      const now = () => time;
      const one = () => createStills({
        userAgent: "test/1", now, registry: [slow], sleep: (ms) => new Promise<void>((wake) => { sleepers.push({ due: time + ms, wake }); }),
        fetch: (async (url: string) => { left.push(time); return list(url); }) as typeof fetch,
      });
      const first = one();
      const all = Promise.all([first, several ? one() : first, several ? one() : first].map((each) => each.search({ words: "lamp" })));
      await pass(0);
      // Nothing ran for two seconds and a half: every wait is over at once.
      await pass(2500);
      while (left.length < 3 && time < 20_000) await pass(100);
      await all;
      expect(left[0]).toBe(0);
      expect(Math.min(...left.slice(1).map((at, i) => at - left[i]!)), `${several}: ${left}`).toBeGreaterThanOrEqual(1000);
    }
  });

  it("is kept where the site sees it, when a connection is slow to open and the next request finds it open", async () => {
    const arrived: number[] = [];
    const site = createServer((_request, answer) => { arrived.push(performance.now()); answer.end("[]"); });
    // What a request goes through first: a connection waits here before it reaches the site.
    const door = createTcpServer((from) => {
      from.pause();
      setTimeout(() => { const to = connect((site.address() as AddressInfo).port, "127.0.0.1"); from.pipe(to).pipe(from); for (const one of [from, to]) one.on("error", () => undefined); }, 200);
    });
    await Promise.all([site, door].map((one) => new Promise<void>((resolve) => { one.listen(0, "127.0.0.1", resolve); })));
    const through = ((url: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(door.address() as AddressInfo).port}${new URL(url).pathname}`, init)) as typeof fetch;
    try {
      const provider: StillsProvider = { ...slow, minIntervalMs: 300 };
      const [one, other] = [0, 1].map(() => createStills({ userAgent: "test/1", registry: [provider], fetch: through }));
      const ask = (own: typeof one) => own!.search({ words: "lamp" }).then((found) => expect(found.errors).toEqual([]));
      await ask(one);
      await Promise.all([ask(one), ask(other)]);
      expect(arrived).toHaveLength(3);
      for (const gap of arrived.slice(1).map((at, i) => at - arrived[i]!)) expect(gap).toBeGreaterThanOrEqual(300);
    } finally {
      site.closeAllConnections();
      site.close();
      door.close();
    }
  });

  it("is waited for again when a wait ends early, and after a request that failed", async () => {
    let time = 0;
    const left: number[] = [];
    const own = createStills({
      userAgent: "test/1", now: () => time, registry: [slow], sleep: async (ms) => { time += Math.max(1, Math.floor(ms / 2)); },
      fetch: (async () => { left.push(time); time += 50; if (left.length === 1) throw new Error("no line"); return Response.json([]); }) as typeof fetch,
    });
    await own.search({ words: "lamp" });
    await own.search({ words: "lamp" });
    expect(left).toHaveLength(3);
    for (const gap of left.slice(1).map((at, i) => at - left[i]!)) expect(gap).toBeGreaterThanOrEqual(1050);
  });

  it("lets the next be asked after one that was refused", async () => {
    const clock = made({}, (url, n) => (n === 1 ? new Response(null, { status: 404 }) : list(url)));
    const own = createStills({ ...clock.options, registry: [slow] });
    expect((await own.search({ words: "lamp" })).errors).toHaveLength(1);
    expect((await own.search({ words: "lamp" })).errors).toEqual([]);
    expect(clock.gaps()).toEqual([1000]);
  });

  it("is waited for before a request's own time to be answered begins", async () => {
    const provider: StillsProvider = { ...slow, minIntervalMs: 150 };
    let asked = 0;
    const options = {
      userAgent: "test/1", registry: [provider], timeoutMs: 100,
      fetch: (async (_url: string, init?: RequestInit) => {
        asked++;
        init?.signal?.throwIfAborted();
        return Response.json([]);
      }) as typeof fetch,
    };
    const all = await Promise.all([0, 1, 2].map(() => createStills(options).search({ words: "lamp" })));
    expect(all.flatMap((found) => found.errors)).toEqual([]);
    expect(asked).toBe(3);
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

describe("what a provider answers", () => {
  /** A network whose `fetch` follows a redirect by itself unless it is told not to, as the real one does. */
  const network = (serve: (url: string) => Response) => {
    let time = 0;
    const sent: { url: string; at: number }[] = [];
    const get = async (url: string, init?: RequestInit): Promise<Response> => {
      sent.push({ url, at: time });
      const answer = serve(url);
      const location = answer.headers.get("location");
      return location && init?.redirect !== "manual" ? get(new URL(location, url).href, init) : answer;
    };
    return { sent, options: { userAgent: "test/1", now: () => time, sleep: async (ms: number) => { time += ms; }, fetch: get as typeof fetch } };
  };
  const asking: StillsProvider = { ...fakeStills, minIntervalMs: 1000, search: async (query, options, http) => { await http.json(`https://${FAKE_HOST}/search`); return fakeStills.search(query, options, http); } };
  const to = (location: string) => new Response(null, { status: 301, headers: { location } });

  it("is read from its own hosts alone, at every redirect, each at its pace", async () => {
    for (const elsewhere of ["https://127.0.0.1/x", "https://example.com/x", `http://${FAKE_HOST}/x`, `https://${FAKE_HOST}.example.com/x`]) {
      const { sent, options } = network((url) => (url.endsWith("/search") ? to(elsewhere) : Response.json([])));
      const found = await createStills({ ...options, registry: [asking] }).search({ words: "lamp" });
      expect(sent.map(({ url }) => url), elsewhere).toEqual([`https://${FAKE_HOST}/search`]);
      expect(found).toMatchObject({ stills: [], errors: [{ provider: "fake-stills", message: expect.stringMatching(/allowlist/) }] });
    }
    const { sent, options } = network((url) => (url.endsWith("/search") ? to("/moved") : url.endsWith("/moved") ? to("/again") : Response.json([])));
    expect((await createStills({ ...options, registry: [asking] }).search({ words: "lamp" })).stills).toHaveLength(1);
    expect(sent).toEqual([{ url: `https://${FAKE_HOST}/search`, at: 0 }, { url: `https://${FAKE_HOST}/moved`, at: 1000 }, { url: `https://${FAKE_HOST}/again`, at: 2000 }]);
  });

  it("is read up to a size and no further", async () => {
    let given = 0;
    const endless = () => new Response(new ReadableStream({
      pull(controller) { if (given >= 32 * 1024 * 1024) { controller.enqueue(new TextEncoder().encode("[]")); controller.close(); } else { given += 65_536; controller.enqueue(new Uint8Array(65_536).fill(32)); } },
    }));
    const { options } = network(endless);
    const found = await createStills({ ...options, registry: [asking] }).search({ words: "lamp" });
    expect(found.errors).toEqual([{ provider: "fake-stills", message: expect.stringMatching(/more than \d+ bytes/) }]);
    expect(given).toBeLessThan(MAX_ANSWER_BYTES + 1024 * 1024);
  });
});
