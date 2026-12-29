// What the gateway says of the type of what it sends (lib/answer-headers.ts):
// every answer says `nosniff`, and a file is a picture, a sound, a text or
// bytes, never a page or a script, whichever route serves it.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { signLibraryPath } from "@studio/contracts/src/library-signature.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { SVG_POLICY, sentType } from "../src/lib/answer-headers.js";
import { CONTENT_TYPES } from "../src/routes/workspace-files.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

let dir: string;
let gateway: GatewayInstance;
let base: string;
let auth: Record<string, string>;

const EPISODE = "kitchen/series/basics/episodes/ep-one";
const LEVELS = [["kitchen", "/api/channels/kitchen"], ["kitchen/series/basics", "/api/channels/kitchen/series/basics"], [EPISODE, "/api/channels/kitchen/series/basics/episodes/ep-one"]] as const;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><style>rect{fill:red}</style><rect width="8" height="8"/></svg>';
const FILES: Record<string, string> = {
  "page.html": "<p>a page</p>", "page.HTM": "<p>a page</p>", "page.xhtml": "<html/>", "feed.xml": "<a/>", "look.xsl": "<a/>", "code.js": "1", "code.mjs": "1", "old.mht": "x",
  "drawing.svg": SVG, "noname": "<p>a page</p>", "odd.zzz": "<p>a page</p>",
  "still.png": "png", "clip.mp4": "0123456789", "voice.wav": "wav", "notes.md": "# notes", "data.json": "{}", "subs.vtt": "WEBVTT", "paper.pdf": "pdf", "shape.glb": "glb",
};
/** What a browser may be told a file is, by its name, on any route that sends its bytes. */
const TYPES: Record<string, RegExp> = {
  "drawing.svg": /^image\/svg\+xml$/, "still.png": /^image\/png$/, "clip.mp4": /^video\/mp4$/, "voice.wav": /^audio\/(x-)?wav$/, "paper.pdf": /^application\/pdf$/, "shape.glb": /^model\/gltf-binary$/,
};
const RUN = /html|xml(?!$)|xslt|script|rfc822|multipart/;

const typeOf = (res: Response) => (res.headers.get("content-type") ?? "").split(";")[0]!;

beforeAll(async () => {
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  dir = await mkdtemp(join(tmpdir(), "gw-answer-headers-"));
  await mkdir(join(dir, "keys"));
  for (const [level] of LEVELS) {
    for (const [name, content] of Object.entries(FILES)) {
      const file = join(dir, "library", level, "notes", name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
  }
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [join(dir, "library")];
  config.logging.level = "error";
  gateway = await createGateway(config, resolveToken(config.token));
  base = await gateway.start();
  auth = { authorization: `Bearer ${gateway.token}` };
});
afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** A file's answer, held to what is sent of any file. */
function heldAsAFile(what: string, name: string, res: Response): void {
  expect(res.headers.get("x-content-type-options"), what).toBe("nosniff");
  expect(typeOf(res), what).not.toBe("");
  if (name !== "drawing.svg") expect(typeOf(res), what).not.toMatch(RUN);
  if (TYPES[name]) expect(typeOf(res), what).toMatch(TYPES[name]);
  expect(res.headers.get("content-security-policy"), what).toBe(name === "drawing.svg" ? SVG_POLICY : null);
}

describe("a file's bytes", () => {
  it("are sent as a picture, a sound, a text or bytes by the library's addresses, whole or in part", async () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    for (const [name, content] of Object.entries(FILES)) {
      const path = `/library/${EPISODE}/notes/${name}`;
      const signed = `${base}${path}?exp=${exp}&sig=${await signLibraryPath(gateway.token, path, exp)}`;
      const whole = await fetch(signed);
      expect(whole.status, name).toBe(200);
      heldAsAFile(`${name} by its address`, name, whole);
      expect(await whole.text(), name).toBe(content);
      const part = await fetch(signed, { headers: { range: "bytes=0-0" } });
      expect(part.status, name).toBe(206);
      heldAsAFile(`a part of ${name}`, name, part);
      expect((await part.arrayBuffer()).byteLength).toBe(1);
      heldAsAFile(`the head of ${name}`, name, await fetch(signed, { method: "HEAD" }));
      // Injected: this fetch says no-cache beside a tag of its own accord.
      const again = await gateway.app.inject({ method: "GET", url: signed.slice(base.length), headers: { host: new URL(base).host, "if-none-match": whole.headers.get("etag")! } });
      expect([again.statusCode, again.headers["x-content-type-options"]], name).toEqual([304, "nosniff"]);
    }
  });

  it("are sent so by each level's file routes, and as a kept version", async () => {
    for (const [, api] of LEVELS) {
      for (const name of Object.keys(FILES)) {
        const read = await fetch(`${base}${api}/file/notes/${name}`, { headers: auth });
        expect(read.status, name).toBe(200);
        heldAsAFile(`${api} ${name}`, typeOf(read) === "application/json" ? "" : name, read);

        const sent = await fetch(`${base}${api}/files`, { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ path: `notes/${name}`, content: "changed" }) });
        expect(sent.status, `${name}: ${await sent.text()}`).toBeLessThan(300);
        const { revisions } = await (await fetch(`${base}${api}/revisions?path=notes/${name}`, { headers: auth })).json() as { revisions: { id: string }[] };
        expect(revisions.length, name).toBeGreaterThan(0);
        const kept = await fetch(`${base}${api}/revisions?path=notes/${name}&id=${revisions[0]!.id}`, { headers: auth });
        expect(kept.status, name).toBe(200);
        heldAsAFile(`${api} ${name} as it was`, name, kept);
      }
    }
  });
});

describe("every other answer", () => {
  it("says nosniff: of a route, of a refusal, of a hook, of a preflight, of what is no address, of the event stream", async () => {
    const asked: [string, RequestInit?][] = [
      ["/health"], ["/openapi.json"], ["/api/channels", { headers: auth }], ["/api/channels"], ["/api/nowhere", { headers: auth }], ["/ws"], ["/library/a%2fb"], ["/api/%zz", { headers: auth }],
      ["/library/kitchen/notes/still.png"], ["/api/channels", { headers: { ...auth, "x-correlation-id": "../x" } }],
      ["/api/channels", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } }],
    ];
    for (const [path, init] of asked) {
      const res = await fetch(base + path, init);
      await res.text();
      expect(res.headers.get("x-content-type-options"), `${path} ${res.status}`).toBe("nosniff");
    }
    expect(await (await fetch(`${base}/api/%zz`)).json()).toMatchObject({ error: "BAD_REQUEST", correlationId: expect.any(String) });
    const stop = new AbortController();
    const stream = await fetch(`${base}/events`, { headers: auth, signal: stop.signal });
    expect([stream.headers.get("x-content-type-options"), typeOf(stream)]).toEqual(["nosniff", "text/event-stream"]);
    stop.abort();
  });
});

describe("the policy of an SVG", () => {
  it("lets it draw itself, and run and ask for nothing", () => {
    const said = SVG_POLICY.split(";").map((one) => one.trim()).sort();
    expect(said).toEqual(["default-src 'none'", "font-src data:", "img-src data:", "sandbox", "style-src 'unsafe-inline'"]);
  });
});

describe("the type sent for the one said", () => {
  it("is the same for every type the gateway names a file by", () => {
    for (const [end, type] of Object.entries(CONTENT_TYPES)) expect(sentType(type), end).toBe(type);
  });

  it("is a text for what a browser runs, bytes for what is not known, and the same for the rest", () => {
    for (const type of ["text/html", "TEXT/HTML; charset=utf-8", "application/xhtml+xml", "text/xml", "application/xml", "image/x+xml", "model/vnd.collada+xml", "text/javascript", "application/javascript", "application/xslt+xml", "text/anything"]) {
      expect(sentType(type), type).toBe("text/plain; charset=utf-8");
    }
    for (const type of ["multipart/related", "message/rfc822", "application/x-shockwave-flash", "application/vnd.any", ""]) expect(sentType(type), type).toBe("application/octet-stream");
    for (const type of ["image/svg+xml", "image/png", "video/mp4", "audio/mpeg", "application/json; charset=utf-8", "text/plain; charset=utf-8", "text/vtt", "font/woff2"]) expect(sentType(type), type).toBe(type);
  });
});
