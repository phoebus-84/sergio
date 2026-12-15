// The library's files are served under /library/ only to a request that
// carries a credential: a signature in the address, for one path and a short
// time, or the token in the Authorization header (#221, ADR-0071).
//
// It was served to anyone who could reach the port: every file of every film
// (the script, the notes, the manifests, the journal), and its pictures and
// sound to any web page that knew or guessed a path.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { createFilm } from "@studio/film";
import { signLibraryPath, LIBRARY_SIGNATURE_MAX_LIFE_SECONDS } from "@studio/contracts/src/library-signature.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { servedFile, type MountFs } from "../src/routes/library.js";

let dir: string;
let library: string;
let gateway: GatewayInstance;
let base: URL;
let operatorKey: string;

const RENDER = "/library/tide/output/render.mp4";
const NOTES = "/library/tide/notes.md";
const BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

const now = () => Math.floor(Date.now() / 1000);

/** A request sent as written: `fetch` folds `..`, `%2e` and doubled slashes away before it leaves. */
function raw(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: base.hostname, port: base.port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** The address of `path` signed with `token` until `exp`, as a client that holds the token makes it. */
async function signed(path: string, exp = now() + 600, token = gateway.token): Promise<string> {
  return `${path}?exp=${exp}&sig=${await signLibraryPath(token, path, exp)}`;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-library-signature-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(library, { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  await mkdir(join(library, "tide", "output"), { recursive: true });
  await writeFile(join(library, "tide", "output", "render.mp4"), BYTES);
  await writeFile(join(library, "tide", "output", "other.mp4"), Buffer.from("another file"));
  await writeFile(join(library, "tide", "notes.md"), "# Notes\nThe ending is a secret.\n");
  await mkdir(join(library, "tide", "output", "folder"), { recursive: true });
  // Outside the library, and a link to it from inside.
  await mkdir(join(dir, "outside"), { recursive: true });
  await writeFile(join(dir, "outside", "secret.txt"), "outside the library");
  await symlink(join(dir, "outside", "secret.txt"), join(library, "tide", "output", "escape.txt"));
  await symlink(join(dir, "outside"), join(library, "tide", "elsewhere"));
  // A link that stays inside the library is served under the name signed.
  await symlink(join(library, "tide", "output", "render.mp4"), join(library, "tide", "output", "latest.mp4"));
  // A link to a dot file inside the library is not served.
  await writeFile(join(library, "tide", ".env"), "FAL_KEY=not-served");
  await symlink(join(library, "tide", ".env"), join(library, "tide", "output", "env.txt"));

  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  base = new URL(await gateway.start());
  const { readFileSync } = await import("node:fs");
  operatorKey = readFileSync(config.operatorKey.file, "utf-8").trim();
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("without a credential (#221)", () => {
  for (const path of [RENDER, NOTES]) {
    it(`${path} is refused 401, and nothing of the file is sent`, async () => {
      const res = await raw(path);
      expect(res.status).toBe(401);
      expect(res.body.toString()).not.toContain("secret");
      expect(JSON.parse(res.body.toString())).toMatchObject({ error: "UNAUTHORIZED" });
    });
  }

  it("a range is refused as the whole file is", async () => {
    expect((await raw(RENDER, { range: "bytes=0-9" })).status).toBe(401);
  });

  it("a file that is not there is refused the same: nothing says whether it is", async () => {
    const res = await raw("/library/tide/output/none.mp4");
    expect(res.status).toBe(401);
  });

  it("the token in the address opens nothing: it is never put in one", async () => {
    expect((await raw(`${RENDER}?token=${encodeURIComponent(gateway.token)}`)).status).toBe(401);
  });

  it("a page of another origin is refused the same", async () => {
    expect((await raw(RENDER, { origin: "https://example.org" })).status).toBe(401);
  });
});

describe("with a signature in the address", () => {
  it("a media file and the notes are served, and a film is read with ranges", async () => {
    const whole = await raw(await signed(RENDER));
    expect(whole.status).toBe(200);
    expect(whole.headers["content-type"]).toBe("video/mp4");
    expect(Buffer.compare(whole.body, BYTES)).toBe(0);

    const part = await raw(await signed(RENDER), { range: "bytes=10-19" });
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 10-19/1000");
    expect(Buffer.compare(part.body, BYTES.subarray(10, 20))).toBe(0);

    const notes = await raw(await signed(NOTES));
    expect(notes.status).toBe(200);
    expect(notes.body.toString()).toContain("The ending");
  });

  it("an encoding of the same path is the same path", async () => {
    await writeFile(join(library, "tide", "output", "first cut.mp4"), "a cut");
    const exp = now() + 600;
    const sig = await signLibraryPath(gateway.token, "/library/tide/output/first%20cut.mp4", exp);
    expect((await raw(`/library/tide/output/first%20cut.mp4?exp=${exp}&sig=${sig}`)).status).toBe(200);
    expect((await raw(`/library/tide/output/first%20c%75t.mp4?exp=${exp}&sig=${sig}`)).status).toBe(200);
  });

  it("a range past the end is still answered 416", async () => {
    const res = await raw(await signed(RENDER), { range: "bytes=5000-" });
    expect(res.status).toBe(416);
  });

  it("a link that stays in the library is served under the name it was signed for", async () => {
    const res = await raw(await signed("/library/tide/output/latest.mp4"));
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, BYTES)).toBe(0);
  });

  it("a file that is not there, or a folder, answers 404 to a valid signature", async () => {
    expect((await raw(await signed("/library/tide/output/none.mp4"))).status).toBe(404);
    expect((await raw(await signed("/library/tide/output/folder"))).status).toBe(404);
  });
});

describe("a signature opens its own path and nothing else", () => {
  it("not another file", async () => {
    const exp = now() + 600;
    const sig = await signLibraryPath(gateway.token, RENDER, exp);
    for (const path of ["/library/tide/output/other.mp4", NOTES, "/library/tide/output/render.mp4x", "/library/tide/output"]) {
      const res = await raw(`${path}?exp=${exp}&sig=${sig}`);
      expect(res.status, path).toBe(403);
    }
  });

  it("not through `..`, `%2e`, a doubled slash or a trailing slash", async () => {
    const exp = now() + 600;
    const sig = await signLibraryPath(gateway.token, RENDER, exp);
    for (const path of [
      "/library/tide/output/../notes.md",
      "/library/tide/output/%2e%2e/notes.md",
      "/library/tide/output/%2E%2E/notes.md",
      "/library/tide/./output/render.mp4",
      "/library/tide/%2e/output/render.mp4",
      "/library/tide//output/render.mp4",
      "/library/tide/output/render.mp4/",
      "/library//tide/output/render.mp4",
      "/library/tide/output%2frender.mp4",
      "/library/tide/output%5crender.mp4",
      "/library/tide/output/../../tide/output/render.mp4",
    ]) {
      const res = await raw(`${path}?exp=${exp}&sig=${sig}`);
      expect(res.status, path).toBe(403);
      expect(res.body.toString(), path).not.toContain("The ending");
    }
  });

  it("not another case of it", async () => {
    const exp = now() + 600;
    const sig = await signLibraryPath(gateway.token, RENDER, exp);
    expect((await raw(`/library/tide/output/RENDER.mp4?exp=${exp}&sig=${sig}`)).status).toBe(403);
    expect((await raw(`/library/Tide/output/render.mp4?exp=${exp}&sig=${sig}`)).status).toBe(403);
  });

  it("not a link that leads out of the library, even signed for the link", async () => {
    for (const path of ["/library/tide/output/escape.txt", "/library/tide/elsewhere/secret.txt"]) {
      const res = await raw(await signed(path));
      expect(res.status, path).toBe(404);
      expect(res.body.toString(), path).not.toContain("outside the library");
    }
  });

  it("not a dot file, signed for it or for a link to it", async () => {
    for (const path of ["/library/tide/.env", "/library/tide/output/env.txt"]) {
      const res = await raw(await signed(path));
      expect(res.status, path).toBe(404);
      expect(res.body.toString(), path).not.toContain("not-served");
    }
  });

  it("not past its time", async () => {
    const res = await raw(await signed(RENDER, now() - 1));
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body.toString())).toMatchObject({ error: "FORBIDDEN", details: { reason: "SIGNATURE_EXPIRED" } });
  });

  it("not one that would live longer than a signature may", async () => {
    const res = await raw(await signed(RENDER, now() + LIBRARY_SIGNATURE_MAX_LIFE_SECONDS + 3600));
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body.toString())).toMatchObject({ details: { reason: "SIGNATURE_TOO_LONG" } });
  });

  it("not one made with another token, nor with the operator's key", async () => {
    for (const token of ["another-token", operatorKey]) {
      const res = await raw(await signed(RENDER, now() + 600, token));
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body.toString())).toMatchObject({ details: { reason: "SIGNATURE_INVALID" } });
    }
  });

  it("not one whose time was changed, nor one cut short, nor one given twice", async () => {
    const exp = now() + 600;
    const sig = await signLibraryPath(gateway.token, RENDER, exp);
    for (const query of [
      `exp=${exp + 1}&sig=${sig}`,
      `exp=${exp}&sig=${sig.slice(0, -1)}`,
      `exp=${exp}&sig=${sig}x`,
      `exp=0${exp}&sig=${sig}`,
      `exp=${exp}&sig=${sig}&sig=${sig}`,
      `exp=${exp}&exp=${exp}&sig=${sig}`,
      `exp=${exp}`,
      `sig=${sig}`,
    ]) {
      const res = await raw(`${RENDER}?${query}`);
      expect([401, 403], query).toContain(res.status);
    }
  });
});

describe("with the token or the operator's key in the Authorization header", () => {
  it("the mount is opened, ranges included", async () => {
    for (const credential of [gateway.token, operatorKey]) {
      const res = await raw(RENDER, { authorization: `Bearer ${credential}`, range: "bytes=0-9" });
      expect(res.status).toBe(206);
    }
  });

  it("another bearer is refused", async () => {
    expect((await raw(RENDER, { authorization: "Bearer not-the-token" })).status).toBe(401);
  });
});

describe("POST /api/library/signatures", () => {
  const ask = (body: unknown, credential: string | null = operatorKey) =>
    fetch(new URL("/api/library/signatures", base), {
      method: "POST",
      headers: { "content-type": "application/json", ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
      body: JSON.stringify(body),
    });

  it("signs many paths in one request, as its schema says, and each address opens its file", async () => {
    const res = await ask({ paths: [RENDER, NOTES, "/library/tide/output/first%20cut.mp4"] });
    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(validateLibraryAnswer("LibrarySignatures", answer)).toEqual([]);
    expect(answer.signed.map((s: { path: string }) => s.path)).toEqual([RENDER, NOTES, "/library/tide/output/first%20cut.mp4"]);
    expect(answer.expires).toBeGreaterThan(now());
    expect(answer.expires).toBeLessThanOrEqual(now() + 3600 + 5);
    for (const { url } of answer.signed) expect((await raw(url)).status, url).toBe(200);
    // What the route signs is what a client holding the token signs.
    expect(answer.signed[0].url).toBe(`${RENDER}?exp=${answer.expires}&sig=${await signLibraryPath(gateway.token, RENDER, answer.expires)}`);
  });

  it("takes a life up to the longest a signature may have", async () => {
    const answer = await (await ask({ paths: [RENDER], life: 120 })).json();
    expect(answer.expires).toBeLessThanOrEqual(now() + 120 + 5);
    expect((await ask({ paths: [RENDER], life: LIBRARY_SIGNATURE_MAX_LIFE_SECONDS + 1 })).status).toBe(400);
    expect((await ask({ paths: [RENDER], life: 0 })).status).toBe(400);
  });

  it("is answered to the agent's token too", async () => {
    expect((await ask({ paths: [RENDER] }, gateway.token)).status).toBe(200);
  });

  it("is refused without a credential", async () => {
    expect((await ask({ paths: [RENDER] }, null)).status).toBe(401);
  });

  it("refuses a path the mount serves nothing at", async () => {
    for (const path of ["/library/tide/../notes.md", "/library/tide//notes.md", "/elsewhere/a.mp4", "/library/tide/%2e%2e/x"]) {
      const res = await ask({ paths: [RENDER, path] });
      expect(res.status, path).toBe(400);
    }
    expect((await ask({ paths: [] })).status).toBe(400);
  });
});

describe("on a disk that folds case", () => {
  // A disk of macOS or Windows finds `RENDER.MP4` when `render.mp4` is there,
  // and its real path names the file as it is written. A signature made for
  // `RENDER.MP4` is for another path than the file's: refused.
  const disk = (files: Record<string, string[]>): MountFs => ({
    realpath: async (file) => {
      const lower = file.toLowerCase();
      const known = Object.keys(files).flatMap((d) => [d, ...files[d]!.map((n) => `${d}/${n}`)]);
      const found = known.find((k) => k.toLowerCase() === lower);
      if (!found) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return found;
    },
    readdir: async (d) => files[Object.keys(files).find((k) => k.toLowerCase() === d.toLowerCase())!] ?? [],
    stat: async (file) => ({ isFile: () => !(file in files) }),
  });
  const files = { "/lib": ["tide"], "/lib/tide": ["render.mp4"] };

  it("serves the file under the case it is written in", async () => {
    expect(await servedFile("/lib", ["tide", "render.mp4"], disk(files))).toEqual({ realRoot: "/lib", relative: join("tide", "render.mp4") });
  });

  it("refuses it under another", async () => {
    expect(await servedFile("/lib", ["tide", "RENDER.mp4"], disk(files))).toBeNull();
    expect(await servedFile("/lib", ["TIDE", "render.mp4"], disk(files))).toBeNull();
  });
});

describe("the ADR's worked example (ADR-0071)", () => {
  it("is the signature the gateway checks, for the path the address names", async () => {
    const { createLibrarySigner } = await import("../src/auth/library-signature.js");
    const { canonicalLibraryPath } = await import("@studio/contracts/src/library-signature.mjs");
    const signer = createLibrarySigner("example-token-not-a-real-one");
    const path = canonicalLibraryPath("/library/tide/output/first%20cut.mp4")!;
    expect(path).toBe("/library/tide/output/first cut.mp4");
    const sig = "SQueUAx86x14IQuIcu7ptryqCvNQMOZyx8_nCvEu1X8";
    expect(signer.sign(path, 1767225600)).toBe(sig);
    expect(signer.check(path, "1767225600", sig, 1767225600 - 60)).toBeNull();
  });
});
