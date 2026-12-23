// A polite client for public collections: it says who it is (Wikimedia
// requires a contact in the User-Agent), spaces its requests per host, retries
// what a server says to retry (429, 502, 503, 504) waiting what it asks, up to
// 30 s, and caches JSON answers for a day so the same search costs nothing.

import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ArchiveError } from "./errors.js";
import { isPublicAddress, notPublic, publicFetch } from "./public-address.js";
import type { Hosts, Http } from "./types.js";

/** The address without what is asked in it, which may hold a key. */
const publicUrl = (url: string) => { const u = new URL(url); return `${u.origin}${u.pathname}`; };

export interface HttpOptions {
  userAgent: string;
  /** Default `publicFetch`, which connects only to public addresses. One given instead has to hold that itself (`createPublicFetch`). */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** JSON answers are cached here for `cacheTtlMs`. None: no cache. */
  cacheDir?: string;
  cacheTtlMs?: number;
  now?: () => number;
  /** Least time between two requests to one host. Default 250 ms. */
  minIntervalMs?: number;
  timeoutMs?: number;
  /** Cancel requests and streamed downloads for this operation. */
  signal?: AbortSignal;
}

const RETRY = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 3;
const MAX_WAIT_MS = 30_000;
const DAY = 24 * 3600 * 1000;
/**
 * The most that is read of a JSON answer when whoever asks names no limit:
 * 32 MiB. The longest known are whole catalogues (Poly Haven's, Fontsource's)
 * and an Internet Archive item of thousands of files, a few MB each.
 */
export const MAX_ANSWER_BYTES = 32 * 1024 * 1024;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 5;

/** The headers that say who asks and for what. Any other may be a key, whatever it is called. */
const PLAIN_HEADERS = new Set(["accept", "accept-version", "aic-user-agent", "content-type", "referer", "user-agent"]);
const KEY_PARAMETER = /^(key|api_key|client_id|token|access_token)$/i;
const plainOnly = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).filter(([name]) => PLAIN_HEADERS.has(name.toLowerCase())));

/** What a request must keep to itself: the key it is said to carry, those its address names, and every header that is not plain. */
function keysOf(url: string, headers: Record<string, string> = {}, key?: string): string[] {
  return [
    ...(key ? [key] : []),
    ...[...new URL(url).searchParams].filter(([name]) => KEY_PARAMETER.test(name)).map(([, value]) => value),
    ...Object.entries(headers).filter(([name]) => !PLAIN_HEADERS.has(name.toLowerCase())).map(([, value]) => value.replace(/^(Bearer|Client-ID|Key|Token)\s+/i, "")),
  ].filter(Boolean);
}
const written = (key: string): string[] => [key, encodeURIComponent(key)];

/**
 * An address held to what may be asked: https, and one of the hosts. One
 * written as numbers that is not public is refused here too; a name is held
 * where it is connected to. What is refused is said by its host alone.
 */
function mayAsk(address: string, hosts: Hosts): URL {
  let url: URL;
  try { url = new URL(address); } catch { throw new ArchiveError("host-refused", "what was to be asked is not an address"); }
  const refuse = (why: string): never => { throw new ArchiveError("host-refused", `${url.hostname || url.protocol} ${why}${hosts === "any-public" ? "" : ": outside the provider's allowlist"}`); };
  if (url.protocol !== "https:") refuse("is not asked over https");
  if (url.username || url.password) refuse("comes with a name and a password in its address");
  if (hosts !== "any-public" && (url.port || !hosts.some((host) => url.hostname === host || (host.startsWith(".") && url.hostname.endsWith(host))))) refuse("is not one of its hosts");
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) && !isPublicAddress(literal)) throw notPublic(literal);
  return url;
}

export interface DownloadResult {
  sha256: string;
  bytes: number;
  mime: string;
}

export interface ArchiveHttp extends Http {
  /** `allowedHosts`, checked at every redirect: left out, only the host of `url`. */
  download(url: string, file: string, options?: { headers?: Record<string, string>; maxBytes?: number; allowedHosts?: Hosts }): Promise<DownloadResult>;
}

export function createHttp(options: HttpOptions): ArchiveHttp {
  const doFetch = options.fetch ?? publicFetch;
  const sleep = options.sleep ?? ((ms: number) => delay(ms, undefined, { signal: options.signal }));
  const now = options.now ?? Date.now;
  const minInterval = options.minIntervalMs ?? 250;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const ttl = options.cacheTtlMs ?? DAY;
  const lastByHost = new Map<string, Promise<number>>();

  /** Wait this host's turn: requests to one host leave at least `minInterval` apart. */
  async function turn(url: string): Promise<void> {
    const host = new URL(url).host;
    const previous = lastByHost.get(host) ?? Promise.resolve(Number.NEGATIVE_INFINITY);
    const mine = previous.then(async (last) => {
      const wait = last + minInterval - now();
      if (wait > 0) await sleep(wait);
      return now();
    });
    lastByHost.set(host, mine.catch(() => now()));
    await mine;
  }

  /**
   * The response, from one of `allowedHosts` over https, whatever redirects
   * lead to it (left out, only the host of `url`), its headers within `timeoutMs`. Its body is the caller's to
   * read; `abort` stops it (a download aborts when bytes stop coming). None of
   * `keys` is sent to a host that is not `url`'s, in an address or a header.
   */
  async function request(url: string, headers: Record<string, string> = {}, allowedHosts: Hosts = [new URL(url).hostname], method: "GET" | "POST" = "GET", body?: string, keys: string[] = []): Promise<{ response: Response; abort: () => void }> {
    for (let attempt = 0; ; attempt++) {
      options.signal?.throwIfAborted();
      await turn(url);
      options.signal?.throwIfAborted();
      let response: Response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`no answer from ${new URL(url).host} within ${timeoutMs} ms`)), timeoutMs);
      try {
        let target = mayAsk(url, allowedHosts);
        let sent: { method: "GET" | "POST"; body?: string; headers: Record<string, string> } = { method, body, headers: { "User-Agent": options.userAgent, ...headers } };
        for (let hops = 0; ; hops++) {
          response = await doFetch(target.href, { ...sent, signal: options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal, redirect: "manual" });
          if (!REDIRECT.has(response.status)) break;
          const location = response.headers.get("location");
          await response.body?.cancel().catch(() => undefined);
          if (!location || hops >= MAX_HOPS) throw new ArchiveError("http", `${target.host}: a redirect to nowhere, or more than ${MAX_HOPS}`);
          const next = mayAsk(URL.canParse(location, target.href) ? new URL(location, target.href).href : location, allowedHosts);
          if (next.host !== target.host) {
            const carried = [target.href, next.href, sent.body ?? ""];
            if (keys.flatMap(written).some((key) => carried.some((text) => text.includes(key)))) {
              throw new ArchiveError("host-refused", `${next.hostname} is not the host the key is for, and ${target.hostname} sent the request on to it`);
            }
            sent = { ...sent, headers: plainOnly(sent.headers) };
          }
          target = next;
          // As fetch does: a POST sent on by any but a 307 or a 308 is asked again as a GET.
          if (sent.method === "POST" && response.status < 307) {
            const { "Content-Type": _type, ...rest } = sent.headers;
            sent = { method: "GET", headers: rest };
          }
        }
      } catch (error) {
        clearTimeout(timer);
        options.signal?.throwIfAborted();
        if (error instanceof ArchiveError) throw error;
        if (attempt < MAX_RETRIES) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new ArchiveError("http", `${new URL(url).host}: request failed`);
      }
      clearTimeout(timer);
      if (response.ok) return { response, abort: () => controller.abort(new Error(`${new URL(url).host} stopped sending for ${timeoutMs} ms`)) };
      if (RETRY.has(response.status) && attempt < MAX_RETRIES) {
        const wait = retryAfter(response.headers.get("retry-after"), now()) ?? 1000 * 2 ** attempt;
        if (wait <= MAX_WAIT_MS) {
          await response.body?.cancel().catch(() => undefined);
          await sleep(wait);
          continue;
        }
      }
      await response.body?.cancel().catch(() => undefined);
      throw new ArchiveError(response.status === 404 ? "not-found" : "http", `${new URL(url).host} answered ${response.status} for ${publicUrl(url)}`);
    }
  }

  const cacheFile = (url: string, headers?: Record<string, string>, body?: unknown) => options.cacheDir && join(options.cacheDir,
    `${createHash("sha256").update(JSON.stringify([url, Object.entries(headers ?? {}).sort(), body ?? null])).digest("hex")}.json`);

  return {
    userAgent: options.userAgent,
    async json(url, { headers, cache = true, method = "GET", body, allowedHosts, maxBytes = MAX_ANSWER_BYTES, key } = {}) {
      options.signal?.throwIfAborted();
      if (allowedHosts) mayAsk(url, allowedHosts); // Before the cache: what may not be asked is not answered.
      const file = cache ? cacheFile(url, headers, body) : undefined;
      if (file) {
        try {
          const hit = JSON.parse(readFileSync(file, "utf-8")) as { at: number; body: unknown };
          if (now() - hit.at < ttl) return hit.body;
        } catch { /* a miss */ }
      }
      const keys = keysOf(url, headers, key);
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const { response, abort } = await request(url, { Accept: "application/json", ...(payload ? { "Content-Type": "application/json" } : {}), ...headers }, allowedHosts, method, payload, keys);
      const timer = setTimeout(abort, timeoutMs);
      const text = await textUpTo(response, maxBytes, url).finally(() => clearTimeout(timer));
      let parsed: unknown;
      try {
        // Some APIs echo their request (including keys). Never persist or return those secrets as provenance.
        let clean = text;
        for (const secret of keys.filter((k) => k.length >= 6).flatMap(written)) clean = clean.split(secret).join("[redacted]");
        parsed = JSON.parse(clean);
      } catch {
        throw new ArchiveError("bad-response", `${new URL(url).host} did not answer JSON for ${publicUrl(url)}`);
      }
      if (file) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify({ at: now(), body: parsed }));
      }
      return parsed;
    },
    async notify(url, { method, headers, allowedHosts }) {
      options.signal?.throwIfAborted();
      mayAsk(url, allowedHosts ?? [new URL(url).hostname]);
      await turn(url);
      options.signal?.throwIfAborted();
      const response = await doFetch(url, { method, headers: { "User-Agent": options.userAgent, ...headers }, redirect: "error", signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) })
        .catch((error: unknown) => { throw error instanceof ArchiveError ? error : new ArchiveError("http", `Download accounting failed: ${new URL(url).host}`); });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw new ArchiveError("http", `Download accounting failed: ${new URL(url).host} answered ${response.status}`);
    },
    async download(url, file, { headers, maxBytes = 2 * 1024 ** 3, allowedHosts } = {}) {
      const { response, abort } = await request(url, headers, allowedHosts, "GET", undefined, keysOf(new URL(url).origin, headers));
      const declared = Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new ArchiveError("too-large", `${publicUrl(url)} is ${declared} bytes, more than ${maxBytes}`);
      }
      if (!response.body) throw new ArchiveError("bad-response", `${publicUrl(url)} sent no body`);
      mkdirSync(dirname(file), { recursive: true });
      const partial = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part`;
      const hash = createHash("sha256");
      let bytes = 0;
      // No limit on the whole download, only on silence: a long video arrives as long as bytes keep coming.
      const source = Readable.fromWeb(response.body as never);
      const stall = () => {
        abort();
        source.destroy(new ArchiveError("http", `${new URL(url).host} stopped sending for ${timeoutMs} ms`));
      };
      let idle = setTimeout(stall, timeoutMs);
      const counted = source.map((chunk: Buffer) => {
        clearTimeout(idle);
        idle = setTimeout(stall, timeoutMs);
        bytes += chunk.length;
        if (bytes > maxBytes) throw new ArchiveError("too-large", `${publicUrl(url)} is more than ${maxBytes} bytes`);
        hash.update(chunk);
        return chunk;
      });
      try {
        await pipeline(counted, createWriteStream(partial));
        renameSync(partial, file);
      } catch (error) {
        rmSync(partial, { force: true });
        if (error instanceof ArchiveError) throw error;
        throw new ArchiveError("http", `${new URL(url).host}: ${(error as Error).message}`);
      } finally {
        clearTimeout(idle);
      }
      return { sha256: `sha256:${hash.digest("hex")}`, bytes, mime: (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() };
    },
  };
}

/** A body as text, up to `maxBytes`: past them the rest is not read. */
async function textUpTo(response: Response, maxBytes: number, url: string): Promise<string> {
  const refused = () => new ArchiveError("too-large", `${publicUrl(url)} answered more than ${maxBytes} bytes`);
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw refused();
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  for (let bytes = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return new TextDecoder().decode(Buffer.concat(chunks));
    bytes += value.length;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw refused();
    }
    chunks.push(value);
  }
}

/** Retry-After in milliseconds: seconds, or an HTTP date. */
export function retryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
