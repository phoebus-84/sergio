// The archives through the gateway (ADR-0109): the list of them, and the small
// picture of each result of a search, which the gateway fetches when it is
// first asked for and serves to whom a library file is served. The providers
// are a test's own `fetch`; anything else asked of the network fails the test.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filmGrabFetch } from "@av/reference-stills/testing";
import { PREVIEW_PREFIX, validateArchives } from "@studio/contracts/src/archives.mjs";
import { signLibraryPath, signedLibraryUrl } from "@studio/contracts/src/library-signature.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const LEVELS = [
  ["an episode", EPISODE], ["a film", "/api/channels/tide/series/_/episodes/_"], ["a scene", "/api/channels/tide/series/010-shore/episodes/_"], ["a shot", "/api/channels/tide/series/010-shore/episodes/010-sky"],
] as const;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><script>alert(1)</script><rect width="24" height="24"/></svg>`;

let dir: string;
let library: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let agent: Record<string, string>;
const start = async (): Promise<GatewayInstance> => {
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  return createGateway(config, resolveToken(config.token), undefined, { keys: { envFile: () => join(dir, "keys.env") }, previewsDir: kept() });
};
/** Where the engine keeps the previews. */
const kept = () => join(dir, "previews");

/** The pictures asked for, in order; and what is answered for one, when it is not the usual picture. */
let pictures: string[] = [];
let sentWith: Record<string, string>[] = [];
let answers: (url: string, init?: RequestInit) => Response | Promise<Response>;
const elsewhere: string[] = [];
const asset = (n: number) => ({ id: `Wood${n}`, type: "material", title: `Wood ${n}`, thumbnails: { "512-PNG": `https://acg-media.struffelproductions.com/${n}.png` }, downloads: [{ attributes: "2K-JPG", extension: "zip", url: `https://ambientcg.com/${n}.zip` }] });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-archives-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, "kitchen", "series", "basics", "episodes", "ep-one", "journal"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide" });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  vi.stubEnv("HOME", dir);
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  vi.stubEnv("PEXELS_API_KEY", undefined);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (/^https:\/\/(acg-media\.struffelproductions\.com|api\.iconify\.design\/mdi|www\.artic\.edu\/iiif)\//.test(url) || url.includes("/photo-gallery/")) {
      pictures.push(url);
      sentWith.push(init?.headers as Record<string, string>);
      return answers(url, init);
    }
    if (url.startsWith("https://api.artic.edu/")) return Response.json({ config: { iiif_url: "https://www.artic.edu/iiif/2" }, data: [{ id: 1, title: "Wave", is_public_domain: true, image_id: "b3974542", thumbnail: { width: 4000, height: 3000 } }] });
    if (url.startsWith("https://ambientcg.com/api/")) return Response.json({ assets: [asset(1), asset(2)] });
    if (url.startsWith("https://api.iconify.design/search")) return Response.json({ icons: ["mdi:cat"], collections: { mdi: { name: "Material", license: { spdx: "Apache-2.0" } } } });
    if (url.startsWith("https://api.fontsource.org/")) return Response.json([{ id: "lora", family: "Lora", category: "serif", subsets: ["latin"], weights: [400], styles: ["normal"], license: "OFL-1.1" }]);
    if (url.startsWith("https://film-grab.com/")) return filmGrabFetch()(url);
    if (/^http:\/\/127\.0\.0\.1:\d+\/health$/.test(url)) throw new Error("no runtime here");
    elsewhere.push(url);
    throw new Error(`unexpected fetch ${url}`);
  });
  gateway = await start();
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  agent = { authorization: `Bearer ${gateway.token}` };
  await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator });
}, 120_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
  expect(elsewhere).toEqual([]);
});

beforeEach(async () => {
  pictures = [];
  sentWith = [];
  answers = () => new Response(new Uint8Array(PNG), { headers: { "content-type": "text/html" } });
  // Each test's previews are its own: what one before it kept is gone.
  await rm(kept(), { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = operator) => gateway.app.inject({ method: "GET", url, headers });
async function search(tool: string, params: Record<string, unknown>, unit: string = EPISODE): Promise<any> {
  const res = await gateway.app.inject({ method: "POST", url: `${unit}/tool-runs`, headers: operator, payload: { tool, params } });
  expect([res.statusCode, res.json().state], res.body.slice(0, 600)).toEqual([200, "completed"]);
  return res.json().result.details;
}
/** A preview that is an SVG, asked again as a client does while it is told that it may be: a machine that is busy may not draw it in time. */
const drawn = async (url: string) => {
  for (;;) {
    const res = await get(url);
    if (res.statusCode === 200 || res.json().retryable !== true) return res;
  }
};
const media = (provider: string, more: Record<string, unknown> = {}, unit?: string) => search("pva_search_media", { query: "wood", providers: [provider], ...more }, unit);
const stills = (unit?: string) => search("pva_search_reference_pictures", { cinematographer: "Roger Deakins", limit: 1 }, unit);
/** Every file of the library, with what is in it. */
const tree = () => Object.fromEntries(readdirSync(library, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => [file, readFileSync(file, "base64")]));

describe("GET /api/archives", () => {
  it("lists every archive to either credential, and to nobody without one", async () => {
    for (const headers of [operator, agent]) {
      const res = await get("/api/archives", headers);
      expect(res.statusCode).toBe(200);
      expect(validateArchives("ArchiveList", res.json())).toEqual([]);
      expect(res.json().archives.map((one: any) => one.id)).toEqual(expect.arrayContaining(["commons", "pexels", "film-grab"]));
    }
    expect((await get("/api/archives", {})).statusCode).toBe(401);
  });

  it("says of each key what GET /api/keys says, as it is now", async () => {
    const said = async () => {
      const keys = (await get("/api/keys")).json().keys as { name: string; set: boolean }[];
      const listed = ((await get("/api/archives")).json().archives as any[]).filter((one) => one.key);
      for (const { key } of listed) expect(key.set, key.name).toBe(keys.find((one) => one.name === key.name)!.set);
      return listed.find((one) => one.id === "pexels").ready;
    };
    expect(await said()).toBe(false);
    await writeFile(join(dir, "keys.env"), "PEXELS_API_KEY=a-key-for-tests\n");
    expect(await said()).toBe(true);
    await rm(join(dir, "keys.env"));
    expect(await said()).toBe(false);
  });
});

describe("a result's preview", () => {
  it.each(LEVELS)("is an address of the engine's, for media and for stills, searched for %s: nothing is fetched until it is asked for, and the library has none of it", async (_what, unit) => {
    const found = await media("ambientcg", {}, unit);
    expect(validateArchives("MediaSearch", found)).toEqual([]);
    const shown = await stills(unit);
    expect(validateArchives("ReferenceSearch", shown)).toEqual([]);
    expect(pictures).toEqual([]);
    const before = tree();
    for (const [one, theirs] of [[found.candidates[0], "https://acg-media.struffelproductions.com/1.png"], [shown.stills[0], expect.stringContaining("https://film-grab.com/")]] as const) {
      expect(one.previewUrl).toEqual(theirs);
      expect(one.preview).toMatch(/^\/library\/\.archive-previews\/[\w-]{43}$/);
      const res = await get(one.preview);
      expect([res.statusCode, res.headers["content-type"]]).toEqual([200, "image/png"]);
      expect(pictures.at(-1)).toBe(one.previewUrl);
    }
    expect(tree()).toEqual(before);
    expect(readdirSync(kept())).toHaveLength(2);
  });

  it("is served by its bytes' type, never sniffed, never run", async () => {
    const [one] = (await media("ambientcg")).candidates;
    const res = await get(one.preview);
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect(res.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": expect.stringContaining("private") });
  });

  it("opens to an address signed as a library file's is, by the client or by the route, and to either credential; to nothing else", async () => {
    const [{ preview }, other] = (await media("ambientcg")).candidates;
    const exp = Math.floor(Date.now() / 1000) + 600;
    const byRoute = (await gateway.app.inject({ method: "POST", url: "/api/library/signatures", headers: operator, payload: { paths: [preview] } })).json().signed[0].url;
    for (const url of [await signedLibraryUrl(gateway.token, preview, exp), byRoute]) expect((await get(url, {})).statusCode).toBe(200);
    for (const headers of [operator, agent]) expect((await get(preview, headers)).statusCode).toBe(200);
    pictures = [];
    await rm(kept(), { recursive: true, force: true });
    const refused = [
      [preview, 401], [`${preview}?token=${gateway.token}`, 401], [`${preview}?exp=${exp}&sig=${await signLibraryPath(gateway.token, other.preview, exp)}`, 403],
      [`${preview}?exp=${exp - 1200}&sig=${await signLibraryPath(gateway.token, preview, exp - 1200)}`, 403],
    ] as const;
    for (const [url, status] of refused) {
      const res = await get(url, {});
      expect([res.statusCode, res.headers["x-content-type-options"]], url).toEqual([status, "nosniff"]);
    }
    expect((await get(preview, { authorization: "Bearer nobody" })).statusCode).toBe(401);
    expect(pictures).toEqual([]);
  });

  it("is only one a search named: no address, no other name and no path below one is fetched", async () => {
    const [{ preview }] = (await media("ambientcg")).candidates;
    for (const name of ["A".repeat(43), encodeURIComponent("https://acg-media.struffelproductions.com/9.png"), Buffer.from("https://acg-media.struffelproductions.com/9.png").toString("base64url"), `${preview.slice(PREVIEW_PREFIX.length)}/x`, "x"]) {
      const res = await get(`${PREVIEW_PREFIX}${name}`);
      expect([403, 404], name).toContain(res.statusCode);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      if (res.statusCode === 404) expect(validateArchives("PreviewRefusal", res.json())).toEqual([]);
    }
    // What is asked beside it is not read.
    expect((await get(`${preview}?url=https://acg-media.struffelproductions.com/9.png`)).statusCode).toBe(200);
    expect(pictures).toEqual(["https://acg-media.struffelproductions.com/1.png"]);
  });

  it("asked by several at once is fetched once, and after that is the one kept, for another search's too", async () => {
    let give!: () => void;
    let begin!: () => void;
    const asked = new Promise<void>((resolve) => { give = resolve; });
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    answers = async () => { begin(); await asked; return new Response(new Uint8Array(PNG)); };
    const [{ preview }] = (await media("ambientcg")).candidates;
    const all = [get(preview), get(preview), get(preview)];
    await begun;
    give();
    expect((await Promise.all(all)).map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect((await media("ambientcg", { query: "oak" })).candidates[0].preview).toBe(preview);
    expect((await get(preview)).statusCode).toBe(200);
    expect(pictures).toHaveLength(1);
  });

  it("that is an SVG is given as a PNG of it, and what the site sent is not kept", async () => {
    answers = () => new Response(SVG, { headers: { "content-type": "image/svg+xml" } });
    const [{ preview, previewUrl }] = (await media("iconify")).candidates;
    expect(previewUrl).toContain(".svg");
    const res = await drawn(preview);
    expect([res.statusCode, res.headers["content-type"], res.rawPayload.subarray(1, 4).toString()]).toEqual([200, "image/png", "PNG"]);
    for (const name of readdirSync(kept())) expect(readFileSync(join(kept(), name)).toString("latin1")).not.toContain("<svg");
  });

  it("that is an SVG and is not drawn says why, by a code and nothing of the picture", async () => {
    answers = () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><image href="/etc/x.png"/></svg>', { headers: { "content-type": "image/svg+xml" } });
    const res = await drawn((await media("iconify")).candidates[0].preview);
    expect([res.statusCode, res.json().error, res.json().details, res.json().retryable]).toEqual([502, "PREVIEW_NOT_A_PICTURE", { reason: "names-a-file" }, undefined]);
    expect(validateArchives("PreviewRefusal", res.json())).toEqual([]);
    expect(res.body).not.toMatch(/etc|iconify\.design/);
  });

  it("is given of an archive whose server answers only its client, by that client", async () => {
    const [one] = (await media("aic")).candidates;
    expect(one.previewUrl).toBeUndefined();
    expect((await get(one.preview)).statusCode).toBe(200);
    expect(pictures).toEqual(["https://www.artic.edu/iiif/2/b3974542/full/843,/0/default.jpg"]);
    expect(sentWith.at(-1)).toHaveProperty("AIC-User-Agent");
  });

  it("is null for one whose archive gives no picture", async () => {
    const { candidates } = await media("fontsource", { query: "lora", mediaType: "font" });
    expect(candidates.map((one: any) => [one.id, one.preview])).toEqual([["lora", null]]);
  });

  it("that cannot be given is a refusal that says which, and may be asked again; the search is whole", async () => {
    const cases: [() => Response, string, boolean][] = [
      [() => new Response("down", { status: 503 }), "PREVIEW_UNAVAILABLE", true], [() => new Response("gone", { status: 404 }), "PREVIEW_UNAVAILABLE", false],
      [() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/1.png" } }), "PREVIEW_HOST_REFUSED", false],
      [() => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/1.png" } }), "PREVIEW_HOST_REFUSED", false],
      [() => new Response("x", { headers: { "content-length": String(9 * 1024 * 1024) } }), "PREVIEW_TOO_LARGE", false],
      [() => new Response("<!doctype html><script>alert(1)</script>", { headers: { "content-type": "image/png" } }), "PREVIEW_NOT_A_PICTURE", false],
    ];
    const { candidates } = await media("ambientcg");
    expect(candidates).toHaveLength(2);
    for (const [answer, error, retryable] of cases) {
      answers = answer;
      const res = await get(candidates[1].preview);
      expect([res.statusCode, res.json().error, res.json().retryable ?? false, res.headers["x-content-type-options"]]).toEqual([502, error, retryable, "nosniff"]);
      expect(validateArchives("PreviewRefusal", res.json())).toEqual([]);
      expect(res.body).not.toContain(dir);
      expect(existsSync(kept()) ? readdirSync(kept()) : []).toEqual([]);
    }
    answers = () => new Response(new Uint8Array(PNG));
    expect((await get(candidates[1].preview)).statusCode).toBe(200);
  });

  it("that is being fetched when the gateway stops is told to stop, and refused", async () => {
    let begin!: () => void;
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    let told = "";
    answers = (_url, init) => new Promise((_resolve, reject) => {
      begin();
      init!.signal!.addEventListener("abort", () => { told = (init!.signal!.reason as Error).message; reject(init!.signal!.reason as Error); });
    });
    const [{ preview }] = (await media("ambientcg")).candidates;
    const asked = get(preview);
    await begun;
    await gateway.stop();
    // Because it stopped, and not because the time of the request was over.
    expect(told).toBe("the gateway is stopping");
    expect((await asked).json().error).toBe("PREVIEW_UNAVAILABLE");
    gateway = await start();
  }, 60_000);

  it("of a search made before the gateway started again is not known, until a search names it: then it is the one kept", async () => {
    const [{ preview }] = (await media("ambientcg")).candidates;
    expect((await get(preview)).statusCode).toBe(200);
    await gateway.stop();
    gateway = await start();
    const res = await get(preview);
    expect([res.statusCode, res.json().error]).toEqual([404, "PREVIEW_NOT_KNOWN"]);
    expect((await media("ambientcg")).candidates[0].preview).toBe(preview);
    expect((await get(preview)).statusCode).toBe(200);
    expect(pictures).toHaveLength(1);
  }, 60_000);
});
