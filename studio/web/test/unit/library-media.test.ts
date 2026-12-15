// The studio still plays a film and shows a picture once the gateway serves
// the library only to a credential (#221, ADR-0071). Run against a real
// gateway over a scratch library: what the studio puts in a <video> or an
// <img> is loaded as the browser would load it, with no header.

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayClient } from "../../src/contracts/client.ts";

let client: GatewayClient;
vi.mock("$lib/gateway.svelte.ts", () => ({ getGatewayClient: () => client }));

// The gateway's own source, run as it is: imported by a name the type checker
// does not follow, since the studio's compiler settings are not the gateway's.
const gatewaySource = (file: string) => new URL(`../../../gateway/src/${file}`, import.meta.url).href;
const { createFilm } = await import("@studio/film");
const { loadConfig } = await import(/* @vite-ignore */ gatewaySource("config/index.ts"));
const { resolveToken } = await import(/* @vite-ignore */ gatewaySource("auth/index.ts"));
const { createGateway } = await import(/* @vite-ignore */ gatewaySource("server.ts"));
const { gatewayUrl } = await import("$lib/film-api.ts");
const { files } = await import("$lib/files-store.svelte.ts");
const signing = await import("$lib/library-signing.svelte.ts");

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

let dir: string;
let gateway: { token: string; start(): Promise<string>; stop(): Promise<void> };
let base: string;
const FILM = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const PICTURE = Buffer.from("not really a jpeg, but bytes");

/** Wait until a synchronous address is drawn with its signature. */
async function drawn(read: () => string | null): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const url = read();
    if (url) return url;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the address was never signed");
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "web-library-media-"));
  const library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(library, { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  await mkdir(join(library, "tide", "output"), { recursive: true });
  await writeFile(join(library, "tide", "output", "render.mp4"), FILM);
  await writeFile(join(library, "tide", "output", "poster.jpg"), PICTURE);
  await writeFile(join(library, "tide", "still one.jpg"), PICTURE);

  vi.stubEnv("AVG_LIBRARY_ROOT", "");
  delete process.env.AVG_LIBRARY_ROOT;
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", "");
  delete process.env.AVG_OPERATOR_KEY_FILE;
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  base = (await gateway.start()).replace(/\/$/, "");
  // The studio holds the operator's key, which signs nothing itself.
  const operatorKey = (await readFile(config.operatorKey.file, "utf-8")).trim();
  client = new GatewayClient({ baseUrl: base, tokenProvider: () => operatorKey });
}, 60_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => signing.forgetLibrarySignatures());

describe("a film and a picture of the library (#221)", () => {
  test("the bare address the gateway's answers give is refused to an element", async () => {
    expect((await fetch(`${base}/library/tide/output/render.mp4`)).status).toBe(401);
  });

  test("a film's render plays: its signed address is read with ranges, with no header", async () => {
    expect(gatewayUrl("/library/tide/output/render.mp4")).toBeNull();
    const url = await drawn(() => gatewayUrl("/library/tide/output/render.mp4"));
    expect(url).toMatch(new RegExp(`^${base}/library/tide/output/render\\.mp4\\?exp=\\d+&sig=[\\w-]{43}$`));
    const first = await fetch(url, { headers: { range: "bytes=0-1023" } });
    expect(first.status).toBe(206);
    expect(Buffer.from(await first.arrayBuffer()).equals(FILM.subarray(0, 1024))).toBe(true);
    const seek = await fetch(url, { headers: { range: "bytes=3000-" } });
    expect(seek.status).toBe(206);
    expect(Buffer.from(await seek.arrayBuffer()).equals(FILM.subarray(3000))).toBe(true);
  });

  test("a poster and a level's picture show", async () => {
    const poster = await drawn(() => gatewayUrl("/library/tide/output/poster.jpg"));
    expect(Buffer.from(await (await fetch(poster)).arrayBuffer()).equals(PICTURE)).toBe(true);

    files.ref = { level: "channel", kind: "film", channel: "tide" } as typeof files.ref;
    const still = await drawn(() => files.mediaUrl("still one.jpg"));
    expect(still).toContain("/library/tide/still%20one.jpg?exp=");
    const res = await fetch(still);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PICTURE)).toBe(true);
  });

  test("the paths asked while one view draws are signed in one request", async () => {
    const asked: string[] = [];
    const real = client;
    client = new GatewayClient({
      baseUrl: base,
      tokenProvider: () => real.token,
      fetch: (input, init) => { asked.push(String(input)); return fetch(input, init); },
    });
    try {
      for (const p of ["a.mp4", "b.mp4", "c.mp4"]) expect(gatewayUrl(`/library/tide/output/${p}`)).toBeNull();
      await drawn(() => gatewayUrl("/library/tide/output/c.mp4"));
      expect(asked.filter((u) => u.endsWith("/api/library/signatures"))).toHaveLength(1);
    } finally {
      client = real;
    }
  });

  test("a signature near its end is asked again, and the old one is drawn meanwhile", async () => {
    const asked: string[] = [];
    const real = client;
    client = new GatewayClient({
      baseUrl: base,
      tokenProvider: () => real.token,
      fetch: (input, init) => { asked.push(String(input)); return fetch(input, init); },
    });
    try {
      const url = await drawn(() => gatewayUrl("/library/tide/output/render.mp4"));
      expect(asked).toHaveLength(1);
      // Still fresh: drawn as it is, nothing asked.
      expect(gatewayUrl("/library/tide/output/render.mp4")).toBe(url);
      await new Promise((r) => setTimeout(r, 20));
      expect(asked).toHaveLength(1);
      // A minute before its end: the old address is drawn, a new one asked.
      const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + (signing.SIGNATURE_LIFE_SECONDS - 60) * 1000);
      try {
        expect(gatewayUrl("/library/tide/output/render.mp4")).toBe(url);
      } finally {
        later.mockRestore();
      }
      await drawn(() => (asked.length === 2 ? "asked" : null));
      expect(asked[1]).toMatch(/\/api\/library\/signatures$/);
    } finally {
      client = real;
    }
  });

  test("bytes read by the studio itself go with its header", async () => {
    files.ref = { level: "channel", kind: "film", channel: "tide" } as typeof files.ref;
    const bytes = await files.mediaBytes("still one.jpg");
    expect(bytes && Buffer.from(bytes).equals(PICTURE)).toBe(true);
  });
});
