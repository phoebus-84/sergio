// ---------------------------------------------------------------------------
// HTTP by fetch
// ---------------------------------------------------------------------------

import { fetchPublic, PublicFetchError } from "@av/public-fetch";
import { AtlasCancelledError, AtlasError, AtlasNetworkError } from "./errors.js";
import type { HttpRequest, HttpResponse, Transport } from "./types.js";

const aborted = (err: unknown, signal?: AbortSignal) => signal?.aborted || (err instanceof Error && err.name === "AbortError");

/** What a failed request is, in this package's words. `fetch` says "fetch failed" of everything, and why in its cause. */
function failed(err: unknown, during: string, signal?: AbortSignal): AtlasError {
  if (aborted(err, signal)) return new AtlasCancelledError(`cancelled during ${during}`);
  // What did not resolve, or answered nonsense, is the network's failure, and says why itself; the rest the guard refused.
  if (err instanceof PublicFetchError) return err.code === "unresolved" || err.code === "bad-status" ? new AtlasNetworkError(err.message) : new AtlasError(err.message, "ATLAS_HOST_REFUSED");
  const cause = err instanceof Error ? err.cause as { message?: string; code?: string } | undefined : undefined;
  const why = cause?.message || cause?.code;
  return new AtlasNetworkError(`${err instanceof Error ? err.message : String(err)}${why ? `: ${why}` : ""}`);
}

export class FetchTransport implements Transport {
  /** How a request is asked. */
  protected ask(req: HttpRequest, signal?: AbortSignal): Promise<Response> {
    // A redirect is not followed: it would carry the key to another host.
    return fetch(req.url, { method: req.method, headers: req.headers, ...(req.body !== undefined ? { body: req.body } : {}), ...(signal ? { signal } : {}), redirect: "manual" });
  }

  async request(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    let response: Response;
    try {
      response = await this.ask(req, signal);
    } catch (err) {
      throw failed(err, "a request", signal);
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    return { status: response.status, headers, body: await response.text() };
  }
}

/** The most that is read of what a storage host says of a file it was sent: a line, or an error of a few. */
const MAX_STORAGE_ANSWER_BYTES = 1024 * 1024;

/**
 * For the upload URL an answer names, which may be on any host: over https, at
 * a public address, and never sent on to another. It is given no key.
 */
export class PublicTransport extends FetchTransport {
  /** `fetch` takes the place of the guarded one, and has to hold public addresses itself. For tests. */
  constructor(private readonly options: { fetch?: typeof fetch } = {}) {
    super();
  }

  protected override ask(req: HttpRequest, signal?: AbortSignal): Promise<Response> {
    return fetchPublic(req.url, {
      method: req.method, headers: req.headers, maxBytes: MAX_STORAGE_ANSWER_BYTES, maxRedirects: 0,
      ...(req.body !== undefined ? { body: req.body } : {}), ...(signal ? { signal } : {}), ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
  }
}

/** The most a file Atlas made may be: 2 GiB, twice what it takes as an upload. */
export const MAX_DOWNLOAD_BYTES = 2 * 1024 ** 3;

/**
 * The bytes behind a read URL: asked over https, at a public address, every
 * redirect held the same. The URL is its own authorization: no key is sent
 * with it. `options.fetch` is for tests, as `PublicTransport`'s.
 */
export const fetchBytes = async (url: string, signal?: AbortSignal, options: { fetch?: typeof fetch } = {}): Promise<Uint8Array> => {
  try {
    const response = await fetchPublic(url, { maxBytes: MAX_DOWNLOAD_BYTES, ...(signal ? { signal } : {}), ...options });
    if (!response.ok) throw new AtlasError(`Download failed with HTTP ${response.status}`, "ATLAS_DOWNLOAD", response.status >= 500, { status: response.status });
    return new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    throw err instanceof AtlasError ? err : failed(err, "a download", signal);
  }
};
