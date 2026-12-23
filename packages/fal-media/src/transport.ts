// ─── Fetch-based HTTP transport ───────────────────────────────────────
// Implements the Transport interface using the global fetch API (Node 18+).

import { fetchPublic, PublicFetchError } from "@av/public-fetch";
import type { HttpRequest, HttpResponse, Transport } from "./types.js";
import { FalHostRefusedError, FalHttpError, FalNetworkError, FalCancelledError } from "./errors.js";

/** The guard would not ask, or not go on. What did not resolve, or answered nonsense, is the network's failure. */
export const isRefusal = (err: unknown): err is PublicFetchError =>
  err instanceof PublicFetchError && err.code !== "unresolved" && err.code !== "bad-status";

/** Why a request did not go through: `fetch` says "fetch failed" of everything, and the reason in its cause. */
export function reasonOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err instanceof PublicFetchError) return err.message; // it says why itself
  const cause = err.cause as { message?: string; code?: string } | undefined;
  const why = cause?.message || cause?.code;
  return why ? `${err.message}: ${why}` : err.message;
}

/**
 * Default fetch transport.  Injects no retry logic – that belongs at a
 * higher layer.  AbortSignal support is wired through natively.
 */
export class FetchTransport implements Transport {
  /** How a request is asked. */
  protected ask(req: HttpRequest, signal?: AbortSignal): Promise<globalThis.Response> {
    return fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body ?? undefined,
      signal,
      // Not following redirects – fal API does not use them.
      redirect: "manual",
    });
  }

  async request(
    req: HttpRequest,
    signal?: AbortSignal,
  ): Promise<HttpResponse> {
    let response: globalThis.Response;

    try {
      response = await this.ask(req, signal);
    } catch (err) {
      if (isRefusal(err)) throw new FalHostRefusedError(err.message);
      if (err instanceof Error && err.name === "AbortError") {
        throw new FalCancelledError("HTTP request cancelled");
      }
      throw new FalNetworkError(reasonOf(err));
    }

    const body = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const httpResponse: HttpResponse = {
      status: response.status,
      headers,
      body,
    };

    if (!response.ok) {
      const retryable =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      throw new FalHttpError(response.status, body, retryable);
    }

    return httpResponse;
  }
}

/** The most that is read of what a storage host says of a file it was sent: a line, or an error of a few. */
const MAX_STORAGE_ANSWER_BYTES = 1024 * 1024;

/**
 * For an address fal's answer named, which may be on any host: over https, at
 * a public address, and never sent on to another. It is given no key.
 */
export class PublicTransport extends FetchTransport {
  /** `fetch` takes the place of the guarded one, and has to hold public addresses itself. For tests. */
  constructor(private readonly options: { fetch?: typeof fetch } = {}) {
    super();
  }

  protected override ask(req: HttpRequest, signal?: AbortSignal): Promise<globalThis.Response> {
    return fetchPublic(req.url, {
      method: req.method,
      headers: req.headers,
      maxBytes: MAX_STORAGE_ANSWER_BYTES,
      maxRedirects: 0,
      ...(req.body === undefined ? {} : { body: req.body }),
      ...(signal ? { signal } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
  }
}
