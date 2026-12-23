/** What fal's answer names is asked only where it may be (ADR-0101): the key at fal, a file at a public address over https. */

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicFetchError } from "@av/public-fetch";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFalClient, FalClientImpl } from "../src/client.js";
import { ProfileContract } from "../src/contracts/v1.js";
import { HttpDownloader } from "../src/downloader.js";
import { fluxDevV1, HYPER3D_CLIPS_ENDPOINT } from "../src/profiles.js";
import { NoopSleeper } from "../src/sleeper.js";
import { FetchTransport, PublicTransport } from "../src/transport.js";
import type { GenerationInput, HttpRequest, Transport } from "../src/types.js";
import { MockServer } from "./fixtures/mock-server.js";

const KEY = "fal-key-never-print-me";
const QUEUE = "https://queue.fal.run";
const logger = { info() {}, warn() {}, error() {}, debug() {} } as never;
const input: GenerationInput = {
  idempotencyKey: "k", binding: { endpointId: "fal-ai/flux/dev", contractVersion: "v1", baseUrl: "" }, parameters: { prompt: "a street" }, timeoutMs: 60_000,
};

let server: MockServer;
beforeAll(async () => { server = new MockServer(); await server.start(); });
afterAll(() => server.stop());
beforeEach(() => server.reset());
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const client = (transport?: Transport, more: { storageUrl?: string; queueUrl?: string; baseUrl?: string } = {}) => new FalClientImpl({
  config: { falKey: KEY, baseUrl: more.baseUrl ?? "https://fal.run", defaultTimeoutMs: 1000, maxRetries: 0 },
  contracts: [new ProfileContract(fluxDevV1)], sleeper: new NoopSleeper(), logger, ...(transport ? { transport } : {}),
  ...(more.storageUrl ? { storageUrl: more.storageUrl } : {}), ...(more.queueUrl ? { queueUrl: more.queueUrl } : {}),
});

describe("fal's key", () => {
  /** A queue that answers a job with these addresses, and whoever else is asked with a finished one. */
  const queue = (named: Record<string, string>, status: Record<string, unknown> = {}) => {
    const asked: HttpRequest[] = [];
    const transport: Transport = { request: async (req) => {
      asked.push(req);
      const body = req.method === "POST" ? { request_id: "req-1", ...named }
        : req.url.endsWith("/status") ? { status: "COMPLETED", ...status } : { images: [{ url: "https://fal.media/i.png", content_type: "image/png" }] };
      return { status: 200, headers: {}, body: JSON.stringify(body) };
    } };
    return { asked, made: () => client(transport).submitAndWait(input) };
  };

  it("goes to the queue, wherever on it an answer says", async () => {
    const { asked, made } = queue({ status_url: `${QUEUE}/elsewhere/status`, response_url: `${QUEUE}/elsewhere` });
    expect((await made()).outputs).toHaveLength(1);
    expect(asked.map(({ url }) => url)).toEqual([`${QUEUE}/fal-ai/flux/dev`, `${QUEUE}/elsewhere/status`, `${QUEUE}/elsewhere`]);
  });

  it("goes to no other address an answer names, and the refusal says the host and the job", async () => {
    const good = { status_url: `${QUEUE}/job/status`, response_url: `${QUEUE}/job` };
    for (const [elsewhere, host] of [
      ["https://elsewhere.example/status", "https://elsewhere.example"], ["http://queue.fal.run/status", "http://queue.fal.run"],
      ["https://queue.fal.run:8443/status", "https://queue.fal.run:8443"], ["https://queue.fal.run@elsewhere.example/status", "https://elsewhere.example"],
      ["https://queue.fal.run.elsewhere.example/status", "https://queue.fal.run.elsewhere.example"], ["nothing", "what fal named"],
    ] as const) {
      for (const [named, status] of [
        [{ ...good, status_url: elsewhere }], [{ ...good, response_url: elsewhere }],
        [good, { response_url: elsewhere }], [good, { result_url: elsewhere }],
      ] as [Record<string, string>, Record<string, unknown>?][]) {
        const { asked, made } = queue(named, status);
        const error = await made().then(() => undefined, (e: Error & { requestId?: string }) => e);
        expect(error, elsewhere).toMatchObject({ code: "FAL_HOST_REFUSED", requestId: "req-1" });
        expect(error!.message).toContain(`${host} is not where fal's queue or API is`);
        expect(error!.message).toMatch(/fal has the job: it may finish, and be charged\. Its result can be asked of fal, with the key, as request req-1 of fal-ai\/flux\/dev/);
        expect(error!.message).not.toContain(KEY);
        expect(asked.every(({ url }) => url.startsWith(`${QUEUE}/`)), elsewhere).toBe(true);
      }
    }
  });

  it("a base address that is empty or not whole changes neither where the key goes nor what a refusal says", async () => {
    for (const baseUrl of ["", "fal.run", "localhost:8080"]) {
      for (const elsewhere of ["https://elsewhere.example/status", "data:application/json,{}"]) {
        const asked: string[] = [];
        const transport: Transport = { request: async (req) => { asked.push(req.url); return { status: 200, headers: {}, body: JSON.stringify({ request_id: "req-1", status_url: elsewhere }) }; } };
        await expect(client(transport, { baseUrl }).submitAndWait(input), `${baseUrl} ${elsewhere}`).rejects.toMatchObject({ code: "FAL_HOST_REFUSED", requestId: "req-1", message: expect.stringContaining("fal has the job") });
        expect(asked).toEqual([`${QUEUE}/fal-ai/flux/dev`]);
      }
    }
    vi.stubEnv("FAL_BASE_URL", " ");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { urls.push(url); return new Response("{}"); });
    await createFalClient("k").lookup(HYPER3D_CLIPS_ENDPOINT);
    expect(urls).toEqual([`https://fal.run/${HYPER3D_CLIPS_ENDPOINT}`]);
  });

  it("does not follow a redirect", async () => {
    server.expect("POST", "/fal-ai/flux/dev", 200, { request_id: "req-1", status_url: `${server.url}/job/status` });
    server.expect("GET", "/job/status", 307, {}, { headers: { location: `http://localhost:${server.port}/elsewhere` } });
    await expect(client(undefined, { queueUrl: server.url }).submitAndWait(input)).rejects.toMatchObject({ code: "FAL_HTTP_ERROR", status: 307 });
    expect(server.received.map(({ path }) => path)).toEqual(["/fal-ai/flux/dev", "/job/status"]);
  });
});

describe("a person's file", () => {
  const file = { bytes: new Uint8Array([1, 2, 3]), fileName: "line.wav", contentType: "audio/wav" };

  it("is sent to no address that is not public and over https, and the key with it to none", async () => {
    for (const uploadUrl of [`${server.url}/put`, "https://127.0.0.1/put", "https://169.254.169.254/put", "https://localhost/put", "http://bucket.example/put"]) {
      server.reset();
      server.expect("POST", "/storage/upload/initiate?storage_type=fal-cdn-v3", 200, { upload_url: uploadUrl, file_url: "https://cdn.example/line.wav" });
      server.expect("PUT", "/put", 200, "");
      await expect(client(undefined, { storageUrl: server.url }).uploadFile(file), uploadUrl).rejects.toMatchObject({ code: "FAL_HOST_REFUSED" });
      expect(server.received.map(({ method }) => method)).toEqual(["POST"]);
    }
  });

  it("goes as it is, with no key, and not on to where a storage host redirects", async () => {
    const asked: [string, RequestInit][] = [];
    const answers = [new Response(""), new Response(null, { status: 307, headers: { location: "https://elsewhere.example/put" } })];
    const transport = new PublicTransport({ fetch: (async (url: string, init: RequestInit) => { asked.push([url, init]); return answers.shift()!; }) as typeof fetch });
    const put = () => transport.request({ method: "PUT", url: "https://bucket.example/put?sig=1", headers: { "content-type": "audio/wav" }, body: file.bytes });
    expect((await put()).status).toBe(200);
    expect(asked[0]).toEqual(["https://bucket.example/put?sig=1", expect.objectContaining({ method: "PUT", headers: { "content-type": "audio/wav" }, body: file.bytes })]);
    await expect(put()).rejects.toMatchObject({ code: "FAL_HOST_REFUSED" });
    expect(asked).toHaveLength(2);
  });
});

describe("a file fal made", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "fal-download-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const web = (answer: (url: string) => Response, maxBytes?: number) => {
    const asked: string[] = [];
    return { asked, downloader: new HttpDownloader({ ...(maxBytes ? { maxBytes } : {}), fetch: (async (url: string) => { asked.push(url); return answer(url); }) as typeof fetch }) };
  };

  it("is asked only over https and at a public address, by whatever redirect", async () => {
    server.expect("GET", "/clip.mp4", 200, "a clip");
    for (const url of [`${server.url}/clip.mp4`, "https://10.0.0.1/clip.mp4", "https://localhost/clip.mp4"]) {
      await expect(new HttpDownloader().download(url, join(dir, "x")), url).rejects.toMatchObject({ code: "FAL_DOWNLOAD_ERROR", retryable: false });
    }
    expect(server.received).toEqual([]);
    for (const location of ["http://cdn.example/clip.mp4", "https://192.168.1.1/clip.mp4"]) {
      const { asked, downloader } = web(() => new Response(null, { status: 302, headers: { location } }));
      await expect(downloader.download("https://fal.media/clip.mp4", join(dir, "x"))).rejects.toMatchObject({ code: "FAL_DOWNLOAD_ERROR" });
      expect(asked).toEqual(["https://fal.media/clip.mp4"]);
    }
    expect(existsSync(join(dir, "x"))).toBe(false);
  });

  it("may be 2 GiB and no more, unless another limit is said", async () => {
    const saying = (bytes: number) => new HttpDownloader({ fetch: (async () => new Response("x", { headers: { "content-length": String(bytes) } })) as unknown as typeof fetch }).download("https://fal.media/clip.mp4", join(dir, "x"));
    await expect(saying(2 * 1024 ** 3 + 1)).rejects.toMatchObject({ code: "FAL_DOWNLOAD_ERROR", message: expect.stringContaining("more than 2147483648 bytes") });
    expect(await saying(2 * 1024 ** 3)).toMatchObject({ contentLength: 2 * 1024 ** 3 });
  });

  it("is written whole after a redirect to another public host, and not at all past the limit", async () => {
    const moved = web((url) => (url === "https://fal.media/clip.mp4" ? new Response(null, { status: 302, headers: { location: "https://v3.fal.media/clip.mp4" } }) : new Response("a clip")));
    const sha256 = createHash("sha256").update("a clip").digest("hex");
    expect(await moved.downloader.download("https://fal.media/clip.mp4", join(dir, "clip.mp4"), sha256)).toMatchObject({ sha256 });
    expect(readFileSync(join(dir, "clip.mp4"), "utf-8")).toBe("a clip");
    // One that says its size, and one that does not.
    for (const headers of [{ "content-length": "7" }, undefined]) {
      const { downloader } = web(() => new Response("a clip!", headers ? { headers } : {}), 6);
      await expect(downloader.download("https://fal.media/clip.mp4", join(dir, "long.mp4"))).rejects.toMatchObject({ code: "FAL_DOWNLOAD_ERROR", message: expect.stringContaining("more than 6 bytes") });
      expect(existsSync(join(dir, "long.mp4"))).toBe(false);
    }
  });
});

it("a name that does not resolve is the network's failure, not a refusal", async () => {
  const fetch = (async () => { throw new PublicFetchError("unresolved", "bucket.example: its name did not resolve here"); }) as unknown as typeof globalThis.fetch;
  const failed = { code: "FAL_NETWORK_ERROR", message: expect.stringContaining("bucket.example: its name did not resolve here") };
  await expect(new PublicTransport({ fetch }).request({ method: "PUT", url: "https://bucket.example/put", headers: {} })).rejects.toMatchObject(failed);
  await expect(new HttpDownloader({ fetch }).download("https://bucket.example/a.mp4", join(tmpdir(), "never"))).rejects.toMatchObject(failed);
});

it("a request that does not go through says why", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND queue.fal.run") }); });
  await expect(new FetchTransport().request({ method: "GET", url: QUEUE, headers: {} })).rejects.toMatchObject({ code: "FAL_NETWORK_ERROR", message: expect.stringContaining("ENOTFOUND queue.fal.run") });
});
