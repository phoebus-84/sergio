/**
 * The library's files, as addresses an `<img>`, a `<video>` or an `<audio>`
 * can load (#221, ADR-0071).
 *
 * The gateway serves `/library/<path>` only to a request with a credential.
 * An element cannot send the Authorization header, so it is given an address
 * signed for its one path and a few hours, which the gateway's
 * `POST /api/library/signatures` makes: the studio may hold only the
 * operator's key, which signs nothing itself.
 *
 * `libraryUrl(path)` is synchronous, for templates: the first time a path is
 * asked it answers null and asks the gateway, with every other path asked in
 * the same tick, in one request; the answer lands in a reactive map, and the
 * element is drawn again with its address. A signature with less than
 * RENEW_BEFORE_SECONDS left is asked again, and the old one is answered
 * until the new one comes. A `fetch` needs none of this: it sends the header
 * (`libraryFetch`).
 */
import { SvelteMap } from "svelte/reactivity";
import { getGatewayClient } from "./gateway.svelte.ts";

/** How long the studio asks a signature to live, in seconds: an evening at the cut, within the gateway's twelve hours. */
export const SIGNATURE_LIFE_SECONDS = 4 * 60 * 60;
/** A signature with less than this left is asked again, in seconds. */
export const RENEW_BEFORE_SECONDS = 5 * 60;
/** After a signing request fails, how long its paths wait before they are asked again, in milliseconds. */
const RETRY_AFTER_MS = 30_000;
/** The most paths one request asks (the gateway takes a thousand). */
const BATCH = 500;

interface Signed {
  /** The signed address, relative to the gateway: `/library/…?exp=…&sig=…`. */
  url: string;
  /** Unix seconds. */
  expires: number;
}

const signed = new SvelteMap<string, Signed>();
const queued = new Set<string>();
const inFlight = new Set<string>();
const failedAt = new Map<string, number>();
let flushing: Promise<void> | null = null;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Whether `path` is one the gateway's library mount serves, as the answers give it. */
export function isLibraryPath(path: string | null | undefined): path is string {
  return typeof path === "string" && path.startsWith("/library/");
}

async function askSignatures(paths: string[]): Promise<void> {
  const client = getGatewayClient();
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    for (const p of batch) inFlight.add(p);
    try {
      const answer = await client.fetchJSON<{ expires: number; signed: { path: string; url: string }[] }>("/api/library/signatures", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paths: batch, life: SIGNATURE_LIFE_SECONDS }),
      });
      for (const entry of answer.signed) {
        signed.set(entry.path, { url: entry.url, expires: answer.expires });
        failedAt.delete(entry.path);
      }
    } catch {
      const at = Date.now();
      for (const p of batch) failedAt.set(p, at);
    } finally {
      for (const p of batch) inFlight.delete(p);
    }
  }
}

function flushSoon(): void {
  if (flushing) return;
  flushing = (async () => {
    // Everything asked while this tick draws goes in one request.
    await Promise.resolve();
    const paths = [...queued];
    queued.clear();
    try {
      if (paths.length > 0) await askSignatures(paths);
    } finally {
      flushing = null;
      if (queued.size > 0) flushSoon();
    }
  })();
}

function fresh(entry: Signed | undefined, margin: number): entry is Signed {
  return entry !== undefined && entry.expires - nowSeconds() > margin;
}

function ask(path: string): void {
  if (inFlight.has(path) || queued.has(path)) return;
  const failed = failedAt.get(path);
  if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return;
  queued.add(path);
  flushSoon();
}

/**
 * The address the browser loads for a path the gateway's answers give.
 * A library path is answered signed, or null while its signature is asked;
 * any other path is the gateway's base and the path, as before.
 */
export function libraryUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = getGatewayClient().baseUrl;
  if (!isLibraryPath(path)) return `${base}${path}`;
  const entry = signed.get(path);
  if (fresh(entry, RENEW_BEFORE_SECONDS)) return `${base}${entry.url}`;
  ask(path);
  const old = signed.get(path);
  return fresh(old, 0) ? `${base}${old.url}` : null;
}

/**
 * The signed addresses of `paths`, asked now and awaited: for code that sets
 * an address once rather than drawing it (a frame of the cut, an episode's
 * assets). A path that could not be signed is absent.
 */
export async function signLibraryUrls(paths: readonly string[]): Promise<Map<string, string>> {
  const base = getGatewayClient().baseUrl;
  const wanted = [...new Set(paths.filter(isLibraryPath))];
  const missing = wanted.filter((p) => !fresh(signed.get(p), RENEW_BEFORE_SECONDS));
  if (missing.length > 0) await askSignatures(missing);
  const out = new Map<string, string>();
  for (const p of wanted) {
    const entry = signed.get(p);
    if (fresh(entry, 0)) out.set(p, `${base}${entry.url}`);
  }
  return out;
}

/** One path's signed address, awaited; null when it could not be signed. */
export async function signLibraryUrl(path: string | null | undefined): Promise<string | null> {
  if (!path) return null;
  if (!isLibraryPath(path)) return `${getGatewayClient().baseUrl}${path}`;
  return (await signLibraryUrls([path])).get(path) ?? null;
}

/**
 * Whether `url` is the gateway's library mount: an address `libraryFetch`
 * sends the studio's credential to.
 */
function isGatewayLibraryUrl(url: string): boolean {
  const base = getGatewayClient().baseUrl;
  return url.startsWith(`${base}/library/`);
}

/**
 * `fetch` of a library file with the studio's credential in the header: the
 * mount opens to it without a signature. Any other address is fetched as
 * asked.
 */
export function libraryFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!isGatewayLibraryUrl(url)) return fetch(url, init);
  const token = getGatewayClient().token;
  const headers = new Headers(init.headers);
  if (token && !headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}

/**
 * Make every `fetch` of the gateway's library mount carry the studio's
 * credential: for a library that fetches files itself by a base and a name
 * it reads from a person's code (Strudel's samples), which no signature made
 * beforehand can cover. Installed once; an address of anything else is
 * fetched as before.
 */
let installed = false;
export function installLibraryFetch(): void {
  if (installed) return;
  installed = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isGatewayLibraryUrl(url)) return original(input, init);
    const token = getGatewayClient().token;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (token && !headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    return original(input, { ...init, headers });
  }) as typeof fetch;
}

/** Forget every signature: for tests, and when the studio changes its credential. */
export function forgetLibrarySignatures(): void {
  signed.clear();
  queued.clear();
  failedAt.clear();
}
