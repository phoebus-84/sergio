// A polite client for public collections: it says who it is (Wikimedia
// requires a contact in the User-Agent), spaces its requests per host, retries
// what a server says to retry (429, 502, 503, 504) waiting what it asks, up to
// 30 s, and caches JSON answers for a day so the same search costs nothing.

import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { checkAddress, fetchFrom, fetchPublic, guardedFetch, keyPattern, keysInHeaders, PublicFetchError } from "@av/public-fetch";
import { ArchiveError } from "./errors.js";
import { Line } from "./line.js";
import type { Hosts, Http } from "./types.js";

/** The address without what is asked in it, which may hold a key. */
const publicUrl = (url: string) => { const u = new URL(url); return `${u.origin}${u.pathname}`; };

export interface HttpOptions {
  userAgent: string;
  /** Default `guardedFetch` of @av/public-fetch, which connects only to public addresses. One given instead has to hold that itself. */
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
/** Headers a provider asks for that are no key. */
const PLAIN_HEADERS = ["accept-version", "aic-user-agent"];
const KEY_PARAMETER = /^(key|api_key|client_id|token|access_token)$/i;

/** What a request must keep to itself: the key it is said to carry, those its address names, and every header that is not plain. */
function keysOf(url: string, headers: Record<string, string> = {}, key?: string): string[] {
  return [
    ...(key ? [key] : []),
    ...[...new URL(url).searchParams].filter(([name]) => KEY_PARAMETER.test(name)).map(([, value]) => value),
    ...keysInHeaders(headers, PLAIN_HEADERS),
  ].filter(Boolean);
}
/** A refusal of @av/public-fetch, in this package's own words for one. */
const OWN = { "host-refused": "host-refused", "too-large": "too-large", "too-many-redirects": "http", unresolved: "http", "bad-status": "bad-response" } as const;
const own = (error: unknown): unknown => (error instanceof PublicFetchError ? new ArchiveError(OWN[error.code], error.message) : error);
/** A name that may resolve if it is asked again. */
const mayPass = (error: unknown): boolean => error instanceof PublicFetchError && (error.cause as { code?: string } | undefined)?.code === "EAI_AGAIN";
/** Its first address held to its hosts, before anything is asked or read from the cache. */
function mayAsk(url: string, hosts?: Hosts): void {
  try { checkAddress(url, hosts === "any-public" ? undefined : hosts); } catch (error) { throw own(error); }
}
/** An answer without the keys, wherever it says them back. Shorter than six characters is no key, and would be found everywhere. */
function without(keys: string[], answer: unknown): unknown {
  const long = keys.filter((key) => key.length >= 6);
  const patterns = long.map(keyPattern);
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return patterns.reduce((text, key) => text.replace(key, "[redacted]"), value);
    if (typeof value === "number") return long.includes(String(value)) ? "[redacted]" : value;
    if (Array.isArray(value)) return value.map(clean);
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, inside]) => [clean(name), clean(inside)])) : value;
  };
  return patterns.length ? clean(answer) : answer;
}

export interface DownloadResult {
  sha256: string;
  bytes: number;
  mime: string;
}

/** How long and how often one address is asked, when not as any other. */
export interface Asking {
  /** The most time from when a request leaves to its last byte. Left out, only silence is bounded. */
  withinMs?: number;
  /** How many times it is asked again after it failed. Default 3. */
  retries?: number;
  signal?: AbortSignal;
  /** Leave after the others that wait for the same host. */
  behind?: boolean;
}

export interface ArchiveHttp extends Http {
  /** `allowedHosts`, checked at every redirect: left out, only the host of `url`. `key`, as for `json`. */
  download(url: string, file: string, options?: { headers?: Record<string, string>; maxBytes?: number; allowedHosts?: Hosts; key?: string } & Asking): Promise<DownloadResult>;
}

export function createHttp(options: HttpOptions): ArchiveHttp {
  const doFetch = options.fetch ?? guardedFetch;
  const sleep = options.sleep ?? ((ms: number) => delay(ms, undefined, { signal: options.signal }));
  const now = options.now ?? Date.now;
  const minInterval = options.minIntervalMs ?? 250;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const ttl = options.cacheTtlMs ?? DAY;
  const hosts = new Map<string, { line: Line; last: number }>();

  /** Wait this host's turn: requests to one host leave at least `minInterval` apart, those `behind` after the others. */
  async function turn(url: string, behind = false): Promise<void> {
    const { host: name } = new URL(url);
    const host = hosts.get(name) ?? { line: new Line(), last: Number.NEGATIVE_INFINITY };
    hosts.set(name, host);
    const ready = async () => { const wait = host.last + minInterval - now(); if (wait > 0) await sleep(wait); };
    await host.line.take(async () => { host.last = now(); }, { ready, behind });
  }

  /**
   * The response, from one of `allowedHosts` over https, whatever redirects
   * lead to it (left out, only the host of `url`), its headers within `timeoutMs`. Its body is the caller's to
   * read; `abort` stops it (a download aborts when bytes stop coming). None of
   * `keys` is sent to a host that is not `url`'s, in an address or a header.
   */
  async function request(url: string, { headers = {}, allowedHosts = [new URL(url).hostname], method = "GET", body, keys = [], maxBytes, withinMs, retries = MAX_RETRIES, signal, behind }: {
    headers?: Record<string, string>; allowedHosts?: Hosts; method?: "GET" | "POST"; body?: string; keys?: string[]; maxBytes: number;
  } & Asking): Promise<{ response: Response; abort: () => void }> {
    const stops = [options.signal, signal].filter((one) => one !== undefined);
    const throwIfStopped = () => { for (const one of stops) one.throwIfAborted(); };
    for (let attempt = 0; ; attempt++) {
      throwIfStopped();
      await turn(url, behind);
      throwIfStopped();
      let response: Response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`no answer from ${new URL(url).host} within ${timeoutMs} ms`)), timeoutMs);
      try {
        const asking = {
          method, headers: { "User-Agent": options.userAgent, ...headers }, ...(body === undefined ? {} : { body }), keys, plainHeaders: PLAIN_HEADERS, maxBytes, fetch: doFetch,
          signal: AbortSignal.any([controller.signal, ...stops, ...(withinMs ? [AbortSignal.timeout(withinMs)] : [])]),
        };
        response = await (allowedHosts === "any-public" ? fetchPublic(url, asking) : fetchFrom(allowedHosts, url, asking));
      } catch (failed) {
        const error = own(failed);
        clearTimeout(timer);
        throwIfStopped();
        if (error instanceof ArchiveError && !(mayPass(failed) && attempt < retries)) throw error;
        if (attempt < retries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new ArchiveError("http", `${new URL(url).host}: request failed`);
      }
      clearTimeout(timer);
      if (response.ok) return { response, abort: () => controller.abort(new Error(`${new URL(url).host} stopped sending for ${timeoutMs} ms`)) };
      if (RETRY.has(response.status) && attempt < retries) {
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
      const { response, abort } = await request(url, { headers: { Accept: "application/json", ...(payload ? { "Content-Type": "application/json" } : {}), ...headers }, allowedHosts, method, body: payload, keys, maxBytes });
      const timer = setTimeout(abort, timeoutMs);
      const text = await response.text().catch((error: unknown) => { throw own(error); }).finally(() => clearTimeout(timer));
      let parsed: unknown;
      try {
        // Some APIs echo their request (including keys). Never persist or return those secrets as provenance.
        parsed = without(keys, JSON.parse(text));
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
        .catch((error: unknown) => { throw error instanceof PublicFetchError ? own(error) : new ArchiveError("http", `Download accounting failed: ${new URL(url).host}`); });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw new ArchiveError("http", `Download accounting failed: ${new URL(url).host} answered ${response.status}`);
    },
    async download(url, file, { headers, maxBytes = 2 * 1024 ** 3, allowedHosts, key, ...asking } = {}) {
      if (allowedHosts) mayAsk(url, allowedHosts); // Before anything reads the address as one.
      const { response, abort } = await request(url, { headers, allowedHosts, maxBytes, keys: keysOf(url, headers, key), ...asking });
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
        hash.update(chunk);
        return chunk;
      });
      try {
        await pipeline(counted, createWriteStream(partial));
        renameSync(partial, file);
      } catch (failed) {
        const error = own(failed);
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

/** Retry-After in milliseconds: seconds, or an HTTP date. */
export function retryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
