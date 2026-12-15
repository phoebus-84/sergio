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
 * element is drawn again with its address. A `fetch` needs none of this: it
 * sends the header (`libraryFetch`).
 *
 * Renewal: a timer asks again, in one request, every signature the studio
 * holds RENEW_BEFORE_SECONDS before it ends, so a view left open never draws
 * an address past its end. The new address replaces the old one in place:
 * - the map is not told (a renewal draws nothing again by itself), so the
 *   next `libraryUrl` of the path answers the new address;
 * - each `<img>`, `<video>` and `<audio>` of the document showing the old
 *   address is given the new one. Changing a media element's `src` loads it
 *   again from its start, paused: a video or a sound that was playing is put
 *   back where it was, and played again if it was playing, once its new
 *   address has loaded (`keepPlace`). A picture is simply loaded again.
 * An address copied out of the document (an `Audio` the code made itself) is
 * not reached, and ends with its signature. A video's `poster` is given the
 * new address too.
 *
 * A renewal the gateway refuses (stopped, or a changed credential) is tried
 * again RETRY_AFTER_MS later, and so on until it answers: one rule,
 * `renewAt`. A signature that ran out meanwhile is renewed when it does.
 * A path that no element of the page shows and that nothing asked for within
 * a signature's life is forgotten at its renewal rather than renewed.
 */
import { SvelteMap } from "svelte/reactivity";
import { canonicalLibraryPath } from "@studio/contracts/src/library-signature.mjs";
import { getGatewayClient } from "./gateway.svelte.ts";

/** How long the studio asks a signature to live, in seconds: an evening at the cut, within the gateway's twelve hours. */
export const SIGNATURE_LIFE_SECONDS = 4 * 60 * 60;
/** A signature with less than this left is asked again, in seconds. */
export const RENEW_BEFORE_SECONDS = 5 * 60;
/** After a signing request fails, how long its paths wait before they are asked again, in milliseconds. */
export const RETRY_AFTER_MS = 30_000;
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

/**
 * Whether the gateway can sign `path`: the contracts' rule the gateway's
 * route holds a path to (canonicalLibraryPath). The route refuses a whole
 * request for one path it cannot sign, so such a path is never sent: it
 * would take every other path of its batch down with it (#221).
 */
function signable(path: string): boolean {
  return canonicalLibraryPath(path) !== null;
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
        const held = signed.get(entry.path);
        if (held) {
          // Renewed in place: what is drawn is given it by renewDrawn, not drawn again.
          held.url = entry.url;
          held.expires = answer.expires;
        } else {
          signed.set(entry.path, { url: entry.url, expires: answer.expires });
        }
        failedAt.delete(entry.path);
      }
    } catch {
      const at = Date.now();
      for (const p of batch) failedAt.set(p, at);
    } finally {
      for (const p of batch) inFlight.delete(p);
    }
  }
  scheduleRenewal();
}

let renewal: ReturnType<typeof setTimeout> | null = null;
/** When each path was last asked for (libraryUrl, signLibraryUrls), in milliseconds. */
const wantedAt = new Map<string, number>();

/**
 * When a held signature is next asked again, in milliseconds: the one rule
 * for renewal. RENEW_BEFORE_SECONDS before its end, and never sooner than
 * RETRY_AFTER_MS after a request for it failed: a refused renewal (the
 * gateway stopped, a changed credential) is tried again once a while, not
 * in a loop.
 */
function renewAt(path: string, entry: Signed): number {
  const failed = failedAt.get(path);
  return Math.max((entry.expires - RENEW_BEFORE_SECONDS) * 1000, failed === undefined ? 0 : failed + RETRY_AFTER_MS);
}

/** Sets the timer for the signature asked again first. */
function scheduleRenewal(): void {
  if (renewal) clearTimeout(renewal);
  renewal = null;
  let soonest = Infinity;
  for (const [path, entry] of signed) soonest = Math.min(soonest, renewAt(path, entry));
  if (soonest === Infinity) return;
  renewal = setTimeout(() => { renewal = null; void renewDue(); }, Math.max(0, soonest - Date.now()));
}

/**
 * Asks again every signature whose time has come, and gives what is drawn
 * the new addresses. A path that no element of the page shows and that
 * nothing asked for within a signature's life is forgotten instead: the
 * studio would otherwise renew every path it ever showed, for as long as
 * the tab is open. Asked for again, it is signed again.
 */
async function renewDue(): Promise<void> {
  const now = Date.now();
  const shown = shownPaths();
  const due: string[] = [];
  for (const [path, entry] of signed) {
    if (renewAt(path, entry) > now) continue;
    const recent = now - (wantedAt.get(path) ?? 0) < SIGNATURE_LIFE_SECONDS * 1000;
    if (shown === null || shown.has(path) || recent) {
      due.push(path);
    } else {
      signed.delete(path);
      failedAt.delete(path);
      wantedAt.delete(path);
    }
  }
  if (due.length === 0) return scheduleRenewal();
  const old = new Map(due.map((path) => [path, signed.get(path)!.url]));
  await askSignatures(due);
  const renewed = new Map<string, string>();
  for (const [path, url] of old) {
    const held = signed.get(path);
    if (held && held.url !== url) renewed.set(url, held.url);
  }
  renewDrawn(renewed);
}

/** The attributes of the page's elements that hold a library address. */
const DRAWN = "img[src], video[src], audio[src], video[poster]";
const ATTRIBUTES = ["src", "poster"] as const;

/** The paths the page's elements show, or null when there is no page to look at. */
function shownPaths(): Set<string> | null {
  if (typeof document === "undefined") return null;
  const base = getGatewayClient().baseUrl;
  const shown = new Set<string>();
  for (const element of document.querySelectorAll(DRAWN)) {
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name) ?? "";
      if (value.startsWith(`${base}/library/`)) shown.add(value.slice(base.length).split("?")[0]!);
    }
  }
  return shown;
}

/** Gives each element of the document that shows an old address its new one: its src, a video's poster. */
function renewDrawn(renewed: Map<string, string>): void {
  if (renewed.size === 0 || typeof document === "undefined") return;
  const base = getGatewayClient().baseUrl;
  for (const element of document.querySelectorAll(DRAWN)) {
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name) ?? "";
      if (!value.startsWith(base)) continue;
      const next = renewed.get(value.slice(base.length));
      if (!next) continue;
      if (name === "src" && (element.tagName === "VIDEO" || element.tagName === "AUDIO")) keepPlace(element as HTMLMediaElement);
      element.setAttribute(name, `${base}${next}`);
    }
  }
}

/**
 * A media element whose address is about to change is put back where it
 * was once the new one has loaded, and played again if it was playing:
 * changing `src` loads it again from its start, paused.
 */
function keepPlace(media: HTMLMediaElement): void {
  const time = media.currentTime;
  const playing = !media.paused && !media.ended;
  media.addEventListener("loadedmetadata", () => {
    if (time > 0) media.currentTime = time;
    if (playing) void media.play().catch(() => undefined);
  }, { once: true });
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
  // A path that names no file of the library (`/library/tide/`) has no address.
  if (!signable(path)) return null;
  wantedAt.set(path, Date.now());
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
  const wanted = [...new Set(paths.filter(isLibraryPath).filter(signable))];
  for (const p of wanted) wantedAt.set(p, Date.now());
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
  if (renewal) clearTimeout(renewal);
  renewal = null;
  signed.clear();
  queued.clear();
  failedAt.clear();
  wantedAt.clear();
}
