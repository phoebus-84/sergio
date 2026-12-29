/**
 * Requests to the film routes. Like the gateway client's own, but a refusal
 * keeps the problems the gateway located — a cut that does not hold names the
 * clip, and the timeline points at it.
 */

import { requestKey } from "$contracts/client";
import { getGatewayClient } from "./gateway.svelte.ts";
import { libraryUrl } from "./library-signing.svelte.ts";

export class FilmApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly problems: { code: string; path: string; message: string; severity?: string }[] = [],
  ) {
    super(message);
    this.name = "FilmApiError";
  }
}

export async function filmApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const client = getGatewayClient();
  const key = requestKey(init.method, path, init.body);
  const headers: Record<string, string> = { Accept: "application/json", ...key.header };
  if (client.token) headers.Authorization = `Bearer ${client.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${client.baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  // Not answered: a proxy's own page, or a gateway that says the first request is at work still.
  if (response.ok || (typeof body.error === "string" && body.error !== "REQUEST_KEY_AT_WORK")) key.answered();
  if (!response.ok) {
    throw new FilmApiError(
      typeof body.message === "string" ? body.message : response.statusText,
      response.status,
      typeof body.error === "string" ? body.error : "unknown",
      problemsOf(body),
    );
  }
  return body as T;
}

/** The problems a refusal located: in its details, as every gateway error carries them (ADR-0079). */
function problemsOf(body: Record<string, unknown>): FilmApiError["problems"] {
  const details = body.details;
  if (typeof details !== "object" || details === null) return [];
  const problems = (details as { problems?: unknown }).problems;
  return Array.isArray(problems) ? (problems as FilmApiError["problems"]) : [];
}

/**
 * A path the gateway serves, as a URL the browser can load. A library path
 * (`/library/…`) is signed for an element that cannot send a header (#221):
 * null until its signature comes, then drawn again (library-signing.svelte.ts).
 */
export function gatewayUrl(path: string | null | undefined): string | null {
  return libraryUrl(path);
}
