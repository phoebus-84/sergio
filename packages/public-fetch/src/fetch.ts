// Asking an address somebody else gave: held to https, to the hosts named when
// they are, and to public addresses, at the first and at every redirect; a key
// kept to the host it is for; the answer read up to a size.

import { isIP } from "node:net";
import { PublicFetchError } from "./errors.js";
import { guardedFetch, isPublicAddress, notPublic } from "./public-address.js";

export interface FetchOptions {
  /** The most that is read of the answer, counted as it is read, once decoded. */
  maxBytes: number;
  method?: string;
  /** On a redirect to another host only those known to be plain go on: any other may be a key. */
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** Default 5. With 0 a redirect is refused. */
  maxRedirects?: number;
  /** The keys the request carries in its address or its body: it is not sent on to another host with one. Those in headers need not be said. */
  keys?: readonly string[];
  /** Headers of the caller's that are no key, besides Accept, Content-Type, Referer and User-Agent. */
  plainHeaders?: readonly string[];
  /** What asks. Default `guardedFetch`; one given instead has to hold public addresses itself. For tests, and for a pace. */
  fetch?: typeof fetch;
}

const PLAIN = ["accept", "content-type", "referer", "user-agent"];
const REDIRECT = new Set([301, 302, 303, 307, 308]);

/**
 * An address held to what may be asked: https, and one of `hosts` when they are
 * named (one that begins with a dot: any under it). One written as numbers that
 * is not public is refused here too; a name is held where it is connected to.
 */
export function checkAddress(address: string, hosts?: readonly string[]): URL {
  let url: URL;
  try { url = new URL(address); } catch { throw new PublicFetchError("host-refused", "what was to be asked is not an address"); }
  const refuse = (why: string): never => { throw new PublicFetchError("host-refused", `${url.hostname || url.protocol} ${why}${hosts ? ": outside the allowlist of hosts" : ""}`); };
  if (url.protocol !== "https:") refuse("is not asked over https");
  if (url.username || url.password) refuse("comes with a name and a password in its address");
  if (hosts && (url.port || !hosts.some((host) => url.hostname === host || (host.startsWith(".") && url.hostname.endsWith(host))))) refuse("is not one of those that may be asked");
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) && !isPublicAddress(literal)) throw notPublic(literal);
  return url;
}

/** The headers that may be keys, by what they carry, without the word before it (`Bearer`…). */
export function keysInHeaders(headers: Record<string, string> = {}, plainHeaders: readonly string[] = []): string[] {
  const plain = new Set([...PLAIN, ...plainHeaders.map((name) => name.toLowerCase())]);
  return Object.entries(headers).filter(([name]) => !plain.has(name.toLowerCase())).map(([, value]) => value.replace(/^(Bearer|Client-ID|Key|Token)\s+/i, "")).filter(Boolean);
}

/**
 * Finds a key in a text however an address may spell it: each character as it
 * is or percent-encoded, in either case, once or more times over; a space as `+`.
 */
export function keyPattern(key: string): RegExp {
  const spelt = [...key].map((char) => {
    const escaped = [...new TextEncoder().encode(char)].map((byte) => `%(?:25)*${byte.toString(16).padStart(2, "0")}`).join("");
    return `(?:${char.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")}|${escaped}${char === " " ? "|\\+" : ""})`;
  });
  return new RegExp(spelt.join(""), "gi");
}

async function held(address: string, hosts: readonly string[] | undefined, options: FetchOptions): Promise<Response> {
  const { method = "GET", body, headers = {}, maxBytes, maxRedirects = 5, plainHeaders = [], fetch: ask = guardedFetch } = options;
  const plain = new Set([...PLAIN, ...plainHeaders.map((name) => name.toLowerCase())]);
  const without = (keep: (name: string) => boolean) => Object.fromEntries(Object.entries(sent.headers).filter(([name]) => keep(name.toLowerCase())));
  const keys = [...(options.keys ?? []), ...keysInHeaders(headers, plainHeaders)].filter(Boolean).map(keyPattern);
  let target = checkAddress(address, hosts);
  let sent: { method: string; body?: string | Uint8Array; headers: Record<string, string> } = { method, ...(body === undefined ? {} : { body }), headers };
  for (let hops = 0; ; hops++) {
    const response = await ask(target.href, { ...sent, redirect: "manual", ...(options.signal ? { signal: options.signal } : {}) } as RequestInit);
    if (response.status < 200 || response.status > 599) {
      await response.body?.cancel().catch(() => undefined);
      throw new PublicFetchError("bad-status", `${target.hostname} answered ${response.status}, which is no status of HTTP`);
    }
    if (!REDIRECT.has(response.status)) return upTo(response, maxBytes, target);
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location || hops >= maxRedirects) throw new PublicFetchError("too-many-redirects", `${target.hostname}: a redirect to nowhere, or more than ${maxRedirects}`);
    const next = checkAddress(URL.canParse(location, target.href) ? new URL(location, target.href).href : location, hosts);
    // As fetch does: a POST sent on by any but a 307 or a 308 is asked again as a GET, and so is what a 303 answers.
    if (response.status < 307 && (sent.method === "POST" || (response.status === 303 && sent.method !== "HEAD"))) {
      sent = { method: "GET", headers: without((name) => name !== "content-type") };
    }
    if (next.host !== target.host) {
      const carried = [target.href, next.href, typeof sent.body === "string" ? sent.body : ""];
      if (keys.some((key) => carried.some((text) => text.search(key) >= 0))) {
        throw new PublicFetchError("host-refused", `${next.hostname} is not the host the key is for, and ${target.hostname} sent the request on to it`);
      }
      sent = { ...sent, headers: without((name) => plain.has(name)) };
    }
    target = next;
  }
}

/** The answer, its body an error past `maxBytes`: what is over is not read. One that failed is given back whatever it says of its size. */
async function upTo(response: Response, maxBytes: number, { origin, pathname }: URL): Promise<Response> {
  const tooLarge = () => new PublicFetchError("too-large", `${origin}${pathname} answered more than ${maxBytes} bytes`);
  if (response.ok && Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!response.body) return response;
  let bytes = 0;
  const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) controller.error(tooLarge());
      else controller.enqueue(chunk);
    },
  }));
  return new Response(counted, { status: response.status, statusText: response.statusText, headers: [...response.headers] });
}

/** Ask an address that may be anywhere on the internet: over https, at a public address, every redirect checked before it is asked. */
export const fetchPublic = (url: string, options: FetchOptions): Promise<Response> => held(url, undefined, options);

/** The same, and only of these hosts. */
export const fetchFrom = (hosts: readonly string[], url: string, options: FetchOptions): Promise<Response> => held(url, hosts, options);
