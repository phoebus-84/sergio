import type {
  HealthReport,
  ErrorResponse,
  ChannelSummary,
  SeriesSummary,
  EpisodeSummary,
  EpisodeDetail,
  ConnectionState,
  WsEvent,
} from "$contracts/gateway";
import { REQUEST_KEY_HEADER, makesUnit, newRequestKey, takesRequestKey } from "@studio/contracts/src/request-key.mjs";

/**
 * Typed HTTP and event client for the Sergio Gateway.
 *
 * Uses bearer token authentication. The token is read from an injectable
 * source so tests can substitute fixture tokens without reaching the OS.
 */
export interface GatewayClientOptions {
  baseUrl: string;
  tokenProvider: () => string | null;
  fetch?: typeof fetch;
}

/**
 * The key of a request that starts paid or long work, as a header (ADR-0103):
 * none for any other. A browser may send a request again by itself when its
 * connection is cut, and the gateway tells that by the key. One for each call,
 * so a person who asks twice has the work done twice.
 */
export function requestKeyHeader(method: string | undefined, path: string): Record<string, string> {
  return takesRequestKey(method ?? "GET", path) ? { [REQUEST_KEY_HEADER]: newRequestKey() } : {};
}

/** The key of each unit asked for that had no answer yet, by the request that asks for it. */
const unanswered = new Map<string, string>();

/**
 * The key of a request, as a header, and what to say of its answer. One that
 * makes a unit has the same key until it is answered: a person who presses again
 * after an answer was lost gets that unit, and not that its name is taken
 * (ADR-0125). Another name or title is another request, with its own.
 */
export function requestKey(method: string | undefined, path: string, body: unknown): { header: Record<string, string>; answered: () => void } {
  if (!makesUnit(method ?? "GET", path)) return { header: requestKeyHeader(method, path), answered: () => {} };
  const request = `${path} ${JSON.stringify(body)}`;
  const key = unanswered.get(request) ?? newRequestKey();
  unanswered.set(request, key);
  return { header: { [REQUEST_KEY_HEADER]: key }, answered: () => { unanswered.delete(request); } };
}

export class GatewayClient {
  readonly #baseUrl: string;
  readonly #tokenProvider: () => string | null;
  readonly #fetch: typeof fetch;

  constructor(options: GatewayClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#tokenProvider = options.tokenProvider;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Gateway origin, for requests this client does not wrap (uploads, media). */
  get baseUrl(): string {
    return this.#baseUrl;
  }

  /** Current bearer token, for the same. */
  get token(): string | null {
    return this.#tokenProvider();
  }

  /* ── health ── */
  async health(): Promise<HealthReport> {
    return this.#get("/health", { authenticated: false });
  }

  /* ── workspace discovery ── */
  async listChannels(): Promise<ChannelSummary[]> {
    return this.#get("/api/channels");
  }

  async listSeries(channel: string): Promise<SeriesSummary[]> {
    return this.#get(`/api/channels/${encodeURIComponent(channel)}/series`);
  }

  async listEpisodes(
    channel: string,
    series: string,
  ): Promise<EpisodeSummary[]> {
    return this.#get(
      `/api/channels/${encodeURIComponent(channel)}/series/${encodeURIComponent(series)}/episodes`,
    );
  }

  async getEpisode(
    channel: string,
    series: string,
    episode: string,
  ): Promise<EpisodeDetail> {
    return this.#get(
      `/api/channels/${encodeURIComponent(channel)}/series/${encodeURIComponent(series)}/episodes/${encodeURIComponent(episode)}`,
    );
  }

  /* ── connection ── */
  async connection(): Promise<ConnectionState> {
    return this.#get("/api/connection");
  }

  /* ── events ── */
  connectEventSource(
    episode?: string,
  ): { eventSource: EventSource; close: () => void } {
    const token = this.#tokenProvider();
    const url = new URL("/events", this.#baseUrl);
    if (episode) {
      url.searchParams.set("episode", episode);
    }
    url.searchParams.set("token", token ?? "");

    const es = new EventSource(url.toString());
    return {
      eventSource: es,
      close: () => es.close(),
    };
  }

  /* ── internal ── */

  /**
   * Low-level fetch for endpoints not yet covered by typed methods
   * (reviews, capabilities, etc.). Use this for POST/PATCH/DELETE.
   */
  async fetchJSON<T = any>(path: string, init?: RequestInit): Promise<T> {
    const token = this.#tokenProvider();
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...requestKeyHeader(init?.method, path),
      ...(init?.headers as Record<string, string> ?? {}),
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const err = body as ErrorResponse;
      throw new GatewayClientError(
        response.status,
        err.error ?? "unknown",
        err.message ?? response.statusText,
        err.correlationId ?? "",
        err.details,
        body,
      );
    }

    return response.json() as Promise<T>;
  }

  async #get<T>(
    path: string,
    options?: { authenticated?: boolean },
  ): Promise<T> {
    const { authenticated = true } = options ?? {};
    const headers: Record<string, string> = { Accept: "application/json" };

    if (authenticated) {
      const token = this.#tokenProvider();
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
    }

    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method: "GET",
      headers,
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const err = body as ErrorResponse;
      throw new GatewayClientError(
        response.status,
        err.error ?? "unknown",
        err.message ?? response.statusText,
        err.correlationId ?? "",
        err.details,
      );
    }

    return response.json() as Promise<T>;
  }
}

export class GatewayClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly correlationId: string;
  /** What the error envelope said beside the message, when it said anything. */
  readonly details?: Record<string, unknown>;
  /** The whole body, for a route whose answer of 400 or more is not a refusal (a message the agent did not take, 502). */
  readonly answer?: unknown;

  constructor(status: number, code: string, message: string, correlationId: string, details?: Record<string, unknown>, answer?: unknown) {
    super(message);
    this.name = "GatewayClientError";
    this.status = status;
    this.code = code;
    this.correlationId = correlationId;
    if (details) this.details = details;
    if (answer !== undefined) this.answer = answer;
  }
}

/**
 * Parse a gateway SSE data line into a typed WsEvent.
 * Returns null for heartbeat or unparsable payloads.
 */
export function parseWsEvent(data: string): WsEvent | null {
  try {
    const raw = JSON.parse(data) as Record<string, unknown>;
    if (
      typeof raw.type !== "string" ||
      typeof raw.sequence !== "number" ||
      typeof raw.timestamp !== "string" ||
      typeof raw.episode !== "string"
    ) {
      return null;
    }
    return {
      type: raw.type as WsEvent["type"],
      sequence: raw.sequence,
      timestamp: raw.timestamp,
      episode: raw.episode,
      payload: (raw.payload as Record<string, unknown>) ?? {},
    };
  } catch {
    return null;
  }
}
